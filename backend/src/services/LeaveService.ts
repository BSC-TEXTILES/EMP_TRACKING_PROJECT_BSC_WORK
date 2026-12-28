import type { PoolConnection } from 'mysql2/promise';
import { execute, query, queryOne, transaction, txQuery } from '../db/index.js';
import { getSetting, recordAudit } from '../lib/audit.js';
import { today, toIso } from '../lib/dates.js';
import { MONTH_NAMES as MONTHS, WEEKDAY_NAMES, chargeableDays, dateRange, isValidIsoDate, isWeeklyOff } from '../lib/calendar.js';
import { emitToEmployee, getIO, broadcastEvent } from '../realtime/io.js';
import { WeeklyOffService } from './WeeklyOffService.js';
import { ApiError } from '../lib/http.js';
import { decidesNoLeave } from '../lib/headAccess.js';
import { hrOfStore, leaveAnswererIds, leaveTeamIds } from '../lib/leaveTeam.js';
import { headUnitEmployeeIds, isInSubtree, assertEmployeeAccess, locationEmployeeClause, locationEmployeeIds, rawAllowedLocationIds, subtreeIds } from '../lib/scope.js';
import { NotificationService } from './NotificationService.js';
import { AttendanceService } from './AttendanceService.js';
import { AuthService, type AuthUser } from './AuthService.js';

export type HalfDaySlot = 'first_half' | 'second_half';
export type RequestKind = 'leave' | 'weekly_off' | 'half_day';

const SLOT_LABEL: Record<HalfDaySlot, string> = { first_half: 'First Half', second_half: 'Second Half' };
/** Default order in which a half day is charged (HR policy setting `leave_policy.half_day_order`). */
const DEFAULT_HALF_DAY_ORDER = 'CL,EL,SL';

function describeRequest(kind: string | null | undefined, startDate: string, endDate: string, slot?: string | null): string {
  const start = String(startDate).slice(0, 10);
  const end = String(endDate).slice(0, 10);
  if (kind === 'weekly_off') return `Weekly off on ${start}`;
  if (slot === 'first_half' || slot === 'second_half') return `Half-day leave (${SLOT_LABEL[slot]}) on ${start}`;
  return start === end ? `Leave on ${start}` : `Leave ${start} → ${end}`;
}

/** Runs SQL on a transaction connection, so balances are re-validated under the employee row lock. */
function runnerFor(conn: PoolConnection) {
  return <T>(sql: string, params: unknown[]) => txQuery<T>(conn, sql, params);
}

async function recordHistory(
  conn: PoolConnection | null,
  leaveRequestId: number,
  action: string,
  fromStatus: string | null,
  toStatus: string,
  actorId: number | null,
  note?: string | null,
): Promise<void> {
  const sql = 'INSERT INTO leave_request_history (leave_request_id, action, from_status, to_status, actor_id, note) VALUES (?, ?, ?, ?, ?, ?)';
  const params = [leaveRequestId, action, fromStatus, toStatus, actorId, note ? String(note).slice(0, 500) : null];
  if (conn) await conn.query(sql, params);
  else await execute(sql, params);
}

export class LeaveService {
  static async applicationContext(employeeId: number) {
    const employee = await queryOne<{ id: number; full_name: string; location_id: number | null; location_name: string | null; manager_id: number | null }>(
      `SELECT e.id, e.full_name, e.location_id, l.name location_name, e.manager_id
       FROM employees e LEFT JOIN locations l ON l.id = e.location_id WHERE e.id = ?`, [employeeId]);
    if (!employee) throw ApiError.notFound('Employee not found');

    // 1. Resolve manager (direct manager first, then location manager, then fallback to Super Admin)
    let manager: { id: number; name: string } | null = null;
    // Leave is not the work of a Junior Admin Manager: the one they report to answers instead.
    const passed = new Set<number>([employeeId]);
    for (let next = employee.manager_id ? Number(employee.manager_id) : null; next && !passed.has(next) && !manager;) {
      passed.add(next);
      const above: { id: number; full_name: string; manager_id: number | null; slug: string } | null = await queryOne(
        "SELECT e.id, e.full_name, e.manager_id, r.slug FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ? AND e.status = 'active'", [next]);
      if (above && !decidesNoLeave(above.slug)) manager = { id: Number(above.id), name: above.full_name };
      next = above?.manager_id ? Number(above.manager_id) : null;
    }
    if (!manager && employee.location_id) {
      const locMgr = await queryOne<{ id: number; full_name: string }>(
        `SELECT e.id, e.full_name FROM employees e
         JOIN roles r ON r.id = e.role_id
         WHERE e.status = 'active' AND e.id <> ?
         AND (e.location_id = ? OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?))
         AND (r.slug IN ('store_manager', 'department_manager', 'location_manager', 'manager') OR r.level >= 40)
         ORDER BY r.level DESC, e.full_name LIMIT 1`,
        [employeeId, employee.location_id, employee.location_id],
      );
      if (locMgr) {
        manager = { id: Number(locMgr.id), name: locMgr.full_name };
      }
    }
    // Approval routes must stay within the employee's assigned location.
    const hrApprovers = employee.location_id ? await hrOfStore(Number(employee.location_id), employeeId) : [];
    const effectiveLocationId = employee.location_id;
    const effectiveLocationName = employee.location_name;

    const issues: string[] = [];
    if (!employee.location_id) issues.push('No location is assigned. Contact administration.');
    if (!manager) issues.push('No reporting manager could be assigned. Contact administration.');
    if (!hrApprovers.length) issues.push('No HR approver could be found. Contact administration.');

    return {
      employeeName: employee.full_name,
      locationId: effectiveLocationId,
      locationName: effectiveLocationName,
      manager,
      hrApprovers,
      canApply: issues.length === 0,
      issues,
    };
  }

  static async types() {
    return query<{ id: number; name: string; code: string; annual_quota: number; is_paid: number; requires_document: number }>(
      'SELECT id, name, code, annual_quota, is_paid, requires_document FROM leave_types WHERE is_active = 1 ORDER BY name',
    );
  }

  static async balances(employeeId: number, year = new Date().getFullYear()) {
    const types = await LeaveService.types();
    const rows = await query<{ leave_type_id: number; allocated: number; used: number }>(
      'SELECT leave_type_id, allocated, used FROM leave_balances WHERE employee_id = ? AND balance_year = ?',
      [employeeId, year],
    );
    const compOff = types.some((t) => t.code === 'CO') ? await WeeklyOffService.compOffTotals(employeeId) : null;
    return types.map((t) => {
      const row = rows.find((r) => Number(r.leave_type_id) === Number(t.id));
      // Comp-off is earned by working Sundays / holidays and does not reset on 1 January.
      const allocated = t.code === 'CO' && compOff ? compOff.allocated : row ? Number(row.allocated) : Number(t.annual_quota);
      const used = t.code === 'CO' && compOff ? compOff.used : row ? Number(row.used) : 0;
      return {
        leaveTypeId: Number(t.id),
        name: t.name,
        code: t.code,
        allocated,
        used,
        available: Math.max(0, allocated - used),
        requiresDocument: Boolean(t.requires_document),
        isPaid: Boolean(t.is_paid),
      };
    });
  }

