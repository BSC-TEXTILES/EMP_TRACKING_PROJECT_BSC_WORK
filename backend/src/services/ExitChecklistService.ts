import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { toIso } from '../lib/dates.js';
import { decidesEmployeeRequests } from '../lib/headAccess.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, storeManagerIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { NotificationService } from './NotificationService.js';

/**
 * What has to be done before somebody who resigned is gone for good. The list starts by itself
 * when the resignation is accepted. The head ticks what the person hands back; the final payment
 * is for the managers.
 */

export const EXIT_ITEMS = ['id_card', 'uniform', 'handover', 'final_payment'] as const;
export type ExitItem = (typeof EXIT_ITEMS)[number];
export const EXIT_STATUSES = ['open', 'done', 'not_needed'] as const;

const managesExits = (user: AuthUser) => decidesEmployeeRequests(user) || user.permissions.includes('*') || user.permissions.includes('employees.manage');

/** Which employees (alias e) this person may see here; people who already left count too. */
async function scopeSql(user: AuthUser): Promise<{ sql: string; params: unknown[]; manages: boolean }> {
  if (managesExits(user)) {
    const stores = await allowedLocationIds(user);
    return stores === null ? { sql: '1 = 1', params: [], manages: true } : { sql: stores.length ? 'e.location_id IN (?)' : '1 = 0', params: stores.length ? [stores] : [], manages: true };
  }
  return {
    sql: `e.id <> ? AND EXISTS (SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.location_id = e.location_id
            AND ((sa.scope_type = 'section' AND sa.section_id = e.section_id) OR (sa.scope_type = 'department' AND sa.department_id = e.department_id)))`,
    params: [user.id, user.id], manages: false,
  };
}

export class ExitChecklistService {
  /** Safe to call again: a list that exists stays as it is. */
  static async start(employeeId: number, lastDay: string): Promise<void> {
    await execute(`INSERT IGNORE INTO employee_exit_items (employee_id, last_day, item_key) VALUES ${EXIT_ITEMS.map(() => '(?, ?, ?)').join(', ')}`,
      EXIT_ITEMS.flatMap((item) => [employeeId, lastDay, item]));
  }

  static async list(user: AuthUser) {
    const scope = await scopeSql(user);
    const rows = await query<Record<string, unknown>>(
      `SELECT x.employee_id, DATE_FORMAT(x.last_day, '%Y-%m-%d') AS last_day, x.item_key, x.status, x.note, x.done_at, b.full_name AS done_by_name,
              e.full_name, e.employee_code, e.photo_url, e.status AS employee_status, dg.title AS designation, COALESCE(s.name, d.name) AS place, l.name AS store
       FROM employee_exit_items x JOIN employees e ON e.id = x.employee_id
       LEFT JOIN employees b ON b.id = x.done_by LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN mall_sections s ON s.id = e.section_id LEFT JOIN locations l ON l.id = e.location_id
       WHERE x.last_day >= DATE_SUB(CURDATE(), INTERVAL 1 YEAR) AND ${scope.sql} ORDER BY x.last_day DESC, x.employee_id, x.id`, scope.params);
    const people = new Map<string, {
      employeeId: number; lastDay: string; fullName: string; employeeCode: string; photoUrl: string | null; designation: string | null; place: string | null; store: string | null; left: boolean;
      items: { key: ExitItem; status: string; note: string | null; doneBy: string | null; doneAt: string | null; canChange: boolean }[];
    }>();
    const text = (v: unknown) => (v ? String(v) : null);
    for (const r of rows) {
      const key = `${r.employee_id}|${r.last_day}`;
      if (!people.has(key)) {
        people.set(key, { employeeId: Number(r.employee_id), lastDay: String(r.last_day), fullName: String(r.full_name), employeeCode: String(r.employee_code), photoUrl: text(r.photo_url), designation: text(r.designation), place: text(r.place), store: text(r.store), left: r.employee_status !== 'active', items: [] });
      }
      const item = String(r.item_key) as ExitItem;
      people.get(key)!.items.push({ key: item, status: String(r.status), note: text(r.note), doneBy: text(r.done_by_name), doneAt: r.done_at ? toIso(String(r.done_at)) : null, canChange: item !== 'final_payment' || scope.manages });
    }
    return { people: [...people.values()] };
  }

  static async set(user: AuthUser, employeeId: number, item: ExitItem, input: { lastDay: string; status: (typeof EXIT_STATUSES)[number]; note?: string | null }, ip?: string) {
    const scope = await scopeSql(user);
    const who = await queryOne<{ full_name: string; location_id: number | null }>(`SELECT e.full_name, e.location_id FROM employees e WHERE e.id = ? AND ${scope.sql}`, [employeeId, ...scope.params]);
    if (!who) throw ApiError.forbidden('This person is outside your team or store.');
    if (employeeId === user.id) throw ApiError.forbidden('Someone else must do this for you.');
    if (item === 'final_payment' && !scope.manages) throw ApiError.forbidden('The final payment is marked by the store manager or an administrator.');
    const open = input.status === 'open';
    const res = await execute(
      `UPDATE employee_exit_items SET status = ?, note = ?, done_by = ?, done_at = ${open ? 'NULL' : 'NOW(3)'} WHERE employee_id = ? AND last_day = ? AND item_key = ?`,
      [input.status, input.note?.trim() || null, open ? null : user.id, employeeId, input.lastDay, item]);
    if (res.affectedRows === 0) throw ApiError.notFound('There is no exit checklist for this person.');
    await recordAudit({ actorId: user.id, action: 'employee_exit.updated', entityType: 'employee', entityId: employeeId, after: { item, status: input.status, note: input.note ?? null }, ip });

    const left = await query<{ item_key: string }>("SELECT item_key FROM employee_exit_items WHERE employee_id = ? AND last_day = ? AND status = 'open'", [employeeId, input.lastDay]);
    if (!open && item !== 'final_payment' && left.length === 1 && left[0].item_key === 'final_payment' && who.location_id) {
      await NotificationService.notify({
        employeeIds: (await storeManagerIds(Number(who.location_id))).filter((id) => id !== user.id), type: 'employee', actorId: user.id, link: '/leaving',
        title: `Final payment due: ${who.full_name}`, body: `${who.full_name} handed everything back. Only the final payment is left.`, dedupeKey: `exit-pay:${employeeId}:${input.lastDay}`,
      });
    }
    broadcastEvent('mall:updated', { module: 'exit' });
    return { ok: true };
  }
}
