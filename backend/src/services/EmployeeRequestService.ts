import { execute, query, queryOne, transaction, txExecute, txQuery } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { toIso, today } from '../lib/dates.js';
import { decidesEmployeeRequests } from '../lib/headAccess.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, rawAllowedLocationIds, storeManagerIds } from '../lib/scope.js';
import { broadcastEvent, emitToEmployee } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { ExitChecklistService } from './ExitChecklistService.js';
import { assertCanManageEmployee, EmployeeService } from './EmployeeService.js';
import { NotificationService } from './NotificationService.js';
import { SectionHeadService } from './SectionHeadService.js';

/**
 * A head asks for an employee of their store who works in another department, section or floor.
 * The Data Analyst or the Super Admin decides; one approval is enough and moves the employee.
 * The same way a head reports that somebody of their team resigned: after approval the person
 * leaves the working lists once the last working day has passed.
 * Nobody decides a request they made, or one about themselves.
 */

const ASK_LINK = '/my-section/team?show=requests';
const DECIDE_LINK = '/approvals?kind=employee';

interface Unit { id: number; location_id: number; scope_type: 'department' | 'section'; department_id: number | null; section_id: number | null; name: string }

/** The section or department this head asks for. */
async function ownUnit(user: AuthUser, unitId: number): Promise<Unit> {
  const row = await queryOne<Unit>(
    `SELECT sa.id, sa.location_id, sa.scope_type, sa.department_id, sa.section_id, COALESCE(s.name, d.name) AS name
     FROM supervisor_assignments sa
     LEFT JOIN mall_sections s ON s.id = sa.section_id LEFT JOIN departments d ON d.id = sa.department_id
     WHERE sa.id = ? AND sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department','section')`,
    [unitId, user.id],
  );
  if (!row) throw ApiError.forbidden('You can only ask for employees for a section or department you look after.');
  return { ...row, id: Number(row.id), location_id: Number(row.location_id), department_id: row.department_id ? Number(row.department_id) : null, section_id: row.section_id ? Number(row.section_id) : null };
}

/** Who can be asked for: active staff of the store outside this unit; never managers or other heads. */
const available = (unit: Unit) => ({
  sql: `e.status = 'active' AND e.location_id = ? AND r.level < 30
    AND NOT (e.${unit.scope_type === 'section' ? 'section_id' : 'department_id'} <=> ?)
    AND NOT EXISTS (SELECT 1 FROM supervisor_assignments h WHERE h.employee_id = e.id AND h.is_active = 1)`,
  params: [unit.location_id, unit.scope_type === 'section' ? unit.section_id : unit.department_id],
});

async function deciderIds(locationId: number, except: number[]): Promise<number[]> {
  const rows = await query<{ id: number }>(
    `SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN designations dg ON dg.id = e.designation_id
     LEFT JOIN locations l ON l.id = e.location_id
     WHERE e.status = 'active' AND (r.slug = 'super_admin' OR ((r.slug = 'data_analyst' OR LOWER(TRIM(dg.title)) = 'data analyst')
       AND (e.location_id = ? OR l.code = 'ALL'
         OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?)
         OR EXISTS (SELECT 1 FROM user_access_profiles p WHERE p.employee_id = e.id AND p.all_locations = 1))))`,
    [locationId, locationId],
  );
  return [...new Set([...(await storeManagerIds(locationId)), ...rows.map((r) => Number(r.id))])].filter((id) => !except.includes(id));
}

const day = (v: unknown) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v).slice(0, 10));
const plain = (iso: string) => iso.split('-').reverse().join('-');
/** A longer notice than this is a typing mistake. */
const MAX_DAYS_OFF = 180;

const changed = () => broadcastEvent('mall:updated', { module: 'employee-request' });

