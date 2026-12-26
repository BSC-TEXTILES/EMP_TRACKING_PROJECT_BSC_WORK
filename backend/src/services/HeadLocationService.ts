import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { dayBounds, toIso, today } from '../lib/dates.js';
import { seesHeadLocations } from '../lib/headAccess.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, rawAllowedLocationIds } from '../lib/scope.js';
import { emitToEmployee } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';

/**
 * Where section and department heads are while they are on duty, from their own phone.
 * The head turns it on after reading what is shared, and can turn it off again. A place is kept only
 * between check-in and check-out and never during a break. Managers see "off" rather than an old place.
 */

/** The phone sends a place this often while the app is open. */
export const SEND_EVERY_MINUTES = 5;
/** Older than this is shown as "no recent place". */
const FRESH_MINUTES = 20;
const DEFAULT_RADIUS_M = 300;

const metres = (aLat: number, aLng: number, bLat: number, bLng: number): number => {
  const rad = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * rad) / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(((bLng - aLng) * rad) / 2) ** 2;
  return Math.round(12_742_000 * Math.asin(Math.min(1, Math.sqrt(h))));
};

type Duty = 'on' | 'break' | 'off';
const DUTY_SQL = `(SELECT IF(EXISTS (SELECT 1 FROM attendance_breaks b WHERE b.attendance_id = a.id AND b.ended_at IS NULL), 'break', 'on')
  FROM attendance a WHERE a.employee_id = e.id AND a.work_date = ? AND a.check_in_at IS NOT NULL AND a.check_out_at IS NULL ORDER BY a.id DESC LIMIT 1)`;

export class HeadLocationService {
  static async mine(user: AuthUser) {
    const row = await queryOne<{ sharing: number | null; duty: Duty | null; last_at: string | null }>(
      `SELECT s.sharing, ${DUTY_SQL} AS duty, (SELECT MAX(p.recorded_at) FROM head_location_points p WHERE p.employee_id = e.id) AS last_at
       FROM employees e LEFT JOIN head_location_sharing s ON s.employee_id = e.id WHERE e.id = ?`, [today(), user.id]);
    return {
      /** null = has not chosen yet. */
      sharing: row?.sharing === null || row?.sharing === undefined ? null : Boolean(row.sharing),
      duty: row?.duty ?? 'off', lastSentAt: row?.last_at ? toIso(row.last_at) : null, everyMinutes: SEND_EVERY_MINUTES,
    };
  }

  static async setSharing(user: AuthUser, on: boolean, ip?: string) {
    if (!user.isSectionHead) throw ApiError.forbidden('Only section and department heads share their place.');
    await execute(
      `INSERT INTO head_location_sharing (employee_id, sharing, agreed_at, stopped_at) VALUES (?, ?, ${on ? 'NOW(3)' : 'NULL'}, ${on ? 'NULL' : 'NOW(3)'})
       ON DUPLICATE KEY UPDATE sharing = VALUES(sharing), ${on ? 'agreed_at = NOW(3)' : 'stopped_at = NOW(3)'}`, [user.id, on ? 1 : 0]);
    await recordAudit({ actorId: user.id, action: on ? 'head_location.turned_on' : 'head_location.turned_off', entityType: 'employee', entityId: user.id, ip });
    await this.tellViewers(user);
    return this.mine(user);
  }