  /**
   * Days charged for a leave range: Sundays (weekly offs) and public holidays that
   * apply to the employee's location are never deducted from CL / SL / EL / CO.
   * Maternity leave is statutory and counted in calendar days.
   */
  static async dayBreakdown(
    employeeId: number,
    startDate: string,
    endDate: string,
    leaveTypeCode?: string | null,
    isHalfDay = false,
  ) {
    if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) throw ApiError.badRequest('Enter valid leave dates.');
    if (endDate < startDate) throw ApiError.badRequest('End date cannot be before the start date.');
    if (isHalfDay && startDate !== endDate) throw ApiError.badRequest('Half-day leave must start and end on the same date.');
    const holidays = await WeeklyOffService.employeeHolidays(employeeId, startDate, endDate);
    const weekday = await WeeklyOffService.employeeWeekday(employeeId);
    const split = chargeableDays(startDate, endDate, holidays.keys(), weekday);
    const calendarCounted = leaveTypeCode === 'ML';
    let chargedDays = calendarCounted ? split.calendarDays : split.charged.length;
    if (isHalfDay) {
      chargedDays = split.charged.length > 0 ? 0.5 : 0;
    }
    return {
      startDate,
      endDate,
      calendarDays: isHalfDay ? 0.5 : split.calendarDays,
      chargedDays,
      weeklyOffDays: calendarCounted ? 0 : split.weeklyOffs.length,
      holidayDays: calendarCounted ? 0 : split.publicHolidays.length,
      weeklyOffDates: split.weeklyOffs,
      holidays: split.publicHolidays.map((date) => ({ date, name: holidays.get(date) ?? 'Holiday' })),
      calendarCounted,
      isHalfDay,
    };
  }

  static async apply(
    employeeId: number,
    input: {
      leaveTypeId: number;
      startDate: string;
      endDate: string;
      reason?: string | null;
      hrApproverId?: number;
      documentFileId?: number | null;
      isHalfDay?: boolean;
      halfDaySlot?: 'first_half' | 'second_half' | null;
    },
    /** `filedBy` is the head who applies for an employee without a login. */
    context: { ip?: string; userAgent?: string; filedBy?: number } = {},
  ) {
    const filedBy = context.filedBy ?? employeeId;
    const routing = await LeaveService.applicationContext(employeeId);
    if (!routing.canApply) throw ApiError.conflict(routing.issues.join(' '));
    const hr = routing.hrApprovers.find((entry) => entry.id === input.hrApproverId)
      ?? (input.hrApproverId === undefined ? routing.hrApprovers[0] : undefined);
    if (!hr) throw ApiError.badRequest('Select an HR approver assigned to your location.');
    if (![input.startDate, input.endDate].every((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value)) {
      throw ApiError.badRequest('Enter valid leave dates.');
    }
    if (input.startDate.slice(0, 4) !== input.endDate.slice(0, 4)) throw ApiError.badRequest('Submit separate requests for each calendar year.');
    if (input.documentFileId) {
      const file = await queryOne<{ id: number }>("SELECT id FROM files WHERE id = ? AND owner_id = ? AND scan_status IN ('clean','validated')", [input.documentFileId, filedBy]);
      if (!file) throw ApiError.forbidden('Select a supporting document uploaded by you.');
    }
    if (input.endDate < input.startDate) throw ApiError.badRequest('End date cannot be before the start date.');
    if (input.startDate < today()) throw ApiError.badRequest('Leave cannot be requested for past dates.');
    const reason = (input.reason ?? '').trim();

    const isHalfDay = Boolean(input.isHalfDay);
    const halfDaySlot = isHalfDay ? (input.halfDaySlot ?? 'first_half') : null;
    if (isHalfDay) {
      if (input.startDate !== input.endDate) throw ApiError.badRequest('Half-day leave must start and end on the same date.');
      if (!['first_half', 'second_half'].includes(String(halfDaySlot))) {
        throw ApiError.badRequest('Select whether the half-day leave is for the First Half or Second Half.');
      }
    }

    const typeCode = await queryOne<{ code: string }>('SELECT code FROM leave_types WHERE id = ?', [input.leaveTypeId]);
    const breakdown = await LeaveService.dayBreakdown(employeeId, input.startDate, input.endDate, typeCode?.code, isHalfDay);
    if (typeCode?.code !== 'ML' && breakdown.calendarDays > 60) throw ApiError.badRequest('Leave requests cannot exceed 60 consecutive days.');
    const days = breakdown.chargedDays;
    if (days <= 0) {
      throw ApiError.badRequest('The selected dates are all weekly offs (Sundays) or public holidays, so no leave is needed.');
    }

    const overlap = await queryOne<{ id: number; is_half_day: number; half_day_slot: string | null }>(
      `SELECT id, is_half_day, half_day_slot FROM leave_requests WHERE employee_id = ? AND status IN ('pending_both','pending_manager','pending_hr','approved')
       AND request_kind <> 'weekly_off' AND start_date <= ? AND end_date >= ?`,
      [employeeId, input.endDate, input.startDate],
    );
    const overlapping = context.filedBy ? 'This employee already has a leave request for these dates.' : 'You already have a leave request overlapping these dates.';
    if (overlap) {
      const canCoexist = isHalfDay && Boolean(overlap.is_half_day) && overlap.half_day_slot && halfDaySlot && overlap.half_day_slot !== halfDaySlot;
      if (!canCoexist) {
        throw ApiError.conflict(overlapping);
      }
    }

    const type = await queryOne<{ id: number; annual_quota: number; requires_document: number; name: string; code: string; is_paid: number }>(
      'SELECT id, annual_quota, requires_document, name, code, is_paid FROM leave_types WHERE id = ? AND is_active = 1',
      [input.leaveTypeId],
    );
    if (!type) throw ApiError.badRequest('Select a valid leave type.');
    if (type.requires_document && !input.documentFileId) throw ApiError.badRequest('This leave type requires a supporting document.');

    const year = Number(input.startDate.slice(0, 4));
    const balance = await LeaveService.balances(employeeId, year);
    const selected = balance.find((b) => b.leaveTypeId === Number(input.leaveTypeId));

    // Special validation by leave type
    if (type.code === 'ML') {
      if (days > 182) throw ApiError.badRequest('Maternity leave cannot exceed 182 days (26 weeks).');
    } else if (type.code === 'PL') {
      if (days > 15) throw ApiError.badRequest('Paternity leave cannot exceed 15 days.');
    } else if (type.code === 'LWP' || !type.is_paid) {
      // Unpaid leave (Leave Without Pay) is uncapped upon approval
    } else if (selected && selected.allocated > 0 && days > selected.available) {
      throw ApiError.badRequest(`Insufficient ${selected.name} balance (${selected.available} day(s) available).`);
    }

    const employee = await queryOne<{ manager_id: number | null; full_name: string }>(
      'SELECT manager_id, full_name FROM employees WHERE id = ?',
      [employeeId],
    );

    const result = await transaction(async (conn) => {
      await conn.query('SELECT id FROM employees WHERE id = ? FOR UPDATE', [employeeId]);
      const [overlaps] = await conn.query<any[]>(
        "SELECT id, is_half_day, half_day_slot FROM leave_requests WHERE employee_id = ? AND status IN ('pending_both','pending_manager','pending_hr','approved') AND request_kind <> 'weekly_off' AND start_date <= ? AND end_date >= ?",
        [employeeId, input.endDate, input.startDate],
      );
      if (overlaps.length) {
        const canCoexist = isHalfDay && Boolean(overlaps[0].is_half_day) && overlaps[0].half_day_slot && halfDaySlot && overlaps[0].half_day_slot !== halfDaySlot;
        if (!canCoexist) throw ApiError.conflict(overlapping);
      }
      const [created] = await conn.query<any>(
        `INSERT INTO leave_requests (employee_id, leave_type_id, request_kind, start_date, end_date, days, weekly_off_days, holiday_days, reason, document_file_id, status, manager_id, request_location_id, hr_approver_id, is_half_day, half_day_slot, manager_status, hr_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_both', ?, ?, ?, ?, ?, 'pending', 'pending')`,
        [employeeId, input.leaveTypeId, isHalfDay ? 'half_day' : 'leave', input.startDate, input.endDate, days, breakdown.weeklyOffDays, breakdown.holidayDays, reason, input.documentFileId ?? null, routing.manager!.id, routing.locationId, hr.id, isHalfDay ? 1 : 0, halfDaySlot],
      );
      await recordHistory(conn, created.insertId, 'submitted', null, 'pending_both', filedBy);
      return created;
    });

    await recordAudit({
      actorId: filedBy,
      action: isHalfDay ? 'leave.applied_half_day' : 'leave.applied',
      entityType: 'leave_request',
      entityId: result.insertId,
      after: { ...input, employeeId, days, isHalfDay, halfDaySlot, weeklyOffDays: breakdown.weeklyOffDays, holidayDays: breakdown.holidayDays },
      ip: context?.ip,
      userAgent: context?.userAgent,
    });

    await LeaveService.notifySubmitted(employeeId, routing.manager!.id, hr.id, result.insertId, `${days} day(s) of ${type.name} leave`, filedBy);
    return { id: result.insertId, days, weeklyOffDays: breakdown.weeklyOffDays, holidayDays: breakdown.holidayDays };
  }

  // ------------------------------------------------------------ a head applies for an employee

  /** Employees have no login, so their section or department head applies for them. */
  private static async assertHeadOf(user: AuthUser, employeeId: number): Promise<void> {
    if (employeeId === user.id) throw ApiError.badRequest('Apply for your own leave on the Leave page.');
    if (decidesNoLeave(user.roleSlug)) throw ApiError.forbidden('Leave is handled by the heads, the managers and HR.');
    if (!(await headUnitEmployeeIds(user))?.includes(employeeId)) throw ApiError.forbidden('You can apply for leave only for employees of your own team.');
  }

  static async optionsFor(user: AuthUser, employeeId: number) {
    await LeaveService.assertHeadOf(user, employeeId);
    const [route, balances] = await Promise.all([LeaveService.applicationContext(employeeId), LeaveService.balances(employeeId)]);
    return { route, balances: balances.filter((b) => b.code !== 'WO') };
  }

  static async applyFor(user: AuthUser, employeeId: number, input: Parameters<typeof LeaveService.apply>[1], context: { ip?: string; userAgent?: string } = {}) {
    await LeaveService.assertHeadOf(user, employeeId);
    const type = await queryOne<{ code: string }>('SELECT code FROM leave_types WHERE id = ?', [input.leaveTypeId]);
    if (type?.code === 'WO') throw ApiError.badRequest('Mark the weekly off in Attendance.');
    const result = await LeaveService.apply(employeeId, input, { ...context, filedBy: user.id });
    // Applying is the head's own approval when the employee reports to them; HR still decides.
    const mine = await queryOne<{ id: number }>('SELECT id FROM leave_requests WHERE id = ? AND manager_id = ?', [result.id, user.id]);
    if ((mine && user.permissions.includes('leave.approve.manager')) || (await leaveTeamIds(user, true)).has(employeeId)) {
      await LeaveService.decide(result.id, user, { approve: true, stage: 'manager', note: 'Applied by the head' }, context);
    }
    return result;
  }

  /** The head who applied is told how it was decided. */
  private static async tellFiler(leaveId: number, actorId: number, title: string, body: string) {
    const filer = await queryOne<{ actor_id: number }>(
      `SELECT h.actor_id FROM leave_request_history h JOIN leave_requests l ON l.id = h.leave_request_id
       WHERE h.leave_request_id = ? AND h.action = 'submitted' AND h.actor_id <> l.employee_id LIMIT 1`, [leaveId]);
    if (!filer || Number(filer.actor_id) === actorId) return;
    await NotificationService.notify({ employeeIds: [Number(filer.actor_id)], type: 'leave', title, body, link: '/leave?tab=team', actorId });
  }

  // ------------------------------------------------------------ weekly off & half day

  /** Approval route (manager + HR) shared by the weekly-off and half-day applications. */
  private static async resolveRoute(employeeId: number, hrApproverId?: number) {
    const routing = await LeaveService.applicationContext(employeeId);
    if (!routing.canApply) throw ApiError.conflict(routing.issues.join(' '));
    const hr = routing.hrApprovers.find((entry) => entry.id === hrApproverId)
      ?? (hrApproverId === undefined && routing.hrApprovers.length >= 1 ? routing.hrApprovers[0] : undefined);
    if (!hr) throw ApiError.badRequest('Select an HR approver assigned to your location.');
    return { routing, hr };
  }

  /** All HR people of the employee's store, and the one written on the request. */
  private static async hrIdsFor(employeeId: number, chosen: number | null, locationId?: number | null): Promise<number[]> {
    const store = locationId ?? (await queryOne<{ location_id: number | null }>('SELECT location_id FROM employees WHERE id = ?', [employeeId]))?.location_id;
    const all = store ? (await hrOfStore(Number(store), employeeId)).map((h) => h.id) : [];
    return all.length > 0 ? all : chosen ? [Number(chosen)] : [];
  }

  private static async notifySubmitted(employeeId: number, managerId: number, hrId: number, requestId: number, summary: string, filedBy?: number) {
    const employee = await queryOne<{ full_name: string }>('SELECT full_name FROM employees WHERE id = ?', [employeeId]);
    const empName = employee?.full_name ?? 'An employee';
    // Every HR of the store; the first who answers decides.
    const hrIds = await LeaveService.hrIdsFor(employeeId, hrId);
    await NotificationService.notify({
      employeeIds: hrIds.filter((id) => id !== filedBy),
      type: 'leave',
      title: 'New Leave Request (HR Verification)',
      body: `${empName} applied for ${summary}. ${hrIds.length > 1 ? 'Any one of you in HR can answer it.' : 'Awaiting your Location HR verification.'}`,
      link: '/leave?tab=all',
      priority: 'high',
      actorId: employeeId,
    });
    // Notify Manager, unless the manager is the head who just applied for the employee.
    await NotificationService.notify({
      employeeIds: [managerId].filter((id) => id !== filedBy),
      type: 'leave',
      title: 'New Leave Request (Manager Approval)',
      body: `${empName} applied for ${summary}. Awaiting your reporting manager approval.`,
      link: '/leave?tab=team',
      priority: 'high',
      actorId: employeeId,
    });
    const others = (await leaveAnswererIds(employeeId)).filter((id) => ![managerId, filedBy, employeeId, ...hrIds].includes(id));
    if (others.length > 0) {
      await NotificationService.notify({
        employeeIds: others, type: 'leave', title: `Leave to approve: ${empName}`, body: `${empName} applied for ${summary}. One of you answers it, then HR.`,
        link: '/approvals?kind=leave', priority: 'high', actorId: employeeId,
      });
      for (const id of others) emitToEmployee(id, 'leave:updated', { reason: 'applied', id: requestId });
    }
    emitToEmployee(employeeId, 'leave:updated', { reason: 'applied', id: requestId });
    emitToEmployee(managerId, 'leave:updated', { reason: 'applied', id: requestId });
    for (const id of hrIds) emitToEmployee(id, 'leave:updated', { reason: 'applied', id: requestId });
    getIO()?.emit('leave:updated', { reason: 'applied', id: requestId });
  }

  /**
   * Weekly-off application: employee selects any eligible calendar date or continuous range (including weekdays).
   * Validated against monthly entitlement (based on number of Sundays in that month).
   * First step: submitted to Location-wise HR for verification (status: 'pending_hr').
   */
  static async applyWeeklyOff(
    employeeId: number,
    input: {
      date?: string;
      startDate?: string;
      endDate?: string;
      consecutive?: boolean;
      isAccumulated?: boolean;
      reason?: string | null;
      hrApproverId?: number;
    },
    context: { ip?: string; userAgent?: string } = {},
  ) {
    const sDate = (input.startDate || input.date || '').trim();
    const eDate = (input.endDate || input.date || sDate).trim();
    if (!isValidIsoDate(sDate) || !isValidIsoDate(eDate)) throw ApiError.badRequest('Select a valid weekly-off date range.');
    if (eDate < sDate) throw ApiError.badRequest('End date cannot be earlier than start date.');

    const requestedDates = dateRange(sDate, eDate);
    const days = requestedDates.length;
    if (days <= 0) throw ApiError.badRequest('Select at least one day for weekly off.');

    const { routing, hr } = await LeaveService.resolveRoute(employeeId, input.hrApproverId);
    const year = Number(sDate.slice(0, 4));
    const month = Number(sDate.slice(5, 7));
    const reason = (input.reason ?? '').trim();

    const isSingleDay = !input.consecutive && !input.isAccumulated && sDate === eDate;

    const assertAvailable = (balance: Awaited<ReturnType<typeof WeeklyOffService.monthBalance>>) => {
      if (isSingleDay && !balance.allDates.includes(sDate)) {
        throw ApiError.badRequest(`${sDate} is not your scheduled weekly-off day.`);
      }
      const currentMonthStart = `${today().slice(0, 7)}-01`;
      for (const d of requestedDates) {
        if (d < currentMonthStart) {
          throw ApiError.badRequest('Week-off cannot be requested for dates in closed previous months.');
        }
        const entry = balance.dates?.find((item) => item.date === d);
        if (entry?.status === 'not_eligible' || (balance.joiningDate && d < balance.joiningDate)) {
          throw ApiError.badRequest(`${d} is not eligible for weekly off (prior to joining date).`);
        }
        if (balance.takenDates?.includes(d)) {
          throw ApiError.conflict(`A week off on ${d} has already been approved.`);
        }
        if (balance.pendingDates?.includes(d)) {
          throw ApiError.conflict(`You already have a week-off request for ${d} awaiting approval.`);
        }
      }
      if (balance.available < days) {
        throw ApiError.conflict(
          `Insufficient weekly-off balance remaining for ${MONTHS[month - 1]} ${year} (Requested: ${days} day(s), Available: ${balance.available}, Allocated: ${balance.allocated}, Taken: ${balance.taken}, Pending: ${balance.pending}).`
        );
      }
    };

    // Fast pre-check
    const preCheck = await WeeklyOffService.monthBalance(employeeId, year, month);
    assertAvailable(preCheck);

    const typeRow = await queryOne<{ id: number }>("SELECT id FROM leave_types WHERE code = 'WO' LIMIT 1");
    if (!typeRow) throw ApiError.conflict('Weekly-off requests are not configured.');

    const created = await transaction(async (conn) => {
      await conn.query('SELECT id FROM employees WHERE id = ? FOR UPDATE', [employeeId]);
      const balance = await WeeklyOffService.monthBalance(employeeId, year, month, runnerFor(conn));
      assertAvailable(balance);

      const [overlap] = await conn.query<any[]>(
        `SELECT id FROM leave_requests
         WHERE employee_id = ? AND status IN ('pending_both','pending_manager','pending_hr','approved')
           AND start_date <= ? AND end_date >= ? LIMIT 1`,
        [employeeId, eDate, sDate],
      );
      if (overlap.length > 0) {
        throw ApiError.conflict(`You already have a leave or weekly-off request overlapping ${sDate} to ${eDate}.`);
      }

      try {
        const [result] = await conn.query<any>(
          `INSERT INTO leave_requests (employee_id, leave_type_id, request_kind, start_date, end_date, days, weekly_off_days, holiday_days, reason, document_file_id, status, manager_id, request_location_id, hr_approver_id, is_half_day, half_day_slot, manager_status, hr_status)
           VALUES (?, ?, 'weekly_off', ?, ?, ?, ?, 0, ?, NULL, 'pending_both', ?, ?, ?, 0, NULL, 'pending', 'pending')`,
          [
            employeeId,
            typeRow.id,
            sDate,
            eDate,
            days,
            days,
            reason || (days > 1 ? `Consecutive Weekly Off (${days} days)` : 'Weekly Off'),
            routing.manager!.id,
            routing.locationId,
            hr.id,
          ],
        );
        await recordHistory(conn, result.insertId, 'submitted', null, 'pending_both', employeeId);
        return { id: Number(result.insertId), balance };
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw ApiError.conflict(`A weekly-off request for ${sDate} to ${eDate} already exists.`);
        throw error;
      }
    });

    await recordAudit({
      actorId: employeeId,
      action: 'leave.applied_weekly_off',
      entityType: 'leave_request',
      entityId: created.id,
      after: { startDate: sDate, endDate: eDate, days, reason, hrApproverId: hr.id },
      ip: context?.ip,
      userAgent: context?.userAgent,
    });
    await WeeklyOffService.persistAllocation(employeeId, year, month);
    await LeaveService.notifySubmitted(employeeId, routing.manager!.id, hr.id, created.id, days > 1 ? `Weekly off (${days} days) ${sDate} → ${eDate}` : `Weekly off on ${sDate}`);
    return {
      id: created.id,
      date: sDate,
      startDate: sDate,
      endDate: eDate,
      days,
      allocated: created.balance.allocated,
      taken: created.balance.taken,
      remainingAfterApproval: Math.max(0, created.balance.remaining - days),
    };
  }

  /** Leave types eligible to absorb a half day, in policy order, with balances net of pending requests. */
  private static async halfDayBalances(employeeId: number, year: number) {
    const order = (await getSetting('leave_policy.half_day_order', DEFAULT_HALF_DAY_ORDER))
      .split(',')
      .map((code) => code.trim().toUpperCase())
      .filter(Boolean);
    const balances = await LeaveService.balances(employeeId, year);
    const pendingRows = await query<{ leave_type_id: number; days: number }>(
      `SELECT leave_type_id, SUM(days) AS days FROM leave_requests
       WHERE employee_id = ? AND status IN ('pending_both','pending_manager','pending_hr') AND request_kind <> 'weekly_off' AND YEAR(start_date) = ?
       GROUP BY leave_type_id`,
      [employeeId, year],
    );
    const pending = new Map(pendingRows.map((row) => [Number(row.leave_type_id), Number(row.days)]));
    return order
      .map((code) => balances.find((b) => b.code === code))
      .filter((b): b is NonNullable<typeof b> => Boolean(b))
      .map((b) => ({ ...b, pending: pending.get(b.leaveTypeId) ?? 0, usable: Math.max(0, b.available - (pending.get(b.leaveTypeId) ?? 0)) }));
  }

  /**
   * Validates a half-day date / session against joining date, weekly off, holidays,
   * attendance and existing requests; returns the leave type that will be charged 0.5 day.
   */
  static async halfDayPreview(employeeId: number, date: string, slot: HalfDaySlot) {
    if (!isValidIsoDate(date)) throw ApiError.badRequest('Select a valid half-day date.');
    if (!['first_half', 'second_half'].includes(slot)) throw ApiError.badRequest('Select First Half or Second Half.');
    if (date < today()) throw ApiError.badRequest('Half-day leave cannot be requested for past dates.');
    const employee = await queryOne<{ joining_date: string | null; weekly_off_day: number | null }>(
      'SELECT joining_date, weekly_off_day FROM employees WHERE id = ?',
      [employeeId],
    );
    if (!employee) throw ApiError.notFound('Employee not found');
    const joining = employee.joining_date ? String(employee.joining_date).slice(0, 10) : null;
    if (joining && date < joining) throw ApiError.badRequest(`Half-day leave cannot be taken before your joining date (${joining}).`);
    const weekday = await WeeklyOffService.employeeWeekday(employeeId);
    if (isWeeklyOff(date, weekday)) throw ApiError.badRequest(`${date} is your weekly off (${WEEKDAY_NAMES[weekday]}), so no half-day leave is needed.`);
    const holidays = await WeeklyOffService.employeeHolidays(employeeId, date, date);
    if (holidays.has(date)) throw ApiError.badRequest(`${date} is a public holiday (${holidays.get(date)}), so no half-day leave is needed.`);

    await LeaveService.assertNoHalfDayConflict(employeeId, date, slot);

    const candidates = await LeaveService.halfDayBalances(employeeId, Number(date.slice(0, 4)));
    const chosen = candidates.find((b) => b.usable >= 0.5) ?? null;
    let lossOfPay = false;
    let deductFrom: { leaveTypeId: number; code: string; name: string; available: number; usable: number } | null = chosen
      ? { leaveTypeId: chosen.leaveTypeId, code: chosen.code, name: chosen.name, available: chosen.available, usable: chosen.usable }
      : null;
    if (!deductFrom) {
      const lwp = await queryOne<{ id: number; code: string; name: string }>("SELECT id, code, name FROM leave_types WHERE code = 'LWP' AND is_active = 1 LIMIT 1");
      if (!lwp) throw ApiError.conflict('You have no leave balance left for a half day.');
      lossOfPay = true;
      deductFrom = { leaveTypeId: Number(lwp.id), code: lwp.code, name: lwp.name, available: 0, usable: 0 };
    }
    return {
      date,
      slot,
      slotLabel: SLOT_LABEL[slot],
      days: 0.5,
      deductFrom,
      lossOfPay,
      remainingAfterApproval: lossOfPay ? 0 : Math.max(0, deductFrom.usable - 0.5),
      balances: candidates.map((b) => ({ leaveTypeId: b.leaveTypeId, code: b.code, name: b.name, available: b.available, pending: b.pending, usable: b.usable })),
    };
  }

  /** Blocks a duplicate half day (same session), an overlapping full day, weekly off or recorded leave. */
  private static async assertNoHalfDayConflict(employeeId: number, date: string, slot: HalfDaySlot, conn?: PoolConnection) {
    const run = conn ? runnerFor(conn) : <T>(sql: string, params: unknown[]) => query<T>(sql, params);
    const overlaps = await run<{ id: number; request_kind: string; is_half_day: number; half_day_slot: string | null }>(
      `SELECT id, request_kind, is_half_day, half_day_slot FROM leave_requests
       WHERE employee_id = ? AND status IN ('pending_both','pending_manager','pending_hr','approved') AND start_date <= ? AND end_date >= ?`,
      [employeeId, date, date],
    );
    for (const row of overlaps) {
      if (row.request_kind === 'weekly_off') throw ApiError.conflict(`${date} is booked as a weekly off.`);
      if (!Number(row.is_half_day)) throw ApiError.conflict(`You already have a full-day leave request covering ${date}.`);
      if (row.half_day_slot === slot) throw ApiError.conflict(`You already have a ${SLOT_LABEL[slot]} half-day request on ${date}.`);
    }
    const [attendance] = await run<{ status: string; notes: string | null }>('SELECT status, notes FROM attendance WHERE employee_id = ? AND work_date = ?', [employeeId, date]);
    if (attendance?.status === 'on_leave') throw ApiError.conflict(`Attendance already shows you on leave on ${date}.`);
  }

  /** Half-day leave: one date, First or Second Half, always 0.5 day, never touches the weekly-off balance. */
  static async applyHalfDay(
    employeeId: number,
    input: { date: string; slot: HalfDaySlot; reason?: string | null; hrApproverId?: number; documentFileId?: number | null },
    context: { ip?: string; userAgent?: string } = {},
  ) {
    const { routing, hr } = await LeaveService.resolveRoute(employeeId, input.hrApproverId);
    let preview = await LeaveService.halfDayPreview(employeeId, input.date, input.slot);
    if (input.documentFileId) {
      const file = await queryOne<{ id: number }>("SELECT id FROM files WHERE id = ? AND owner_id = ? AND scan_status IN ('clean','validated')", [input.documentFileId, employeeId]);
      if (!file) throw ApiError.forbidden('Select a supporting document uploaded by you.');
    }
    const reason = (input.reason ?? '').trim();

    const id = await transaction(async (conn) => {
      await conn.query('SELECT id FROM employees WHERE id = ? FOR UPDATE', [employeeId]);
      // Re-read pending reservations after acquiring the employee lock. A preview
      // made before waiting for another application may no longer have balance.
      preview = await LeaveService.halfDayPreview(employeeId, input.date, input.slot);
      await LeaveService.assertNoHalfDayConflict(employeeId, input.date, input.slot, conn);
      const [result] = await conn.query<any>(
        `INSERT INTO leave_requests (employee_id, leave_type_id, request_kind, start_date, end_date, days, weekly_off_days, holiday_days, reason, document_file_id, status, manager_id, request_location_id, hr_approver_id, is_half_day, half_day_slot, manager_status, hr_status)
         VALUES (?, ?, 'half_day', ?, ?, 0.5, 0, 0, ?, ?, 'pending_both', ?, ?, ?, 1, ?, 'pending', 'pending')`,
        [employeeId, preview.deductFrom.leaveTypeId, input.date, input.date, reason, input.documentFileId ?? null, routing.manager!.id, routing.locationId, hr.id, input.slot],
      );
      await recordHistory(conn, result.insertId, 'submitted', null, 'pending_both', employeeId);
      return Number(result.insertId);
    });

    await recordAudit({
      actorId: employeeId,
      action: 'leave.applied_half_day',
      entityType: 'leave_request',
      entityId: id,
      after: { date: input.date, slot: input.slot, days: 0.5, leaveType: preview.deductFrom.code, lossOfPay: preview.lossOfPay, reason },
      ip: context?.ip,
      userAgent: context?.userAgent,
    });
    await LeaveService.notifySubmitted(employeeId, routing.manager!.id, hr.id, id, `Half-day leave (${SLOT_LABEL[input.slot]}) on ${input.date}`);
    return { id, date: input.date, slot: input.slot, days: 0.5, leaveType: preview.deductFrom.code, lossOfPay: preview.lossOfPay };
  }

  static async list(
    user: AuthUser,
    filters: { status?: string; scope?: 'mine' | 'team' | 'all'; employeeId?: number; page?: number; pageSize?: number; waiting?: boolean },
  ) {
    const answersFor = filters.scope === 'team' || filters.scope === 'all' || filters.employeeId ? await leaveTeamIds(user) : new Set<number>();
    const clauses: string[] = ['1 = 1'];
    const params: unknown[] = [];
    const wantsAll = filters.scope === 'all' && user.permissions.includes('leave.view.all');
    const wantsTeam = filters.scope === 'team' && (user.permissions.includes('leave.view.team') || user.permissions.includes('leave.view.all'));

    if (filters.employeeId) {
      await assertEmployeeAccess(user, filters.employeeId, 'leave');
      clauses.push('l.employee_id = ?');
      params.push(filters.employeeId);
    } else if (wantsAll) {
      const location = await locationEmployeeClause(user, 'l.employee_id');
      clauses.push(location.clause);
      params.push(...location.params);
    } else if (wantsTeam) {
      const team = user.permissions.includes('leave.view.team') ? (await headUnitEmployeeIds(user))?.filter((id) => id !== user.id) ?? [] : [];
      const ids = [...new Set([...(await subtreeIds(user.id)), ...team, ...answersFor])];
      if (ids.length === 0) return { items: [], total: 0 };
      clauses.push(`(l.employee_id IN (${ids.map(() => '?').join(',')}) OR l.manager_id = ? OR l.hr_approver_id = ?)`);
      params.push(...ids, user.id, user.id);
    } else {
      clauses.push('l.employee_id = ?');
      params.push(user.id);
    }
    if (wantsAll || wantsTeam) {
      const location = await locationEmployeeClause(user, 'l.employee_id');
      // Whoever answers for somebody also sees their request.
      clauses.push(`(${location.clause} OR l.employee_id IN (?))`); params.push(...location.params, [0, ...answersFor]);
    }
    if (filters.waiting) clauses.push("l.status NOT IN ('approved','rejected','cancelled')");
    if (filters.status) {
      clauses.push('l.status = ?');
      params.push(filters.status);
    }
    const page = Math.max(1, filters.page ?? 1);
    const pageSize = Math.min(filters.waiting ? 500 : 100, Math.max(5, filters.pageSize ?? 30));
    const where = clauses.join(' AND ');

    const rows = await query<{
      id: number;
      employee_id: number;
      full_name: string;
      employee_code: string;
      department_name: string | null;
      type_name: string;
      start_date: string;
      end_date: string;
      days: number;
      weekly_off_days: number | null;
      holiday_days: number | null;
      reason: string;
      status: string;
      decision_note: string | null;
      manager_action_at: string | null;
      hr_action_at: string | null;
      created_at: string;
      location_name: string | null;
      manager_name: string | null;
      manager_id: number | null;
      hr_name: string | null;
      hr_approver_id: number | null;
      request_location_id: number | null;
      manager_status?: string;
      hr_status?: string;
      manager_note?: string | null;
      hr_note?: string | null;
      designation_title?: string | null;
      location_code?: string | null;
      document_file_id: number | null;
      created_by_me: number;
      filed_by: number | null;
      is_my_report: number;
      is_half_day?: number;
      half_day_slot?: string | null;
      request_kind?: string | null;
      type_code: string;
    }>(
      `SELECT l.*, e.full_name, e.employee_code, d.name AS department_name, dg.title AS designation_title, lt.name AS type_name, lt.code AS type_code,
              (SELECT h.actor_id FROM leave_request_history h WHERE h.leave_request_id = l.id AND h.action = 'submitted' ORDER BY h.id LIMIT 1) AS filed_by,
              (l.employee_id = ?) AS created_by_me,
              (l.manager_id = ?) AS is_my_report, loc.name location_name, loc.code location_code, mgr.full_name manager_name, hr.full_name hr_name
       FROM leave_requests l
       JOIN employees e ON e.id = l.employee_id
       JOIN leave_types lt ON lt.id = l.leave_type_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN locations loc ON loc.id = COALESCE(l.request_location_id, e.location_id)
       LEFT JOIN employees mgr ON mgr.id = COALESCE(l.manager_action_by, l.manager_id)
       LEFT JOIN employees hr ON hr.id = COALESCE(l.hr_action_by, l.hr_approver_id)
       WHERE ${where}
       ORDER BY FIELD(l.status, 'pending_both','pending_manager','pending_hr','pending','approved','rejected','cancelled'), l.start_date DESC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      [user.id, user.id, ...params],
    );
    const ids = rows.map((r) => Number(r.id));
    const historyRows = ids.length
      ? await query<{ leave_request_id: number; action: string; from_status: string | null; to_status: string; note: string | null; created_at: string; actor_name: string | null }>(
          `SELECT h.leave_request_id, h.action, h.from_status, h.to_status, h.note, h.created_at, a.full_name AS actor_name
           FROM leave_request_history h LEFT JOIN employees a ON a.id = h.actor_id
           WHERE h.leave_request_id IN (${ids.map(() => '?').join(',')}) ORDER BY h.created_at, h.id`,
          ids,
        )
      : [];
    const historyBy = new Map<number, { action: string; fromStatus: string | null; toStatus: string; note: string | null; at: string | null; actorName: string | null }[]>();
    for (const h of historyRows) {
      const list = historyBy.get(Number(h.leave_request_id)) ?? [];
      list.push({ action: h.action, fromStatus: h.from_status, toStatus: h.to_status, note: h.note, at: toIso(h.created_at), actorName: h.actor_name });
      historyBy.set(Number(h.leave_request_id), list);
    }
    // While HR has not answered, every HR person of the store is named.
    const waitingStores = [...new Set(rows.filter((r) => (r.hr_status ?? 'pending') === 'pending' && r.request_location_id).map((r) => Number(r.request_location_id)))];
    const hrNames = new Map(await Promise.all(waitingStores.map(async (id) => [id, await hrOfStore(id)] as const)));
    const below = new Set(user.permissions.includes('leave.approve.manager') ? await subtreeIds(user.id) : []);
    const isSuperOrOrgWide = user.roleSlug === 'super_admin' || (user.roleLevel ?? 0) >= 90 || user.permissions.includes('locations.manage');

    return {
      items: rows.map((r) => {
        const isManagerPending = (r.manager_status ?? 'pending') === 'pending';
        const isHrPending = (r.hr_status ?? 'pending') === 'pending';
        const isPending = !['approved', 'rejected', 'cancelled'].includes(r.status);
        const isManager = (Number(r.is_my_report) === 1 || isSuperOrOrgWide || answersFor.has(Number(r.employee_id)) || (user.permissions.includes('leave.approve.manager') && below.has(Number(r.manager_id))));
        const isHr = (user.permissions.includes('leave.approve.hr') || isSuperOrOrgWide);

        return {
          id: Number(r.id),
          employeeId: Number(r.employee_id),
          employeeName: r.full_name,
          employeeCode: r.employee_code,
          departmentName: r.department_name,
          designationTitle: r.designation_title ?? null,
          locationCode: r.location_code ?? null,
          requestKind: (r.request_kind === 'weekly_off' || r.request_kind === 'half_day' ? r.request_kind : r.is_half_day ? 'half_day' : 'leave') as RequestKind,
          leaveTypeCode: r.type_code,
          history: historyBy.get(Number(r.id)) ?? [],
          leaveType: r.type_name,
          documentFileId: r.document_file_id ? Number(r.document_file_id) : null,
          locationName: r.location_name,
          managerName: r.manager_name,
          hrName: ((r.hr_status ?? 'pending') === 'pending' && hrNames.get(Number(r.request_location_id))?.filter((h) => h.id !== Number(r.employee_id)).map((h) => h.name).join(', ')) || r.hr_name,
          startDate: r.start_date,
          endDate: r.end_date,
          days: Number(r.days),
          isHalfDay: Boolean(r.is_half_day),
          halfDaySlot: (r.half_day_slot as 'first_half' | 'second_half' | null) ?? null,
          weeklyOffDays: r.weekly_off_days === null || r.weekly_off_days === undefined ? null : Number(r.weekly_off_days),
          holidayDays: r.holiday_days === null || r.holiday_days === undefined ? null : Number(r.holiday_days),
          reason: r.reason,
          status: r.status,
          managerStatus: r.manager_status ?? 'pending',
          hrStatus: r.hr_status ?? 'pending',
          managerNote: r.manager_note ?? null,
          hrNote: r.hr_note ?? null,
          decisionNote: r.decision_note,
          managerActionAt: toIso(r.manager_action_at),
          hrActionAt: toIso(r.hr_action_at),
          createdAt: toIso(r.created_at),
          canApproveManager: isPending && isManagerPending && isManager && Number(r.employee_id) !== user.id,
          canApproveHr: isPending && isHrPending && isHr && Number(r.employee_id) !== user.id,
          canCancel: (Number(r.created_by_me) === 1 || Number(r.filed_by) === user.id) && isPending,
          filedByName: r.filed_by && Number(r.filed_by) !== Number(r.employee_id) ? (historyBy.get(Number(r.id)) ?? []).find((h) => h.action === 'submitted')?.actorName ?? null : null,
        };
      }),
      total: rows.length,
    };
  }

  /** The paper of a request is opened by whoever can answer it. */
  static async mayReadPaper(user: AuthUser, fileId: number): Promise<boolean> {
    const l = await queryOne<{ employee_id: number; location_id: number | null }>(
      'SELECT l.employee_id, COALESCE(l.request_location_id, e.location_id) AS location_id FROM leave_requests l JOIN employees e ON e.id = l.employee_id WHERE l.document_file_id = ? LIMIT 1', [fileId]);
    if (!l) return false;
    if (user.permissions.includes('leave.approve.hr')) {
      const stores = await rawAllowedLocationIds(user);
      if (stores === null || stores.includes(Number(l.location_id)) || Number(user.locationId) === Number(l.location_id)) return true;
    }
    return (await leaveTeamIds(user, true)).has(Number(l.employee_id));
  }

  static async decide(
    leaveId: number,
    actor: AuthUser,
    input: { approve: boolean; note?: string; stage: 'manager' | 'hr' },
    context: { ip?: string; userAgent?: string } = {},
  ) {
    const leave = await queryOne<{
      id: number;
      employee_id: number;
      leave_type_id: number;
      start_date: string;
      end_date: string;
      days: number;
      status: string;
      manager_status: string;
      hr_status: string;
      manager_id: number | null;
      hr_approver_id: number | null;
      request_location_id: number | null;
      is_half_day?: number;
      half_day_slot?: string | null;
      request_kind?: string | null;
      full_name: string;
    }>(
      `SELECT l.*, e.full_name FROM leave_requests l JOIN employees e ON e.id = l.employee_id WHERE l.id = ?`,
      [leaveId],
    );
    if (!leave) throw ApiError.notFound('Leave request not found');
    if (Number(leave.employee_id) === actor.id) throw ApiError.forbidden('You cannot approve your own leave.');
    if (decidesNoLeave(actor.roleSlug)) throw ApiError.forbidden('Leave is handled by the heads, the managers and HR.');

    const routing = await LeaveService.applicationContext(Number(leave.employee_id));
    const isSuperOrOrgWide = actor.roleSlug === 'super_admin' || (actor.roleLevel ?? 0) >= 90 || actor.permissions.includes('locations.manage');
    const assignedLocations = await query<{ location_id: number }>(
      'SELECT location_id FROM employee_locations WHERE employee_id = ? UNION SELECT location_id FROM location_hr_assignments WHERE employee_id = ?',
      [actor.id, actor.id],
    );
    const requestLocation = Number(leave.request_location_id ?? routing.locationId);
    // The same stores the list shows this person, so a request they see can also be answered.
    const stores = await rawAllowedLocationIds(actor);
    const inOwnStore = Number(actor.locationId) === requestLocation || stores === null || stores.includes(requestLocation) || assignedLocations.some((l) => Number(l.location_id) === requestLocation);
    if (!isSuperOrOrgWide && requestLocation > 0 && !inOwnStore) {
      throw ApiError.forbidden('You can only approve leave for your assigned locations.');
    }

    if (['rejected', 'cancelled'].includes(leave.status)) {
      throw ApiError.conflict(`This request has already been ${leave.status}.`);
    }

    const note = input.note?.trim() || null;

    if (input.stage === 'hr') {
      if (!actor.permissions.includes('leave.approve.hr') && !isSuperOrOrgWide) {
        throw ApiError.forbidden('You cannot approve at HR stage.');
      }
      if (leave.hr_status !== 'pending') {
        throw ApiError.conflict('This request has already been processed by HR.');
      }
      if (leave.hr_approver_id && Number(leave.hr_approver_id) !== actor.id && !isSuperOrOrgWide) {
        if (!inOwnStore) throw ApiError.forbidden('This request is assigned to another HR approver.');
      }

      if (input.approve) {
        const willBeFullyApproved = leave.manager_status === 'approved';
        const newStatus = willBeFullyApproved ? 'approved' : 'pending_manager';

        await transaction(async (conn) => {
          await conn.query('SELECT id FROM employees WHERE id = ? FOR UPDATE', [leave.employee_id]);
          const [updated] = await conn.query<any>(
            `UPDATE leave_requests
             SET hr_status = 'approved', hr_action_at = NOW(3), hr_approver_id = COALESCE(hr_approver_id, ?), hr_note = ?, hr_action_by = ?,
                 status = ?, decision_note = COALESCE(?, decision_note)
             WHERE id = ? AND hr_status = 'pending'`,
            [actor.id, note, actor.id, newStatus, note, leaveId],
          );
          if (!updated.affectedRows) throw ApiError.conflict('This request was already processed by HR.');

          await recordHistory(conn, leaveId, 'hr_approved', leave.status, newStatus, actor.id, note);

          if (willBeFullyApproved) {
            const sDate = String(leave.start_date).slice(0, 10);
            const eDate = String(leave.end_date || leave.start_date).slice(0, 10);
            if (leave.request_kind !== 'weekly_off') {
              const yr = Number(sDate.slice(0, 4));
              await conn.query(
                `INSERT INTO leave_balances (employee_id, leave_type_id, balance_year, allocated, used)
                 VALUES (?, ?, ?, (SELECT annual_quota FROM leave_types WHERE id = ?), ?)
                 ON DUPLICATE KEY UPDATE used = used + VALUES(used)`,
                [leave.employee_id, leave.leave_type_id, yr, leave.leave_type_id, leave.days],
              );
            }

            const attStatus = leave.request_kind === 'weekly_off' ? 'weekly_off' : Boolean(leave.is_half_day) ? 'half_day' : 'on_leave';
            const attNotes = leave.request_kind === 'weekly_off' ? 'Approved weekly off' : Boolean(leave.is_half_day) ? 'Approved half-day leave' : 'Approved leave';
            const rangeDates = dateRange(sDate, eDate);
            for (const d of rangeDates) {
              await conn.query(
                `INSERT INTO attendance (employee_id, work_date, status, notes) VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE status = IF(check_in_at IS NULL, VALUES(status), status), notes = IF(check_in_at IS NULL, VALUES(notes), notes)`,
                [leave.employee_id, d, attStatus, attNotes],
              );
            }
          }
        });

        if (willBeFullyApproved && leave.request_kind === 'weekly_off') {
          const sDate = String(leave.start_date).slice(0, 10);
          const eDate = String(leave.end_date || leave.start_date).slice(0, 10);
          const monthsToPersist = new Set<string>();
          for (const d of dateRange(sDate, eDate)) monthsToPersist.add(d.slice(0, 7));
          for (const ym of monthsToPersist) {
            const [y, m] = ym.split('-').map(Number);
            await WeeklyOffService.persistAllocation(Number(leave.employee_id), y, m);
          }
        }

        if (willBeFullyApproved) {
          await NotificationService.notify({
            employeeIds: [Number(leave.employee_id)],
            type: 'leave',
            title: 'Leave Request Approved',
            body: `Your leave request for ${leave.start_date} has been fully approved by Location HR and your Reporting Manager.`,
            link: '/leave?tab=mine',
            priority: 'high',
            actorId: actor.id,
          });
          await LeaveService.tellFiler(leaveId, actor.id, `Leave of ${leave.full_name} approved`, `From ${leave.start_date} to ${leave.end_date}.`);
        } else if (leave.manager_id) {
          await NotificationService.notify({
            employeeIds: [Number(leave.manager_id)],
            type: 'leave',
            title: 'Leave verified by Location HR',
            body: `${leave.full_name}'s leave starting ${leave.start_date} was verified by Location HR. Awaiting your reporting manager approval.`,
            link: '/leave?tab=team',
            priority: 'high',
            actorId: actor.id,
          });
        }
      } else {
        if (!note) throw ApiError.badRequest('Provide a rejection reason.');
        const updated = await execute(
          `UPDATE leave_requests
           SET hr_status = 'rejected', hr_action_at = NOW(3), hr_approver_id = COALESCE(hr_approver_id, ?), hr_note = ?, hr_action_by = ?,
               status = 'rejected', decision_note = ?
           WHERE id = ? AND hr_status = 'pending'`,
          [actor.id, note, actor.id, note, leaveId],
        );
        if (!updated.affectedRows) throw ApiError.conflict('This request was already processed by HR.');
        await recordHistory(null, leaveId, 'hr_rejected', leave.status, 'rejected', actor.id, note);

        await NotificationService.notify({
          employeeIds: [Number(leave.employee_id)],
          type: 'leave',
          title: 'Leave Request Rejected',
          body: `Your leave request for ${leave.start_date} was rejected by Location HR: ${note}`,
          link: '/leave?tab=mine',
          priority: 'high',
          actorId: actor.id,
        });
        await LeaveService.tellFiler(leaveId, actor.id, `Leave of ${leave.full_name} not approved`, `From ${leave.start_date}: ${note}`);
      }
    } else {
      // stage === 'manager'
      // Somebody above the reporting manager may decide too, so a request never waits for one person.
      // The other heads of the unit and the store's managers as well (leaveTeam).
      const isManager = Number(leave.manager_id) === actor.id || isSuperOrOrgWide || leave.manager_id === null
        || (await leaveTeamIds(actor, true)).has(Number(leave.employee_id))
        || (actor.permissions.includes('leave.approve.manager') && Number(leave.employee_id) !== actor.id && await isInSubtree(actor.id, Number(leave.manager_id)));
      if (!isManager || (!actor.permissions.includes('leave.approve.manager') && !isSuperOrOrgWide)) {
        throw ApiError.forbidden('You are not the reporting manager for this employee.');
      }
      if (leave.manager_status !== 'pending') {
        throw ApiError.conflict('This request has already been processed by the reporting manager.');
      }

      if (input.approve) {
        const willBeFullyApproved = leave.hr_status === 'approved';
        const newStatus = willBeFullyApproved ? 'approved' : 'pending_hr';

        await transaction(async (conn) => {
          await conn.query('SELECT id FROM employees WHERE id = ? FOR UPDATE', [leave.employee_id]);
          const [updated] = await conn.query<any>(
            `UPDATE leave_requests
             SET manager_status = 'approved', manager_action_at = NOW(3), manager_id = COALESCE(manager_id, ?), manager_note = ?, manager_action_by = ?,
                 status = ?, decision_note = COALESCE(?, decision_note)
             WHERE id = ? AND manager_status = 'pending'`,
            [actor.id, note, actor.id, newStatus, note, leaveId],
          );
          if (!updated.affectedRows) throw ApiError.conflict('This request was already processed by the manager.');

          await recordHistory(conn, leaveId, 'manager_approved', leave.status, newStatus, actor.id, note);

          if (willBeFullyApproved) {
            const sDate = String(leave.start_date).slice(0, 10);
            const eDate = String(leave.end_date || leave.start_date).slice(0, 10);
            if (leave.request_kind !== 'weekly_off') {
              const yr = Number(sDate.slice(0, 4));
              await conn.query(
                `INSERT INTO leave_balances (employee_id, leave_type_id, balance_year, allocated, used)
                 VALUES (?, ?, ?, (SELECT annual_quota FROM leave_types WHERE id = ?), ?)
                 ON DUPLICATE KEY UPDATE used = used + VALUES(used)`,
                [leave.employee_id, leave.leave_type_id, yr, leave.leave_type_id, leave.days],
              );
            }

            const attStatus = leave.request_kind === 'weekly_off' ? 'weekly_off' : Boolean(leave.is_half_day) ? 'half_day' : 'on_leave';
            const attNotes = leave.request_kind === 'weekly_off' ? 'Approved weekly off' : Boolean(leave.is_half_day) ? 'Approved half-day leave' : 'Approved leave';
            const rangeDates = dateRange(sDate, eDate);
            for (const d of rangeDates) {
              await conn.query(
                `INSERT INTO attendance (employee_id, work_date, status, notes) VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE status = IF(check_in_at IS NULL, VALUES(status), status), notes = IF(check_in_at IS NULL, VALUES(notes), notes)`,
                [leave.employee_id, d, attStatus, attNotes],
              );
            }
          }
        });

        if (willBeFullyApproved && leave.request_kind === 'weekly_off') {
          const sDate = String(leave.start_date).slice(0, 10);
          const eDate = String(leave.end_date || leave.start_date).slice(0, 10);
          const monthsToPersist = new Set<string>();
          for (const d of dateRange(sDate, eDate)) monthsToPersist.add(d.slice(0, 7));
          for (const ym of monthsToPersist) {
            const [y, m] = ym.split('-').map(Number);
            await WeeklyOffService.persistAllocation(Number(leave.employee_id), y, m);
          }
        }

        if (willBeFullyApproved) {
          await NotificationService.notify({
            employeeIds: [Number(leave.employee_id)],
            type: 'leave',
            title: 'Leave Request Approved',
            body: `Your leave request for ${leave.start_date} has been fully approved by your Reporting Manager and Location HR.`,
            link: '/leave?tab=mine',
            priority: 'high',
            actorId: actor.id,
          });
          await LeaveService.tellFiler(leaveId, actor.id, `Leave of ${leave.full_name} approved`, `From ${leave.start_date} to ${leave.end_date}.`);
        } else {
          await NotificationService.notify({
            employeeIds: (await LeaveService.hrIdsFor(Number(leave.employee_id), leave.hr_approver_id, leave.request_location_id)).filter((id) => id !== actor.id),
            type: 'leave',
            title: 'Leave approved by Reporting Manager',
            body: `${leave.full_name}'s leave starting ${leave.start_date} was approved by Reporting Manager. Awaiting your location HR verification.`,
            link: '/leave?tab=all',
            priority: 'high',
            actorId: actor.id,
          });
        }
      } else {
        if (!note) throw ApiError.badRequest('Provide a rejection reason.');
        const updated = await execute(
          `UPDATE leave_requests
           SET manager_status = 'rejected', manager_action_at = NOW(3), manager_id = COALESCE(manager_id, ?), manager_note = ?, manager_action_by = ?,
               status = 'rejected', decision_note = ?
           WHERE id = ? AND manager_status = 'pending'`,
          [actor.id, note, actor.id, note, leaveId],
        );
        if (!updated.affectedRows) throw ApiError.conflict('This request was already processed by the manager.');
        await recordHistory(null, leaveId, 'manager_rejected', leave.status, 'rejected', actor.id, note);

        await NotificationService.notify({
          employeeIds: [Number(leave.employee_id)],
          type: 'leave',
          title: 'Leave Request Rejected',
          body: `Your leave request for ${leave.start_date} was rejected by Reporting Manager: ${note}`,
          link: '/leave?tab=mine',
          priority: 'high',
          actorId: actor.id,
        });
      }
    }

    if (leave.request_kind === 'weekly_off' && !input.approve) {
      const date = String(leave.start_date).slice(0, 10);
      await WeeklyOffService.persistAllocation(Number(leave.employee_id), Number(date.slice(0, 4)), Number(date.slice(5, 7)));
    }

    await recordAudit({
      actorId: actor.id,
      action: `leave.${input.stage}_${input.approve ? 'approved' : 'rejected'}`,
      entityType: 'leave_request',
      entityId: leaveId,
      after: { approve: input.approve, stage: input.stage, note },
      ip: context?.ip,
      userAgent: context?.userAgent,
    });

    emitToEmployee(Number(leave.employee_id), 'leave:updated', { reason: 'decided', id: leaveId });
    if (leave.manager_id) emitToEmployee(Number(leave.manager_id), 'leave:updated', { reason: 'decided', id: leaveId });
    if (leave.hr_approver_id) emitToEmployee(Number(leave.hr_approver_id), 'leave:updated', { reason: 'decided', id: leaveId });
    getIO()?.emit('leave:updated', { reason: 'decided', id: leaveId, stage: input.stage, approve: input.approve });
  }

  static async bulkDecide(
    requestIds: number[],
    actor: AuthUser,
    input: { approve: boolean; note?: string; stage: 'manager' | 'hr' | 'auto' },
    context: { ip?: string; userAgent?: string } = {},
  ) {
    const results: { id: number; success: boolean; reason?: string }[] = [];
    let successCount = 0;
    let failureCount = 0;

    for (const id of requestIds) {
      try {
        let effectiveStage = input.stage;
        if (effectiveStage === 'auto') {
          const row = await queryOne<{ manager_id: number | null; hr_approver_id: number | null; manager_status: string; hr_status: string }>(
            'SELECT manager_id, hr_approver_id, manager_status, hr_status FROM leave_requests WHERE id = ?',
            [id],
          );
          if (!row) throw ApiError.notFound('Request not found');
          if (actor.permissions.includes('leave.approve.hr') && row.hr_status === 'pending') {
            effectiveStage = 'hr';
          } else if ((Number(row.manager_id) === actor.id || actor.permissions.includes('leave.approve.manager')) && row.manager_status === 'pending') {
            effectiveStage = 'manager';
          } else if (actor.permissions.includes('leave.approve.hr')) {
            effectiveStage = 'hr';
          } else {
            effectiveStage = 'manager';
          }
        }

        await LeaveService.decide(id, actor, { approve: input.approve, note: input.note, stage: effectiveStage as 'manager' | 'hr' }, context);
        results.push({ id, success: true });
        successCount += 1;
      } catch (err: any) {
        results.push({ id, success: false, reason: err?.message || 'Processing failed' });
        failureCount += 1;
      }
    }

    return {
      total: requestIds.length,
      successCount,
      failureCount,
      failCount: failureCount,
      errors: results.filter((r) => !r.success).map((r) => r.reason || 'Failed'),
      results,
    };
  }

  /** `actorId` is the employee, or the head who applied for them. */
  static async cancel(leaveId: number, actorId: number): Promise<void> {
    const leave = await queryOne<{ employee_id: number; status: string; start_date: string; request_kind: string | null; manager_id: number | null }>(
      'SELECT employee_id, status, start_date, request_kind, manager_id FROM leave_requests WHERE id = ?',
      [leaveId],
    );
    if (!leave) throw ApiError.notFound('Leave request not found');
    const employeeId = Number(leave.employee_id);
    const filed = employeeId === actorId || await queryOne("SELECT id FROM leave_request_history WHERE leave_request_id = ? AND action = 'submitted' AND actor_id = ? LIMIT 1", [leaveId, actorId]);
    if (!filed) throw ApiError.forbidden('You can only cancel your own leave requests.');
    if (!['pending_both', 'pending_manager', 'pending_hr'].includes(leave.status)) throw ApiError.badRequest('Only pending requests can be cancelled.');
    const updated = await execute("UPDATE leave_requests SET status = 'cancelled' WHERE id = ? AND status IN ('pending_both','pending_manager','pending_hr')", [leaveId]);
    if (!updated.affectedRows) throw ApiError.conflict('This request was already processed.');
    await recordHistory(null, leaveId, 'cancelled', leave.status, 'cancelled', actorId);
    await recordAudit({ actorId, action: 'leave.cancelled', entityType: 'leave_request', entityId: leaveId, before: { status: leave.status } });
    if (leave.request_kind === 'weekly_off') {
      const date = String(leave.start_date).slice(0, 10);
      await WeeklyOffService.persistAllocation(employeeId, Number(date.slice(0, 4)), Number(date.slice(5, 7)));
    }
    emitToEmployee(employeeId, 'leave:updated', { reason: 'cancelled', id: leaveId });
    if (leave.manager_id) emitToEmployee(Number(leave.manager_id), 'leave:updated', { reason: 'cancelled', id: leaveId });
  }

  /** Holidays for the viewer's location plus organisation-wide ones (location_id NULL). */
  static async holidays(from: string, to: string, employeeId?: number) {
    if (!employeeId) {
      return query<{ id: number; name: string; holiday_date: string; holiday_type: string }>(
        'SELECT id, name, holiday_date, holiday_type FROM holidays WHERE holiday_date BETWEEN ? AND ? ORDER BY holiday_date',
        [from, to],
      );
    }
    return query<{ id: number; name: string; holiday_date: string; holiday_type: string }>(
      `SELECT id, name, holiday_date, holiday_type FROM holidays
       WHERE holiday_date BETWEEN ? AND ?
         AND (location_id IS NULL OR location_id = (SELECT location_id FROM employees WHERE id = ?))
       ORDER BY holiday_date`,
      [from, to, employeeId],
    );
  }

  static async balancesForAdmin(employeeId: number, year: number) {
    return LeaveService.balances(employeeId, year);
  }

  static async setBalance(employeeId: number, leaveTypeId: number, year: number, allocated: number, actor: AuthUser) {
    if (!actor.permissions.includes('leave.manage')) throw ApiError.forbidden('You cannot modify leave balances.');
    await execute(
      `INSERT INTO leave_balances (employee_id, leave_type_id, balance_year, allocated) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE allocated = VALUES(allocated)`,
      [employeeId, leaveTypeId, year, allocated],
    );
    emitToEmployee(employeeId, 'leave:updated', { reason: 'balance' });
    await recordAudit({
      actorId: actor.id,
      action: 'leave.balance_updated',
      entityType: 'leave_balance',
      entityId: employeeId,
      after: { leaveTypeId, year, allocated },
    });
  }
}