export class EmployeeRequestService {
  static async people(user: AuthUser, unitId: number, search: string) {
    const unit = await ownUnit(user, unitId);
    const who = available(unit);
    const q = `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.full_name, e.employee_code, e.photo_url, dg.title AS designation, d.name AS department, s.name AS section, f.name AS floor,
              q.id AS open_id, q.requested_by
       FROM employees e JOIN roles r ON r.id = e.role_id
       LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN mall_sections s ON s.id = e.section_id LEFT JOIN mall_floors f ON f.id = COALESCE(e.floor_id, s.floor_id)
       LEFT JOIN employee_requests q ON q.pending_key = e.id
       WHERE ${who.sql}${search.trim() ? ' AND (e.full_name LIKE ? OR e.employee_code LIKE ? OR d.name LIKE ? OR s.name LIKE ? OR dg.title LIKE ?)' : ''}
       ORDER BY e.full_name LIMIT 50`,
      search.trim() ? [...who.params, q, q, q, q, q] : who.params,
    );
    const text = (v: unknown) => (v ? String(v) : null);
    return {
      people: rows.map((r) => ({
        id: Number(r.id), fullName: String(r.full_name), employeeCode: String(r.employee_code), photoUrl: text(r.photo_url), designation: text(r.designation),
        place: [r.section, r.department, r.floor].filter(Boolean).filter((v, i, all) => all.indexOf(v) === i).join(' · ') || null,
        /** Already asked for by this head, or by somebody else. */
        asked: r.open_id ? (Number(r.requested_by) === user.id ? 'mine' : 'other') : null,
      })),
    };
  }

  static async create(user: AuthUser, input: { unitId: number; employeeId: number; reason?: string | null }, ip?: string) {
    const unit = await ownUnit(user, input.unitId);
    if (input.employeeId === user.id) throw ApiError.badRequest('You cannot ask for yourself.');
    const who = available(unit);
    const id = await transaction(async (conn) => {
      await txQuery(conn, 'SELECT id FROM employees WHERE id = ? FOR UPDATE', [input.employeeId]);
      const [emp] = await txQuery<{ department_id: number | null; section_id: number | null; floor_id: number | null }>(
        conn, `SELECT e.department_id, e.section_id, e.floor_id FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ? AND ${who.sql}`, [input.employeeId, ...who.params]);
      if (!emp) throw ApiError.badRequest('This person cannot be asked for. Choose an active employee of your store who works outside your department.');
      const [open] = await txQuery<{ id: number }>(conn, 'SELECT id FROM employee_requests WHERE pending_key = ?', [input.employeeId]);
      if (open) throw ApiError.conflict('A request for this person is already waiting for a decision.');
      const res = await txExecute(conn,
        `INSERT INTO employee_requests (employee_id, location_id, assignment_id, from_department_id, from_section_id, from_floor_id, to_department_id, to_section_id, reason, pending_key, requested_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [input.employeeId, unit.location_id, unit.id, emp.department_id, emp.section_id, emp.floor_id, unit.department_id, unit.section_id, input.reason?.trim() || null, input.employeeId, user.id]);
      return Number(res.insertId);
    });
    const name = (await queryOne<{ full_name: string }>('SELECT full_name FROM employees WHERE id = ?', [input.employeeId]))?.full_name ?? '';
    await recordAudit({ actorId: user.id, action: 'employee_request.created', entityType: 'employee', entityId: input.employeeId, after: { requestId: id, unit: unit.name, reason: input.reason ?? null }, ip });
    await NotificationService.notify({
      employeeIds: await deciderIds(unit.location_id, [user.id, input.employeeId]), type: 'employee', actorId: user.id, link: DECIDE_LINK,
      title: `Employee request: ${name}`, body: `${user.fullName} asks for ${name} in ${unit.name}.${input.reason?.trim() ? ` ${input.reason.trim()}` : ''}`,
    });
    changed();
    return { id, status: 'pending' };
  }

  /** A head reports that somebody of their own team resigned. */
  static async resign(user: AuthUser, input: { unitId: number; employeeId: number; lastDay: string; reason?: string | null }, ip?: string) {
    const unit = await ownUnit(user, input.unitId);
    if (input.employeeId === user.id) throw ApiError.badRequest('You cannot send this for yourself. Ask your manager or HR.');
    const away = Math.abs(Date.parse(input.lastDay) - Date.parse(today())) / 86_400_000;
    if (!isValidIsoDate(input.lastDay) || away > MAX_DAYS_OFF) throw ApiError.badRequest('Check the last working day.');
    const reason = input.reason?.trim() || null;
    const { id, name } = await transaction(async (conn) => {
      const [emp] = await txQuery<{ full_name: string; department_id: number | null; section_id: number | null; floor_id: number | null }>(
        conn, `SELECT e.full_name, e.department_id, e.section_id, e.floor_id FROM employees e JOIN roles r ON r.id = e.role_id
               WHERE e.id = ? AND e.status = 'active' AND r.level < 40 AND e.location_id = ? AND e.${unit.scope_type === 'section' ? 'section_id' : 'department_id'} = ? FOR UPDATE`,
        [input.employeeId, unit.location_id, unit.scope_type === 'section' ? unit.section_id : unit.department_id]);
      if (!emp) throw ApiError.forbidden('You can only do this for an employee of your own team.');
      const [open] = await txQuery<{ id: number }>(
        conn, "SELECT id FROM employee_requests WHERE employee_id = ? AND (status = 'pending' OR (kind = 'resign' AND status = 'approved' AND applied_at IS NULL))", [input.employeeId]);
      if (open) throw ApiError.conflict('There is already an open request for this person.');
      const res = await txExecute(conn,
        `INSERT INTO employee_requests (kind, last_day, employee_id, location_id, assignment_id, from_department_id, from_section_id, from_floor_id, reason, pending_key, requested_by)
         VALUES ('resign', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [input.lastDay, input.employeeId, unit.location_id, unit.id, emp.department_id, emp.section_id, emp.floor_id, reason, input.employeeId, user.id]);
      return { id: Number(res.insertId), name: emp.full_name };
    });
    await recordAudit({ actorId: user.id, action: 'employee_request.resignation', entityType: 'employee', entityId: input.employeeId, after: { requestId: id, unit: unit.name, lastDay: input.lastDay, reason }, ip });
    await NotificationService.notify({
      employeeIds: await deciderIds(unit.location_id, [user.id, input.employeeId]), type: 'employee', actorId: user.id, link: DECIDE_LINK,
      title: `Resignation: ${name}`, body: `${user.fullName} reports that ${name} of ${unit.name} resigned. Last working day ${plain(input.lastDay)}.${reason ? ` ${reason}` : ''}`,
    });
    changed();
    return { id, status: 'pending' };
  }

  /** Whom this person can report as leaving: a head their own team, a manager the people of their stores. */
  static async canLeave(user: AuthUser, search: string) {
    const manages = decidesEmployeeRequests(user) || user.permissions.includes('employees.manage') || user.permissions.includes('*');
    const stores = manages ? await allowedLocationIds(user) : null;
    if (manages && stores !== null && stores.length === 0) return { people: [] };
    const q = `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`;
    const unit = `(SELECT sa.id FROM supervisor_assignments sa WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.location_id = e.location_id
      AND ((sa.scope_type = 'section' AND sa.section_id = e.section_id) OR (sa.scope_type = 'department' AND sa.department_id = e.department_id)) ORDER BY sa.id LIMIT 1)`;
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.full_name, e.employee_code, e.photo_url, dg.title AS designation, COALESCE(s.name, d.name) AS place, ${unit} AS unit_id
       FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN mall_sections s ON s.id = e.section_id
       WHERE e.status = 'active' AND e.id <> ? AND r.level < ? AND (e.full_name LIKE ? OR e.employee_code LIKE ?)
         AND NOT EXISTS (SELECT 1 FROM employee_requests q WHERE q.employee_id = e.id AND (q.status = 'pending' OR (q.kind = 'resign' AND q.status = 'approved' AND q.applied_at IS NULL)))
         ${manages ? (stores === null ? '' : 'AND e.location_id IN (?)') : `AND ${unit} IS NOT NULL`}
       ORDER BY e.full_name LIMIT 100`,
      [user.id, user.id, manages ? user.roleLevel : 40, q, q, ...(manages ? (stores === null ? [] : [stores]) : [user.id])]);
    const text = (v: unknown) => (v ? String(v) : null);
    return { people: rows.map((r) => ({ id: Number(r.id), fullName: String(r.full_name), employeeCode: String(r.employee_code), photoUrl: text(r.photo_url), designation: text(r.designation), place: text(r.place) })) };
  }

  /**
   * Somebody is leaving, sent from the People Leaving page. A head's report waits for a manager, and so
   * does the one of a manager who only decides requests; whoever may change employees anyway records it at once.
   */
  static async leaving(user: AuthUser, input: { employeeId: number; lastDay: string; reason?: string | null }, ip?: string) {
    const unit = await queryOne<{ id: number }>(
      `SELECT sa.id FROM supervisor_assignments sa JOIN employees e ON e.id = ? AND e.location_id = sa.location_id
       WHERE sa.employee_id = ? AND sa.is_active = 1 AND ((sa.scope_type = 'section' AND sa.section_id = e.section_id) OR (sa.scope_type = 'department' AND sa.department_id = e.department_id)) ORDER BY sa.id LIMIT 1`,
      [input.employeeId, user.id]);
    const records = user.permissions.includes('employees.manage') || user.permissions.includes('*');
    if (!records && !decidesEmployeeRequests(user)) {
      if (!unit) throw ApiError.forbidden('You can only do this for an employee of your own team.');
      return EmployeeRequestService.resign(user, { ...input, unitId: Number(unit.id) }, ip);
    }
    if (input.employeeId === user.id) throw ApiError.badRequest('You cannot send this for yourself. Ask your manager or HR.');
    const away = Math.abs(Date.parse(input.lastDay) - Date.parse(today())) / 86_400_000;
    if (!isValidIsoDate(input.lastDay) || away > MAX_DAYS_OFF) throw ApiError.badRequest('Check the last working day.');
    const stores = await rawAllowedLocationIds(user);
    await assertCanManageEmployee(user, input.employeeId, 'record the leaving of');
    const reason = input.reason?.trim() || null;
    const { id, name, locationId } = await transaction(async (conn) => {
      const [emp] = await txQuery<{ full_name: string; location_id: number | null; department_id: number | null; section_id: number | null; floor_id: number | null }>(
        conn, "SELECT full_name, location_id, department_id, section_id, floor_id FROM employees WHERE id = ? AND status = 'active' FOR UPDATE", [input.employeeId]);
      if (!emp || !emp.location_id || (stores !== null && !stores.includes(Number(emp.location_id)))) throw ApiError.forbidden('This person is not an active employee of your store.');
      const [open] = await txQuery<{ id: number }>(
        conn, "SELECT id FROM employee_requests WHERE employee_id = ? AND (status = 'pending' OR (kind = 'resign' AND status = 'approved' AND applied_at IS NULL))", [input.employeeId]);
      if (open) throw ApiError.conflict('There is already an open request for this person.');
      const res = await txExecute(conn,
        `INSERT INTO employee_requests (kind, last_day, employee_id, location_id, assignment_id, from_department_id, from_section_id, from_floor_id, reason, status, pending_key, requested_by, reviewed_by, reviewed_at)
         VALUES ('resign', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${records ? 'NOW(3)' : 'NULL'})`,
        [input.lastDay, input.employeeId, emp.location_id, unit ? unit.id : 0, emp.department_id, emp.section_id, emp.floor_id, reason, records ? 'approved' : 'pending', records ? null : input.employeeId, user.id, records ? user.id : null]);
      return { id: Number(res.insertId), name: emp.full_name, locationId: Number(emp.location_id) };
    });
    await recordAudit({ actorId: user.id, action: records ? 'employee_request.leaving_recorded' : 'employee_request.resignation', entityType: 'employee', entityId: input.employeeId, after: { requestId: id, lastDay: input.lastDay, reason }, ip });
    if (records) {
      await ExitChecklistService.start(input.employeeId, input.lastDay);
      if (input.lastDay <= today()) await EmployeeRequestService.applyResignation(id);
    } else {
      await NotificationService.notify({
        employeeIds: await deciderIds(locationId, [user.id, input.employeeId]), type: 'employee', actorId: user.id, link: DECIDE_LINK,
        title: `Resignation: ${name}`, body: `${user.fullName} reports that ${name} is leaving. Last working day ${plain(input.lastDay)}.${reason ? ` ${reason}` : ''}`,
      });
    }
    changed();
    return { id, status: records ? 'approved' : 'pending' };
  }

  /** Approved resignations whose last working day has passed. Runs every night. */
  static async applyDueResignations(): Promise<number> {
    const due = await query<{ id: number }>("SELECT id FROM employee_requests WHERE kind = 'resign' AND status = 'approved' AND applied_at IS NULL AND last_day < ?", [today()]);
    for (const row of due) await EmployeeRequestService.applyResignation(Number(row.id));
    if (due.length > 0) changed();
    return due.length;
  }

  private static async applyResignation(id: number) {
    const row = await queryOne<{ employee_id: number; reviewed_by: number; last_day: unknown; reason: string | null }>('SELECT employee_id, reviewed_by, last_day, reason FROM employee_requests WHERE id = ?', [id]);
    if (!row) return;
    await ExitChecklistService.start(Number(row.employee_id), day(row.last_day));
    await EmployeeService.applyResignation(Number(row.employee_id), Number(row.reviewed_by), day(row.last_day), row.reason);
    await execute('UPDATE employee_requests SET applied_at = NOW(3) WHERE id = ?', [id]);
  }

  static async review(user: AuthUser, id: number, input: { approve: boolean; note?: string | null }, ip?: string) {
    if (!decidesEmployeeRequests(user)) throw ApiError.forbidden('Employee requests are decided by the store managers, the Data Analyst or the Super Admin.');
    const row = await queryOne<{ kind: 'move' | 'resign'; last_day: unknown; employee_id: number; requested_by: number; location_id: number; assignment_id: number; full_name: string; assigned_supervisor_id: number | null; unit: string | null }>(
      `SELECT q.kind, q.last_day, q.employee_id, q.requested_by, q.location_id, q.assignment_id, e.full_name, e.assigned_supervisor_id, COALESCE(s.name, d.name) AS unit
       FROM employee_requests q JOIN employees e ON e.id = q.employee_id
       LEFT JOIN mall_sections s ON s.id = q.to_section_id LEFT JOIN departments d ON d.id = q.to_department_id WHERE q.id = ?`, [id]);
    if (!row) throw ApiError.notFound('Request not found.');
    const stores = await rawAllowedLocationIds(user);
    if (stores !== null && !stores.includes(Number(row.location_id))) throw ApiError.forbidden('This request belongs to another store.');
    if (Number(row.requested_by) === user.id) throw ApiError.forbidden('Someone else must decide your own request.');
    if (Number(row.employee_id) === user.id) throw ApiError.forbidden('Someone else must decide a request about you.');

    const note = input.note?.trim() || null;
    const taken = await execute('UPDATE employee_requests SET status = ?, pending_key = NULL, reviewed_by = ?, reviewed_at = NOW(3), review_note = ? WHERE id = ? AND status = \'pending\'',
      [input.approve ? 'approved' : 'rejected', user.id, note, id]);
    if (taken.affectedRows === 0) throw ApiError.conflict('This request was already decided.');
    const employeeId = Number(row.employee_id);
    if (row.kind === 'resign') {
      const lastDay = day(row.last_day);
      // On the last day or later it takes effect now; before that the person works on.
      const now = input.approve && lastDay <= today();
      if (input.approve) await ExitChecklistService.start(employeeId, lastDay);
      if (now) await EmployeeRequestService.applyResignation(id);
      await recordAudit({ actorId: user.id, action: input.approve ? 'employee_request.approved' : 'employee_request.rejected', entityType: 'employee', entityId: employeeId, after: { requestId: id, resignation: true, lastDay, note }, ip });
      await NotificationService.notify({
        employeeIds: [Number(row.requested_by)].filter((e) => e !== user.id), type: 'employee', actorId: user.id, link: ASK_LINK,
        title: `Resignation of ${row.full_name} ${input.approve ? 'accepted' : 'not accepted'}`,
        body: `${!input.approve ? 'They stay in your team.' : now ? 'They are no longer in your team list.' : `They stay in your team list until ${plain(lastDay)}.`}${input.approve ? ' Collect the ID card, uniform and stock: see People Leaving.' : ''}${note ? ` ${note}` : ''}`,
      });
      changed();
      return { ok: true, status: input.approve ? 'approved' : 'rejected' };
    }
    if (input.approve) {
      try {
        await SectionHeadService.moveApproved(user, { assignmentId: Number(row.assignment_id), headId: Number(row.requested_by), employeeId }, ip);
      } catch (err) {
        // Not moved, so not approved either: the request waits again.
        await execute("UPDATE employee_requests SET status = 'pending', pending_key = employee_id, reviewed_by = NULL, reviewed_at = NULL, review_note = NULL WHERE id = ?", [id]);
        throw err;
      }
    }
    await recordAudit({ actorId: user.id, action: input.approve ? 'employee_request.approved' : 'employee_request.rejected', entityType: 'employee', entityId: employeeId, after: { requestId: id, unit: row.unit, note }, ip });

    const tell = (employeeIds: number[], title: string, body: string, link: string) =>
      NotificationService.notify({ employeeIds: employeeIds.filter((e) => e !== user.id), type: 'employee', actorId: user.id, title, body, link });
    await tell([Number(row.requested_by)], `${row.full_name} ${input.approve ? 'joins your team' : 'was not approved'}`,
      `${input.approve ? `Now in ${row.unit ?? 'your department'}.` : 'They stay where they are.'}${note ? ` ${note}` : ''}`, input.approve ? '/my-section/team' : ASK_LINK);
    if (input.approve) {
      await tell([employeeId], `You now work in ${row.unit ?? 'another department'}`, 'Your department was changed after an approved request.', '/my/details');
      const before = row.assigned_supervisor_id ? Number(row.assigned_supervisor_id) : null;
      if (before && before !== Number(row.requested_by)) await tell([before], `${row.full_name} left your team`, `They now work in ${row.unit ?? 'another department'}.`, '/my-section/team');
      emitToEmployee(employeeId, 'permissions:updated', { employeeId });
    }
    changed();
    return { ok: true, status: input.approve ? 'approved' : 'rejected' };
  }

  static async cancel(user: AuthUser, id: number, ip?: string) {
    const res = await execute("UPDATE employee_requests SET status = 'cancelled', pending_key = NULL WHERE id = ? AND requested_by = ? AND status = 'pending'", [id, user.id]);
    if (res.affectedRows === 0) throw ApiError.conflict('Only your own waiting request can be taken back.');
    await recordAudit({ actorId: user.id, action: 'employee_request.cancelled', entityType: 'employee_request', entityId: id, ip });
    changed();
    return { ok: true };
  }

  /** Own requests, and for those who decide the ones of their stores. */
  static async list(user: AuthUser) {
    const decides = decidesEmployeeRequests(user);
    const stores = decides ? await allowedLocationIds(user) : [];
    const where = stores === null ? '1 = 1' : `(q.requested_by = ?${stores.length ? ` OR q.location_id IN (${stores.map(() => '?').join(',')})` : ''})`;
    const rows = await query<Record<string, unknown>>(
      `SELECT q.*, e.full_name, e.employee_code, e.photo_url, dg.title AS designation, l.name AS store,
              rb.full_name AS requested_by_name, rv.full_name AS reviewed_by_name,
              fd.name AS from_department, fs.name AS from_section, ff.name AS from_floor, COALESCE(ts.name, td.name) AS to_unit, tf.name AS to_floor
       FROM employee_requests q JOIN employees e ON e.id = q.employee_id JOIN locations l ON l.id = q.location_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN employees rb ON rb.id = q.requested_by LEFT JOIN employees rv ON rv.id = q.reviewed_by
       LEFT JOIN departments fd ON fd.id = q.from_department_id LEFT JOIN mall_sections fs ON fs.id = q.from_section_id LEFT JOIN mall_floors ff ON ff.id = COALESCE(q.from_floor_id, fs.floor_id)
       LEFT JOIN departments td ON td.id = q.to_department_id LEFT JOIN mall_sections ts ON ts.id = q.to_section_id LEFT JOIN mall_floors tf ON tf.id = COALESCE(ts.floor_id, td.floor_id)
       WHERE ${where} ORDER BY q.status = 'pending' DESC, q.id DESC LIMIT 100`,
      stores === null ? [] : [user.id, ...stores],
    );
    const text = (v: unknown) => (v ? String(v) : null);
    const place = (...parts: unknown[]) => parts.filter(Boolean).filter((v, i, all) => all.indexOf(v) === i).join(' · ') || null;
    return {
      canDecide: decides,
      requests: rows.map((r) => {
        const mine = Number(r.requested_by) === user.id;
        const pending = r.status === 'pending';
        return {
          id: Number(r.id), kind: r.kind === 'resign' ? 'resign' : 'move', lastDay: r.last_day ? day(r.last_day) : null, applied: Boolean(r.applied_at), employeeId: Number(r.employee_id), employeeName: String(r.full_name), employeeCode: String(r.employee_code), photoUrl: text(r.photo_url),
          designation: text(r.designation), storeName: String(r.store), from: place(r.from_section, r.from_department, r.from_floor), to: place(r.to_unit, r.to_floor),
          reason: text(r.reason), status: String(r.status), requestedByName: text(r.requested_by_name), reviewedByName: text(r.reviewed_by_name), reviewNote: text(r.review_note),
          createdAt: toIso(String(r.created_at)), reviewedAt: r.reviewed_at ? toIso(String(r.reviewed_at)) : null,
          canDecide: pending && decides && !mine && Number(r.employee_id) !== user.id, canCancel: pending && mine,
        };
      }),
    };
  }
}
