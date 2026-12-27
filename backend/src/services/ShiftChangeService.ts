import { query, queryOne, transaction, txExecute, txQuery } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { toIso } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { storeManagerIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { DepartmentAttendanceService } from './DepartmentAttendanceService.js';
import { NotificationService } from './NotificationService.js';

/**
 * Changing an employee's shift.
 * HR, store managers, assistant store managers and the Super Admin change it at once.
 * Section and department heads ask, and one of those people, or the department head above a
 * section head, approves. Nobody approves their own request or a change to their own shift.
 */

/** Shift name shown for an employee (alias e); the default matches the register. */
export const SHIFT_SQL = "COALESCE(NULLIF(e.shift_code, ''), IF(e.gender = 'female', 'FEM2', 'MEN2'))";

const APPROVER_ROLES = new Set([
  'super_admin', 'company_owner', 'executive', 'general_manager',
  'hr_manager', 'hr_executive', 'store_manager', 'location_manager', 'assistant_store_manager',
]);
const DEPARTMENT_HEAD_ROLES = new Set(['department_head', 'saree_department_head']);

export type ShiftMode = 'direct' | 'request' | 'none';

async function headScope(user: AuthUser): Promise<'department' | 'section' | null> {
  const rows = await query<{ scope_type: string }>(
    "SELECT DISTINCT scope_type FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 AND scope_type IN ('department','section')",
    [user.id],
  );
  if (DEPARTMENT_HEAD_ROLES.has(user.roleSlug) || rows.some((r) => r.scope_type === 'department')) return 'department';
  return rows.length > 0 ? 'section' : null;
}

async function access(user: AuthUser): Promise<{ mode: ShiftMode; canReview: boolean }> {
  if (APPROVER_ROLES.has(user.roleSlug)) return { mode: 'direct', canReview: true };
  const head = await headScope(user);
  if (head) return { mode: 'request', canReview: head === 'department' };
  return { mode: user.permissions.includes('attendance.manage') ? 'request' : 'none', canReview: false };
}

async function assertInScope(user: AuthUser, employeeId: number): Promise<void> {
  const { authorizedEmployeeIds } = await DepartmentAttendanceService.resolveScopeContext(user);
  if (authorizedEmployeeIds !== null && !authorizedEmployeeIds.includes(employeeId)) {
    throw ApiError.forbidden('This employee is outside your team or store.');
  }
}

/** Everyone who may approve for this employee, except the people who cannot decide it. */
async function approverIds(locationId: number | null, departmentId: number | null, except: number[]): Promise<number[]> {
  const [store, hr, heads] = await Promise.all([
    locationId ? storeManagerIds(locationId) : [],
    query<{ id: number }>(
      `SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.status = 'active' AND r.slug = 'hr_manager'
         AND (? IS NULL OR e.location_id IS NULL OR e.location_id = ?
           OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?)
           OR EXISTS (SELECT 1 FROM user_access_profiles p WHERE p.employee_id = e.id AND p.all_locations = 1))`,
      [locationId, locationId, locationId],
    ),
    departmentId ? query<{ id: number }>(
      `SELECT sa.employee_id AS id FROM supervisor_assignments sa JOIN employees e ON e.id = sa.employee_id AND e.status = 'active'
       WHERE sa.scope_type = 'department' AND sa.department_id = ? AND sa.is_active = 1`,
      [departmentId],
    ) : [],
  ]);
  const usable = (ids: number[]) => [...new Set(ids)].filter((id) => !except.includes(id));
  const ids = usable([...store, ...hr.map((r) => Number(r.id)), ...heads.map((r) => Number(r.id))]);
  if (ids.length > 0) return ids;
  return usable((await query<{ id: number }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active'")).map((r) => Number(r.id)));
}

const LINK = '/department-attendance?tab=shifts';

export class ShiftChangeService {
  static async mode(user: AuthUser): Promise<ShiftMode> {
    return (await access(user)).mode;
  }

  /** The shift names in use, with the two defaults. */
  static async shiftNames(): Promise<string[]> {
    const rows = await query<{ v: string }>("SELECT DISTINCT UPPER(TRIM(shift_code)) AS v FROM employees WHERE shift_code IS NOT NULL AND TRIM(shift_code) <> '' AND status <> 'deleted'");
    return [...new Set([...rows.map((r) => String(r.v)), 'FEM2', 'MEN2'])].sort();
  }

  static async change(user: AuthUser, input: { employeeId: number; toShift: string; reason?: string | null }, ip?: string) {
    const { mode } = await access(user);
    if (mode === 'none') throw ApiError.forbidden('You do not have permission to change shifts.');
    const own = input.employeeId === user.id && user.roleSlug !== 'super_admin';
    await assertInScope(user, input.employeeId);
    const emp = await queryOne<{ full_name: string; status: string; shift: string; location_id: number | null; department_id: number | null }>(
      `SELECT e.full_name, e.status, ${SHIFT_SQL} AS shift, e.location_id, e.department_id FROM employees e WHERE e.id = ?`,
      [input.employeeId],
    );
    if (!emp || emp.status !== 'active') throw ApiError.notFound('Employee not found.');
    const toShift = input.toShift.trim().toUpperCase();
    if (!(await ShiftChangeService.shiftNames()).includes(toShift)) throw ApiError.badRequest('Choose one of the listed shifts.');
    if (toShift === emp.shift.toUpperCase()) throw ApiError.badRequest(`${emp.full_name} is already on ${toShift}.`);
    const direct = mode === 'direct' && !own;

    const id = await transaction(async (conn) => {
      // Locking the employee makes two changes at the same moment wait for each other.
      await txQuery(conn, 'SELECT id FROM employees WHERE id = ? FOR UPDATE', [input.employeeId]);
      const [open] = await txQuery<{ id: number; to_shift: string }>(conn, 'SELECT id, to_shift FROM shift_change_requests WHERE pending_key = ?', [input.employeeId]);
      if (open && !direct) throw ApiError.conflict(`A change to ${open.to_shift} is already waiting for approval.`);
      if (open) {
        await txExecute(conn, "UPDATE shift_change_requests SET status = 'cancelled', pending_key = NULL, reviewed_by = ?, reviewed_at = NOW(3), review_note = ? WHERE id = ?", [user.id, `Changed to ${toShift} instead`, open.id]);
      }
      if (direct) await txExecute(conn, 'UPDATE employees SET shift_code = ? WHERE id = ?', [toShift, input.employeeId]);
      const res = await txExecute(
        conn,
        `INSERT INTO shift_change_requests (employee_id, location_id, from_shift, to_shift, reason, status, pending_key, requested_by, reviewed_by, reviewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${direct ? 'NOW(3)' : 'NULL'})`,
        [input.employeeId, emp.location_id, emp.shift, toShift, input.reason?.trim() || null, direct ? 'approved' : 'pending', direct ? null : input.employeeId, user.id, direct ? user.id : null],
      );
      return Number(res.insertId);
    });

    await recordAudit({ actorId: user.id, action: direct ? 'shift.changed' : 'shift.change_requested', entityType: 'employee', entityId: input.employeeId, before: { shift: emp.shift }, after: { shift: toShift, requestId: id, reason: input.reason ?? null }, ip });
    if (!direct) {
      await NotificationService.notify({
        employeeIds: await approverIds(emp.location_id, emp.department_id, [user.id, input.employeeId]),
        type: 'attendance',
        title: `Shift change to approve: ${emp.full_name}`,
        body: `${user.fullName} asks to change ${emp.shift} to ${toShift}.${input.reason ? ` ${input.reason.trim()}` : ''}`,
        link: '/approvals?kind=shift',
        actorId: user.id,
      });
    }
    broadcastEvent('mall:updated', { module: 'shift' });
    return { id, status: direct ? 'approved' : 'pending', shiftCode: direct ? toShift : emp.shift, toShift };
  }

  static async review(user: AuthUser, id: number, input: { approve: boolean; note?: string | null }, ip?: string) {
    const { canReview } = await access(user);
    if (!canReview) throw ApiError.forbidden('Shift changes are approved by a department head, HR, the store manager or the Super Admin.');
    const row = await queryOne<{ employee_id: number; requested_by: number }>('SELECT employee_id, requested_by FROM shift_change_requests WHERE id = ?', [id]);
    if (!row) throw ApiError.notFound('Shift change not found.');
    await assertInScope(user, Number(row.employee_id));
    if (Number(row.requested_by) === user.id) throw ApiError.forbidden('Someone else must approve your own request.');
    if (Number(row.employee_id) === user.id) throw ApiError.forbidden('Someone else must approve a change to your own shift.');

    const done = await transaction(async (conn) => {
      const [r] = await txQuery<{ status: string; from_shift: string | null; to_shift: string }>(conn, 'SELECT status, from_shift, to_shift FROM shift_change_requests WHERE id = ? FOR UPDATE', [id]);
      if (r.status !== 'pending') throw ApiError.conflict('This shift change was already decided.');
      if (input.approve) await txExecute(conn, 'UPDATE employees SET shift_code = ? WHERE id = ?', [r.to_shift, row.employee_id]);
      await txExecute(conn, 'UPDATE shift_change_requests SET status = ?, pending_key = NULL, reviewed_by = ?, reviewed_at = NOW(3), review_note = ? WHERE id = ?',
        [input.approve ? 'approved' : 'rejected', user.id, input.note?.trim() || null, id]);
      return r;
    });
    const emp = await queryOne<{ full_name: string }>('SELECT full_name FROM employees WHERE id = ?', [row.employee_id]);
    await recordAudit({ actorId: user.id, action: input.approve ? 'shift.change_approved' : 'shift.change_rejected', entityType: 'employee', entityId: Number(row.employee_id), before: { shift: done.from_shift }, after: { shift: done.to_shift, requestId: id, note: input.note ?? null }, ip });
    await NotificationService.notify({
      employeeIds: [Number(row.requested_by)], type: 'attendance', actorId: user.id, link: LINK,
      title: `Shift change ${input.approve ? 'approved' : 'not approved'}: ${emp?.full_name ?? ''}`,
      body: `${done.from_shift ?? ''} to ${done.to_shift}.${input.note ? ` ${input.note.trim()}` : ''}`,
    });
    broadcastEvent('mall:updated', { module: 'shift' });
    return { ok: true, status: input.approve ? 'approved' : 'rejected' };
  }

  /** The person who asked can take the request back while nobody has decided it. */
  static async cancel(user: AuthUser, id: number, ip?: string) {
    await transaction(async (conn) => {
      const res = await txExecute(conn, "UPDATE shift_change_requests SET status = 'cancelled', pending_key = NULL WHERE id = ? AND requested_by = ? AND status = 'pending'", [id, user.id]);
      if (res.affectedRows === 0) throw ApiError.conflict('Only your own waiting request can be taken back.');
    });
    await recordAudit({ actorId: user.id, action: 'shift.change_cancelled', entityType: 'shift_change_request', entityId: id, ip });
    broadcastEvent('mall:updated', { module: 'shift' });
    return { ok: true };
  }

  static async list(user: AuthUser) {
    const { mode, canReview } = await access(user);
    const shifts = await ShiftChangeService.shiftNames();
    if (mode === 'none') return { mode, canReview, shifts, requests: [] };
    const { authorizedEmployeeIds: ids } = await DepartmentAttendanceService.resolveScopeContext(user);
    const where = ids === null ? '1 = 1' : `(c.requested_by = ?${ids.length ? ` OR c.employee_id IN (${ids.map(() => '?').join(',')})` : ''})`;
    const rows = await query<Record<string, unknown>>(
      `SELECT c.id, c.employee_id, e.full_name, e.employee_code, d.name AS department_name, c.from_shift, c.to_shift, c.reason, c.status,
              c.requested_by, rb.full_name AS requested_by_name, rv.full_name AS reviewed_by_name, c.review_note, c.created_at, c.reviewed_at
       FROM shift_change_requests c JOIN employees e ON e.id = c.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN employees rb ON rb.id = c.requested_by LEFT JOIN employees rv ON rv.id = c.reviewed_by
       WHERE ${where} ORDER BY c.status = 'pending' DESC, c.id DESC LIMIT 100`,
      ids === null ? [] : [user.id, ...ids],
    );
    return {
      mode, canReview, shifts,
      requests: rows.map((r) => {
        const mine = Number(r.requested_by) === user.id;
        const pending = r.status === 'pending';
        return {
          id: Number(r.id), employeeId: Number(r.employee_id), employeeName: String(r.full_name), employeeCode: String(r.employee_code),
          departmentName: r.department_name ? String(r.department_name) : null,
          fromShift: r.from_shift ? String(r.from_shift) : null, toShift: String(r.to_shift), reason: r.reason ? String(r.reason) : null, status: String(r.status),
          requestedByName: r.requested_by_name ? String(r.requested_by_name) : null, reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : null,
          reviewNote: r.review_note ? String(r.review_note) : null, createdAt: toIso(String(r.created_at)), reviewedAt: r.reviewed_at ? toIso(String(r.reviewed_at)) : null,
          canReview: pending && canReview && !mine && Number(r.employee_id) !== user.id, canCancel: pending && mine,
        };
      }),
    };
  }
}
