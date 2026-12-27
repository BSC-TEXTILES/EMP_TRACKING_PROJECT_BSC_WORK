import { execute, query, queryOne, transaction, txExecute } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { parseUtc, toIso } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, storeManagerIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { ownUnit } from './HeadUnitService.js';
import { NotificationService } from './NotificationService.js';

/**
 * What a head needs from somebody else: HR, the maintenance head, or the Junior Admin Manager for
 * stationery. It goes to that person of the store by itself; after a day without an answer to the
 * store manager, then to the Super Admin.
 */

export const SUPPORT_KINDS = ['hr', 'maintenance', 'stationery'] as const;
export type SupportKind = (typeof SUPPORT_KINDS)[number];
export const SUPPORT_ANSWERS = ['in_progress', 'done', 'declined'] as const;
const LABEL: Record<SupportKind, string> = { hr: 'HR request', maintenance: 'Maintenance request', stationery: 'Stationery request' };
const SEES_ALL = new Set(['super_admin', 'data_analyst', 'company_owner']);
const HOUR = 3_600_000;
const HANDLER: Record<SupportKind, string> = { hr: 'HR', maintenance: 'Maintenance head', stationery: 'Junior Admin Manager' };

const ids = (rows: { id: number }[]) => rows.map((r) => Number(r.id));
const superAdmins = async () => ids(await query<{ id: number }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active'"));

/** Who does this work: first the people of that store, else the same role elsewhere, else the store's managers. */
async function handlers(kind: SupportKind, locationId: number): Promise<number[]> {
  const who = {
    hr: "r.slug IN ('hr_manager','hr','hr_executive')",
    maintenance: "(r.slug = 'floor_maintenance_supervisor' OR dg.title LIKE '%maintenance%' OR (d.name LIKE '%maintenance%' AND EXISTS (SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = e.id AND sa.is_active = 1 AND sa.department_id = d.id)))",
    stationery: "r.slug = 'junior_admin_manager'",
  }[kind];
  const rows = await query<{ id: number; here: number }>(
    `SELECT e.id, (e.location_id = ? OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?)
        OR EXISTS (SELECT 1 FROM location_hr_assignments lh WHERE lh.employee_id = e.id AND lh.location_id = ?)) AS here
     FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id
     WHERE e.status = 'active' AND e.app_access = 1 AND ${who}`, [locationId, locationId, locationId]);
  const here = ids(rows.filter((r) => Number(r.here)));
  if (here.length > 0) return here;
  if (rows.length > 0) return ids(rows);
  const managers = await storeManagerIds(locationId);
  return managers.length > 0 ? managers : superAdmins();
}

interface Row { id: number; kind: SupportKind; location_id: number; raised_by: number; status: string; subject: string }

export class SupportRequestService {
  static async create(user: AuthUser, input: { kind: SupportKind; unitId?: number | null; subject?: string | null; details?: string | null; items?: { name: string; quantity: number }[]; urgent?: boolean }, ip?: string) {
    const unit = input.unitId ? await ownUnit(user, input.unitId) : null;
    const locationId = unit?.locationId ?? (user.locationId ? Number(user.locationId) : null);
    if (!locationId) throw ApiError.badRequest('No store is set for you. Ask your administrator.');
    const items = input.kind !== 'hr' ? (input.items ?? []).map((i) => ({ name: i.name.trim(), quantity: i.quantity })).filter((i) => i.name) : [];
    if (input.kind === 'stationery' && items.length === 0) throw ApiError.badRequest('Write at least one thing you need.');
    const subject = input.kind === 'stationery' ? items.map((i) => `${i.quantity} ${i.name}`).join(', ').slice(0, 200) : input.subject?.trim() ?? '';
    if (subject.length < 3) throw ApiError.badRequest('Write in a few words what you need.');
    const own = await queryOne<{ department_id: number | null; section_id: number | null }>('SELECT department_id, section_id FROM employees WHERE id = ?', [user.id]);
    const { insertId } = await execute(
      'INSERT INTO support_requests (kind, location_id, department_id, section_id, subject, details, items, urgent, raised_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [input.kind, locationId, unit ? unit.departmentId : own?.department_id ?? null, unit ? unit.sectionId : own?.section_id ?? null, subject, input.details?.trim() || null, items.length ? JSON.stringify(items) : null, input.urgent ? 1 : 0, user.id]);
    const to = (await handlers(input.kind, locationId)).filter((id) => id !== user.id);
    if (to.length > 0) {
      await NotificationService.notify({
        employeeIds: to, type: 'approval', priority: input.urgent ? 'high' : 'normal', link: '/support-requests', actorId: user.id,
        title: `${LABEL[input.kind]}${input.urgent ? ', urgent' : ''}`, body: `${user.fullName}: ${subject}`,
      });
    }
    await recordAudit({ actorId: user.id, action: 'support_request.created', entityType: 'support_request', entityId: insertId, after: { kind: input.kind, subject, items }, ip });
    broadcastEvent('support:updated', { id: insertId });
    return { id: Number(insertId) };
  }

  private static async mayAnswer(user: AuthUser, r: Pick<Row, 'kind' | 'location_id' | 'raised_by'>, cache = new Map<string, number[]>()): Promise<boolean> {
    if (r.raised_by === user.id) return false;
    if (SEES_ALL.has(user.roleSlug)) return true;
    const key = `${r.kind}:${r.location_id}`;
    if (!cache.has(key)) cache.set(key, [...(await handlers(r.kind, r.location_id)), ...(await storeManagerIds(r.location_id))]);
    return cache.get(key)!.includes(user.id);
  }

  /** What this person asked for, and what they have to answer. */
  static async list(user: AuthUser) {
    const allowed = SEES_ALL.has(user.roleSlug) ? null : await allowedLocationIds(user);
    const inStores = allowed === null ? '' : allowed.length ? 'AND (q.raised_by = ? OR q.location_id IN (?))' : 'AND q.raised_by = ?';
    const rows = await query<Record<string, unknown>>(
      `SELECT q.*, e.full_name, l.name AS store, COALESCE(s.name, d.name) AS unit, h.full_name AS handler,
              (SELECT x.sent_to FROM request_escalations x WHERE x.kind = 'support' AND x.request_id = q.id ORDER BY x.step DESC LIMIT 1) AS sent_to
       FROM support_requests q JOIN employees e ON e.id = q.raised_by JOIN locations l ON l.id = q.location_id
       LEFT JOIN departments d ON d.id = q.department_id LEFT JOIN mall_sections s ON s.id = q.section_id LEFT JOIN employees h ON h.id = q.handled_by
       WHERE (q.status IN ('open','in_progress') OR q.updated_at > DATE_SUB(NOW(3), INTERVAL 60 DAY)) ${inStores}
       ORDER BY q.status IN ('open','in_progress') DESC, q.urgent DESC, q.created_at DESC LIMIT 300`,
      allowed === null ? [] : allowed.length ? [user.id, allowed] : [user.id]);
    const cache = new Map<string, number[]>();
    const seen: { row: Record<string, unknown>; canAnswer: boolean }[] = [];
    for (const row of rows) {
      const canAnswer = await SupportRequestService.mayAnswer(user, { kind: row.kind as SupportKind, location_id: Number(row.location_id), raised_by: Number(row.raised_by) }, cache);
      if (canAnswer || Number(row.raised_by) === user.id) seen.push({ row, canAnswer });
    }
    // Who has it first and where it goes when nobody answers, with the names of today.
    const lines = new Map<string, { role: string; names: string }[]>();
    for (const { row } of seen) {
      const key = `${row.kind}:${row.location_id}`;
      if (lines.has(key)) continue;
      const kind = row.kind as SupportKind;
      const steps = [{ role: HANDLER[kind], to: await handlers(kind, Number(row.location_id)) }, { role: 'Store Manager', to: await storeManagerIds(Number(row.location_id)) }, { role: 'Super Admin', to: await superAdmins() }].filter((s) => s.to.length > 0)
        // Without such a person in any store the managers have it from the start.
        .filter((s, i, all) => i > 0 || !all.slice(1).some((o) => o.to.join() === s.to.join()));
      const names = new Map((await query<{ id: number; full_name: string }>('SELECT id, full_name FROM employees WHERE id IN (?)', [[0, ...steps.flatMap((s) => s.to)]])).map((e) => [Number(e.id), e.full_name]));
      lines.set(key, steps.map((s) => ({ role: s.role, names: `${s.to.slice(0, 2).map((id) => names.get(id)).join(', ')}${s.to.length > 2 ? ` and ${s.to.length - 2} more` : ''}` })));
    }
    const updates = seen.length === 0 ? [] : await query<{ request_id: number; status: string; note: string | null; created_at: string; full_name: string }>(
      'SELECT u.request_id, u.status, u.note, u.created_at, e.full_name FROM support_request_updates u JOIN employees e ON e.id = u.employee_id WHERE u.request_id IN (?) ORDER BY u.id', [seen.map((s) => Number(s.row.id))]);
    return {
      requests: seen.map(({ row: r, canAnswer }) => ({
        id: Number(r.id), kind: r.kind as SupportKind, subject: String(r.subject), details: r.details ? String(r.details) : null,
        items: (typeof r.items === 'string' ? JSON.parse(r.items) : r.items ?? []) as { name: string; quantity: number }[],
        urgent: Number(r.urgent) === 1, status: String(r.status), storeName: String(r.store), unitName: r.unit ? String(r.unit) : null,
        raisedBy: String(r.full_name), mine: Number(r.raised_by) === user.id, createdAt: toIso(String(r.created_at)) ?? '', sentTo: r.sent_to ? String(r.sent_to) : null,
        line: lines.get(`${r.kind}:${r.location_id}`) ?? [],
        canAnswer: canAnswer && ['open', 'in_progress'].includes(String(r.status)),
        updates: updates.filter((u) => Number(u.request_id) === Number(r.id)).map((u) => ({ status: u.status, note: u.note, by: u.full_name, at: toIso(u.created_at) ?? '' })),
      })),
    };
  }

  static async answer(user: AuthUser, id: number, input: { status: (typeof SUPPORT_ANSWERS)[number] | 'cancelled'; note?: string | null }, ip?: string) {
    const r = await queryOne<Row>('SELECT id, kind, location_id, raised_by, status, subject FROM support_requests WHERE id = ?', [id]);
    const row = r && { ...r, location_id: Number(r.location_id), raised_by: Number(r.raised_by) };
    if (!row || !(row.raised_by === user.id || await SupportRequestService.mayAnswer(user, row))) throw ApiError.notFound('Request not found.');
    if ((input.status === 'cancelled') !== (row.raised_by === user.id)) throw ApiError.forbidden(input.status === 'cancelled' ? 'Only the person who asked can take it back.' : 'Someone else must answer your own request.');
    const note = input.note?.trim() || null;
    if (input.status === 'declined' && !note) throw ApiError.badRequest('Say why not, so they know.');
    await transaction(async (conn) => {
      const done = await txExecute(conn, "UPDATE support_requests SET status = ?, handled_by = ?, handled_at = NOW(3) WHERE id = ? AND status IN ('open','in_progress')", [input.status, user.id, id]);
      if (done.affectedRows === 0) throw ApiError.conflict('This request is already finished.');
      await txExecute(conn, 'INSERT INTO support_request_updates (request_id, status, note, employee_id) VALUES (?, ?, ?, ?)', [id, input.status, note, user.id]);
    });
    if (row.raised_by !== user.id) {
      const word = { in_progress: 'is being worked on', done: 'is done', declined: 'was not accepted', cancelled: '' }[input.status];
      await NotificationService.notify({ employeeIds: [row.raised_by], type: 'approval', priority: 'normal', link: '/support-requests', actorId: user.id, title: `${LABEL[row.kind]} ${word}`, body: `${row.subject}${note ? `. ${note}` : ''}` });
    }
    await recordAudit({ actorId: user.id, action: 'support_request.answered', entityType: 'support_request', entityId: id, before: { status: row.status }, after: { status: input.status, note }, ip });
    broadcastEvent('support:updated', { id });
    return { ok: true };
  }

  /** A request nobody answered for a day goes to the store manager, after another day to the Super Admin. */
  static async escalate(now = new Date()): Promise<number> {
    const open = await query<{ id: number; location_id: number; subject: string; kind: SupportKind; raised_by: number; since: string; steps: number }>(
      `SELECT q.id, q.location_id, q.subject, q.kind, q.raised_by,
              COALESCE((SELECT MAX(x.created_at) FROM request_escalations x WHERE x.kind = 'support' AND x.request_id = q.id), q.created_at) AS since,
              (SELECT COUNT(*) FROM request_escalations x WHERE x.kind = 'support' AND x.request_id = q.id) AS steps
       FROM support_requests q WHERE q.status = 'open'`);
    let moved = 0;
    for (const r of open) {
      if (now.getTime() - parseUtc(r.since)!.getTime() < 24 * HOUR) continue;
      const managers = (await storeManagerIds(Number(r.location_id))).filter((id) => id !== Number(r.raised_by));
      const rungs = [{ name: 'Store Manager', to: managers }, { name: 'Super Admin', to: await superAdmins() }].filter((x) => x.to.length > 0);
      const next = rungs[Number(r.steps)];
      if (!next) continue;
      const taken = await execute("INSERT IGNORE INTO request_escalations (kind, request_id, step, sent_to, created_at) VALUES ('support', ?, ?, ?, ?)", [r.id, Number(r.steps) + 1, next.name, now.toISOString().slice(0, 23).replace('T', ' ')]);
      if (taken.affectedRows === 0) continue;
      moved += 1;
      await NotificationService.notify({ employeeIds: next.to, type: 'approval', priority: 'high', link: '/support-requests', title: `${LABEL[r.kind]}: nobody answered it`, body: r.subject });
    }
    return moved;
  }
}