  static async record(user: AuthUser, input: { latitude: number; longitude: number; accuracyM?: number | null }) {
    if (!user.isSectionHead) throw ApiError.forbidden('Only section and department heads share their place.');
    const state = await this.mine(user);
    if (!state.sharing) return { saved: false, reason: 'off' };
    if (state.duty !== 'on') return { saved: false, reason: state.duty === 'break' ? 'break' : 'not_checked_in' };
    // A guess of several kilometres says nothing about whether somebody is in the store.
    if ((input.accuracyM ?? 0) > 5000 || (input.latitude === 0 && input.longitude === 0)) return { saved: false, reason: 'not_exact' };
    const recent = await queryOne<{ id: number }>('SELECT id FROM head_location_points WHERE employee_id = ? AND recorded_at > NOW(3) - INTERVAL 45 SECOND LIMIT 1', [user.id]);
    if (recent) return { saved: false, reason: 'just_sent' };

    // Somebody who looks after a department in another store is measured from that store.
    const store = await queryOne<{ id: number; latitude: string | null; longitude: string | null; geofence_radius_m: number | null }>(
      `SELECT l.id, l.latitude, l.longitude, l.geofence_radius_m FROM supervisor_assignments sa JOIN locations l ON l.id = sa.location_id
       WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department','section') ORDER BY l.id = ? DESC, sa.id LIMIT 1`, [user.id, user.locationId ?? 0]);
    const known = store && store.latitude !== null && store.longitude !== null;
    const distance = known ? metres(input.latitude, input.longitude, Number(store.latitude), Number(store.longitude)) : null;
    // The phone's own error margin counts for the person, up to 150 m.
    const inside = distance === null ? null : distance <= Number(store!.geofence_radius_m ?? DEFAULT_RADIUS_M) + Math.min(150, input.accuracyM ?? 0);
    await execute(
      'INSERT INTO head_location_points (employee_id, location_id, latitude, longitude, accuracy_m, distance_m, inside_store) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [user.id, store?.id ?? null, input.latitude, input.longitude, input.accuracyM === null || input.accuracyM === undefined ? null : Math.round(input.accuracyM), distance, inside === null ? null : inside ? 1 : 0]);
    await this.tellViewers(user);
    return { saved: true, distanceM: distance, insideStore: inside };
  }

  /** Every head of the viewer's stores, with where they are now. */
  static async list(user: AuthUser) {
    if (!seesHeadLocations(user)) throw ApiError.forbidden('Only store managers, HR and the Super Admin can see where heads are.');
    const stores = await allowedLocationIds(user);
    if (stores !== null && stores.length === 0) return { heads: [], freshMinutes: FRESH_MINUTES };
    const day = dayBounds(today());
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.full_name, e.employee_code, e.photo_url, MIN(l.name) AS store, MAX(l.latitude IS NOT NULL AND l.longitude IS NOT NULL) AS store_known,
              GROUP_CONCAT(DISTINCT COALESCE(ms.name, d.name) ORDER BY COALESCE(ms.name, d.name) SEPARATOR ', ') AS units,
              MAX(s.sharing) AS sharing, MAX(${DUTY_SQL}) AS duty,
              MAX(p.latitude) AS latitude, MAX(p.longitude) AS longitude, MAX(p.accuracy_m) AS accuracy_m, MAX(p.distance_m) AS distance_m, MAX(p.inside_store) AS inside_store, MAX(p.recorded_at) AS recorded_at
       FROM supervisor_assignments sa
       JOIN employees e ON e.id = sa.employee_id AND e.status = 'active' JOIN locations l ON l.id = sa.location_id
       LEFT JOIN mall_sections ms ON ms.id = sa.section_id LEFT JOIN departments d ON d.id = sa.department_id
       LEFT JOIN head_location_sharing s ON s.employee_id = e.id
       LEFT JOIN head_location_points p ON p.id = (SELECT MAX(x.id) FROM head_location_points x WHERE x.employee_id = e.id AND x.recorded_at >= ? AND x.recorded_at < ?)
       WHERE sa.is_active = 1 AND sa.scope_type IN ('department','section')${stores ? ` AND sa.location_id IN (${stores.map(() => '?').join(',')})` : ''}
       GROUP BY e.id, e.full_name, e.employee_code, e.photo_url ORDER BY e.full_name`,
      [today(), day.start, day.end, ...(stores ?? [])]);
    return {
      freshMinutes: FRESH_MINUTES,
      heads: rows.map((r) => {
        const sharing = r.sharing === null ? null : Boolean(Number(r.sharing));
        const duty = (r.duty ?? 'off') as Duty;
        const at = r.recorded_at ? toIso(String(r.recorded_at)) : null;
        const fresh = at !== null && Date.now() - new Date(at).getTime() < FRESH_MINUTES * 60_000;
        const inside = r.inside_store === null ? null : Boolean(Number(r.inside_store));
        // Off duty or switched off: say so, and do not show where the person was before.
        const state = duty === 'off' ? 'not_on_duty' : sharing === null ? 'not_started' : !sharing ? 'turned_off' : duty === 'break' ? 'on_break' : !fresh ? 'no_recent' : inside === null ? 'store_unknown' : inside ? 'in_store' : 'away';
        const shown = ['no_recent', 'store_unknown', 'in_store', 'away'].includes(state) && at !== null;
        return {
          employeeId: Number(r.id), fullName: String(r.full_name), employeeCode: String(r.employee_code), photoUrl: r.photo_url ? String(r.photo_url) : null,
          storeName: String(r.store), storeKnown: Boolean(Number(r.store_known)), units: r.units ? String(r.units) : '', state,
          place: shown ? { latitude: Number(r.latitude), longitude: Number(r.longitude), accuracyM: r.accuracy_m === null ? null : Number(r.accuracy_m), distanceM: r.distance_m === null ? null : Number(r.distance_m), insideStore: inside, at } : null,
        };
      }),
    };
  }

  /** One head's places on one day, oldest first. Every look is written to the audit trail. */
  static async day(user: AuthUser, employeeId: number, date: string, ip?: string) {
    if (!seesHeadLocations(user)) throw ApiError.forbidden('Only store managers, HR and the Super Admin can see where heads are.');
    const stores = await rawAllowedLocationIds(user);
    const homes = await query<{ location_id: number }>("SELECT location_id FROM supervisor_assignments WHERE employee_id = ? AND scope_type IN ('department','section')", [employeeId]);
    if (homes.length === 0) throw ApiError.notFound('This person is not a head.');
    if (stores !== null && !homes.some((h) => stores.includes(Number(h.location_id)))) throw ApiError.forbidden('This person works in another store.');
    const { start, end } = dayBounds(date);
    const points = await query<Record<string, unknown>>(
      `SELECT latitude, longitude, accuracy_m, distance_m, inside_store, recorded_at FROM head_location_points
       WHERE employee_id = ? AND recorded_at >= ? AND recorded_at < ?${stores ? ` AND location_id IN (${stores.map(() => '?').join(',') || 'NULL'})` : ''} ORDER BY id LIMIT 500`, [employeeId, start, end, ...(stores ?? [])]);
    await recordAudit({ actorId: user.id, action: 'head_location.viewed', entityType: 'employee', entityId: employeeId, after: { date }, ip });
    return {
      points: points.map((p) => ({
        latitude: Number(p.latitude), longitude: Number(p.longitude), accuracyM: p.accuracy_m === null ? null : Number(p.accuracy_m),
        distanceM: p.distance_m === null ? null : Number(p.distance_m), insideStore: p.inside_store === null ? null : Boolean(Number(p.inside_store)), at: toIso(String(p.recorded_at)),
      })),
    };
  }

  /** Open pages of the store's managers refresh; the place itself is not in the message. */
  private static async tellViewers(user: AuthUser) {
    const rows = await query<{ id: number }>(
      `SELECT DISTINCT e.id FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.status = 'active' AND (r.slug = 'super_admin' OR (r.slug IN ('company_owner','general_manager','store_manager','assistant_store_manager','hr_manager')
         AND (e.location_id IS NULL OR e.location_id = ? OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?))))`,
      [user.locationId ?? 0, user.locationId ?? 0]);
    for (const r of rows) emitToEmployee(Number(r.id), 'head-location:updated', { employeeId: user.id });
  }
}
