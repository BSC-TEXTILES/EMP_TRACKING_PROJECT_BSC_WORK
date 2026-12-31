import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { query, queryOne, transaction, txExecute, txQuery } from '../db/index.js';
import { getSettings, recordAudit, setSetting } from '../lib/audit.js';
import { datesInMonth, isValidIsoDate } from '../lib/calendar.js';
import { formatDateDDMMYYYY, parseUtc, today, zonedParts } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, idsFilterSql, visibleEmployeeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { applicableItems, buildItems, computeCompliance, GroomingService, loadGroomingPolicies, loadSavedItems } from './GroomingService.js';
import { isEmployeeOnlyUser } from './MallOperationsService.js';
import { SHIFT_SQL, ShiftChangeService } from './ShiftChangeService.js';

/**
 * Daily Attendance Register, holiday calendar and monthly sheet.
 *
 * One `attendance` row per employee per day (session 1) holds the register status:
 *   present | half_day (+ half_day_session morning/afternoon) | absent | on_leave | on_duty | weekly_off | holiday
 * holiday_present (worked on a holiday) is stored as status 'present' with holiday_work = 1.
 * Existing reports that count `status IN ('present','late','half_day')` keep working.
 * Holidays are rows in `holidays`; `location_id` NULL means every location.
 */

export type RegisterStatus = 'present' | 'holiday_present' | 'half_day' | 'absent' | 'on_leave' | 'on_duty' | 'weekly_off' | 'holiday';
export type HalfSession = 'morning' | 'afternoon';
export type EffectiveStatus = RegisterStatus | 'not_marked';

export const REGISTER_STATUSES: RegisterStatus[] = ['present', 'holiday_present', 'half_day', 'absent', 'on_leave', 'on_duty', 'weekly_off', 'holiday'];
/** Statuses that mean the employee worked (or was expected to) — blocked on a holiday unless overridden. */
const WORKDAY_STATUSES = new Set<RegisterStatus>(['present', 'half_day', 'absent', 'on_leave', 'on_duty']);
/** Statuses that cannot be recorded for a future date. */
const PAST_ONLY_STATUSES = new Set<RegisterStatus>(['present', 'holiday_present', 'half_day', 'absent', 'on_duty']);

export const PAGE_SIZES = [25, 50, 100];

/** SQL that maps an attendance row (alias) to the register vocabulary. */
export function normalizedStatusSql(alias: string): string {
  const col = `${alias}.status`;
  return `CASE
    WHEN ${col} IS NULL THEN NULL
    WHEN ${col} IN ('present','late','remote') THEN IF(${alias}.holiday_work = 1, 'holiday_present', 'present')
    WHEN ${col} = 'half_day' THEN 'half_day'
    WHEN ${col} = 'absent' THEN 'absent'
    WHEN ${col} IN ('leave','on_leave') THEN 'on_leave'
    WHEN ${col} = 'on_duty' THEN 'on_duty'
    WHEN ${col} = 'weekly_off' THEN 'weekly_off'
    WHEN ${col} = 'holiday' THEN 'holiday'
    ELSE 'present' END`;
}

export function normalizeStatus(raw: string | null | undefined, holidayWork?: number | boolean | null): RegisterStatus | null {
  if (!raw) return null;
  if (raw === 'present' || raw === 'late' || raw === 'remote') return holidayWork ? 'holiday_present' : 'present';
  if (raw === 'leave' || raw === 'on_leave') return 'on_leave';
  if ((REGISTER_STATUSES as string[]).includes(raw)) return raw as RegisterStatus;
  return 'present';
}

export function statusLabel(status: EffectiveStatus, session?: HalfSession | null, holidayType?: string | null): string {
  switch (status) {
    case 'present': return 'Present';
    case 'holiday_present': return 'Holiday Present';
    case 'half_day': return session === 'afternoon' ? 'Afternoon Half Day' : session === 'morning' ? 'Morning Half Day' : 'Half Day';
    case 'absent': return 'Absent';
    case 'on_leave': return 'Leave';
    case 'on_duty': return 'On Duty';
    case 'weekly_off': return 'Weekly Off';
    case 'holiday': return holidayType === 'company' ? 'Company Holiday' : holidayType === 'government' ? 'Government Holiday' : 'Holiday';
    default: return 'Not Marked';
  }
}

/** Attendance value of a day: full day 1, either half day 0.5, on duty 1, everything else 0. */
export function dayUnits(status: EffectiveStatus): number {
  if (status === 'present' || status === 'holiday_present' || status === 'on_duty') return 1;
  if (status === 'half_day') return 0.5;
  return 0;
}

function canEditAttendance(user: AuthUser): boolean {
  if (isEmployeeOnlyUser(user)) return false;
  const perms = user.permissions ?? [];
  return (
    perms.includes('*') ||
    perms.includes('attendance.manage') ||
    perms.includes('employees.manage') ||
    user.roleSlug === 'super_admin' ||
    // The software manager sees every store but only reads.
    ((user.roleLevel ?? 0) >= 50 && user.roleSlug !== 'software_manager')
  );
}

/** HR / Super Admin may record work statuses on a holiday (with a reason). */
function canOverrideHoliday(user: AuthUser): boolean {
  const perms = user.permissions ?? [];
  return (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('attendance.corrections.approve') ||
    perms.includes('leave.manage') ||
    (user.roleLevel ?? 0) >= 70
  );
}

export function canManageHolidays(user: AuthUser): boolean {
  const perms = user.permissions ?? [];
  return (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('leave.manage') ||
    perms.includes('attendance.holidays.manage')
  );
}

function canSearchMobile(user: AuthUser): boolean {
  const perms = user.permissions ?? [];
  return user.roleSlug === 'super_admin' || perms.includes('*') || perms.includes('employees.view.all') || perms.includes('employees.manage');
}

export interface RegisterFilters {
  date?: string;
  locationId?: number;
  floorId?: number;
  sectionId?: number;
  departmentId?: number;
  designationId?: number;
  shiftCode?: string;
  gender?: string;
  groomingStatus?: string;
  lateOnly?: boolean;
  search?: string;
  status?: string;
  attendanceType?: string;
  page?: number;
  pageSize?: number;
}

interface EmployeeScope {
  where: string[];
  params: unknown[];
  empOnly: boolean;
}

/**
 * WHERE clauses for the employees the caller may see, narrowed by the requested filters.
 * Location filters outside the caller's permitted locations are rejected (never silently widened).
 */
async function employeeScope(user: AuthUser, f: RegisterFilters, asOf: { from: string; to: string }): Promise<EmployeeScope> {
  const empOnly = isEmployeeOnlyUser(user);
  const ids = empOnly ? [user.id] : await visibleEmployeeIds(user, 'attendance');
  const scope = idsFilterSql(ids, 'e.id');
  const where = ["e.status = 'active'", '(e.joining_date IS NULL OR e.joining_date <= ?)'];
  const params: unknown[] = [asOf.to];
  if (scope.clause) {
    where.push(scope.clause.replace(/^\s*AND\s+/i, ''));
    params.push(...scope.params);
  }
  if (!empOnly) {
    if (f.locationId) {
      const allowed = await allowedLocationIds(user);
      if (allowed !== null && !allowed.includes(f.locationId)) {
        throw ApiError.forbidden('You do not have access to this location.');
      }
      where.push('e.location_id = ?');
      params.push(f.locationId);
    }
    if (f.floorId) { where.push('e.floor_id = ?'); params.push(f.floorId); }
    if (f.sectionId) { where.push('e.section_id = ?'); params.push(f.sectionId); }
    if (f.departmentId) { where.push('e.department_id = ?'); params.push(f.departmentId); }
    if (f.designationId) { where.push('e.designation_id = ?'); params.push(f.designationId); }
    if (f.gender && ['male', 'female', 'other'].includes(f.gender)) {
      where.push('e.gender = ?');
      params.push(f.gender);
    }
    if (f.shiftCode && f.shiftCode !== 'all') {
      where.push(`${SHIFT_SQL} = ?`);
      params.push(f.shiftCode);
    }
  }
  const term = f.search?.trim().slice(0, 80);
  if (term) {
    const like = `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const parts = ['e.full_name LIKE ?', 'e.employee_code LIKE ?'];
    const p: unknown[] = [like, like];
    if (/^\d+$/.test(term)) { parts.push('e.id = ?'); p.push(Number(term)); }
    if (canSearchMobile(user) && /^\+?\d{4,}$/.test(term)) { parts.push('e.mobile LIKE ?'); p.push(like); }
    where.push(`(${parts.join(' OR ')})`);
    params.push(...p);
  }
  return { where, params, empOnly };
}

/** Holiday that applies to an employee's location on a date (location-specific wins over "all"). */
function holidaySubquery(field: 'name' | 'holiday_type' | 'location_id'): string {
  return `(SELECT h.${field} FROM holidays h
           WHERE h.holiday_date = ? AND (h.location_id IS NULL OR h.location_id = e.location_id)
           ORDER BY h.location_id IS NULL, h.id LIMIT 1)`;
}

interface RegisterRow {
  shift_request_id: number | null;
  shift_request_to: string | null;
  employee_id: number;
  employee_code: string;
  full_name: string;
  photo_url: string | null;
  location_id: number | null;
  location_code: string | null;
  location_name: string | null;
  floor_id: number | null;
  floor_name: string | null;
  section_id: number | null;
  section_name: string | null;
  department_id: number | null;
  department_name: string | null;
  designation_id: number | null;
  designation_title: string | null;
  gender: 'male' | 'female' | 'other' | null;
  shift_code: string | null;
  arrival_time: string | null;
  shift_start_time: string | null;
  scheduled_closing_time: string | null;
  grooming_checklist_json: string | null;
  raw_source: string | null;
  check_in_at: string | null;
  raw_status: string | null;
  half_day_session: HalfSession | null;
  notes: string | null;
  marked_at: string | null;
  marked_by_name: string | null;
  holiday_name: string | null;
  holiday_type: string | null;
  is_weekly_off: number;
  eff_status: EffectiveStatus;
  eff_session: HalfSession | null;
}

/** Shared derived table: one row per visible employee with the effective status for `date`. */
function registerDerivedSql(scope: EmployeeScope, date: string): { sql: string; params: unknown[] } {
  const norm = normalizedStatusSql('a');
  const sql = `
    SELECT x.*,
           COALESCE(x.norm_status,
             CASE WHEN x.holiday_name IS NOT NULL THEN 'holiday'
                  WHEN x.is_weekly_off = 1 THEN 'weekly_off'
                  ELSE 'not_marked' END) AS eff_status,
           CASE WHEN x.norm_status = 'half_day' THEN x.half_day_session ELSE NULL END AS eff_session
    FROM (
      SELECT e.id AS employee_id, e.employee_code, e.full_name, e.photo_url,
             e.location_id, l.code AS location_code, l.name AS location_name,
             e.floor_id, mf.name AS floor_name,
             e.section_id, ms.name AS section_name,
             e.department_id, d.name AS department_name,
             e.designation_id, dg.title AS designation_title,
             e.gender, ${SHIFT_SQL} AS shift_code, scr.id AS shift_request_id, scr.to_shift AS shift_request_to,
             a.arrival_time, a.shift_start_time, a.scheduled_closing_time, a.grooming_checklist_json,
             a.source AS raw_source, a.check_in_at,
             a.status AS raw_status, ${norm} AS norm_status, a.half_day_session, a.notes,
             a.updated_at AS marked_at, mb.full_name AS marked_by_name,
             ${holidaySubquery('name')} AS holiday_name,
             ${holidaySubquery('holiday_type')} AS holiday_type,
             ((DAYOFWEEK(?) - 1) = COALESCE(e.weekly_off_day, 0)) AS is_weekly_off
      FROM employees e
      LEFT JOIN locations l ON l.id = e.location_id
      LEFT JOIN mall_floors mf ON mf.id = e.floor_id
      LEFT JOIN mall_sections ms ON ms.id = e.section_id
      LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN designations dg ON dg.id = e.designation_id
      LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
      LEFT JOIN employees mb ON mb.id = a.marked_by
      LEFT JOIN shift_change_requests scr ON scr.pending_key = e.id
      WHERE ${scope.where.join(' AND ')}
    ) x`;
  return { sql, params: [date, date, date, date, ...scope.params] };
}

function statusFilterSql(status?: string, type?: string, lateOnly?: boolean, graceMinutes = 15): { clause: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (status && status !== 'all') {
    if (status === 'morning' || status === 'afternoon') {
      clauses.push("t.eff_status = 'half_day' AND t.eff_session = ?");
      params.push(status);
    } else {
      clauses.push('t.eff_status = ?');
      params.push(status);
    }
  }
  if (type === 'full_day') clauses.push("t.eff_status IN ('present','holiday_present','on_duty')");
  else if (type === 'half_day') clauses.push("t.eff_status = 'half_day'");
  else if (type === 'morning' || type === 'afternoon') {
    clauses.push("t.eff_status = 'half_day' AND t.eff_session = ?");
    params.push(type);
  }
  if (lateOnly) {
    clauses.push(`(${LATE_SQL})`);
    params.push(graceMinutes);
  }
  return { clause: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

const WORKED = ['present', 'holiday_present', 'half_day', 'on_duty'];
/** Nobody checks the grooming of these. */
const NOT_AT_WORK = new Set(['absent', 'on_leave', 'weekly_off', 'holiday']);
/** The scan is stored in UTC; the register and shift times are India time. */
const LATE_SQL = `t.eff_status IN ('present','holiday_present','half_day','on_duty')
  AND TIME_TO_SEC(COALESCE(t.arrival_time, DATE_FORMAT(t.check_in_at + INTERVAL 330 MINUTE, '%H:%i'), '10:00')) > TIME_TO_SEC(COALESCE(t.shift_start_time, '10:00')) + (? * 60)`;

/** The arrival that was typed in or scanned, or null when nobody recorded one. */
function arrivalOf(r: { arrival_time: string | null; check_in_at: string | null }): string | null {
  if (r.arrival_time) return String(r.arrival_time).slice(0, 5);
  const scan = parseUtc(r.check_in_at);
  if (!scan) return null;
  const p = zonedParts(scan);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

function lateMinutesOf(r: RegisterRow): number {
  const arrival = arrivalOf(r);
  if (!arrival || !WORKED.includes(r.eff_status)) return 0;
  return Math.max(0, parseMinutes(arrival, '10:00') - parseMinutes(r.shift_start_time, '10:00'));
}

function parseMinutes(hhmm: string | null | undefined, fallback: string): number {
  const raw = hhmm && /^\d{2}:\d{2}/.test(hhmm) ? hhmm.slice(0, 5) : fallback;
  const [h, m] = raw.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function emptySummary() {
  return {
    total: 0,
    presentCount: 0,
    holidayPresentCount: 0,
    halfDayCount: 0,
    morningHalfCount: 0,
    afternoonHalfCount: 0,
    absentCount: 0,
    onLeaveCount: 0,
    onDutyCount: 0,
    weeklyOffCount: 0,
    holidayCount: 0,
    notMarkedCount: 0,
    lateArrivalsCount: 0,
    groomingCompletedCount: 0,
    groomingPendingCount: 0,
    groomingPendingItems: 0,
    genderMissingCount: 0,
    attendanceUnits: 0,
  };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SESSION_KEYS = ['attendance_morning_start', 'attendance_morning_end', 'attendance_afternoon_start', 'attendance_afternoon_end'];

export class AttendanceRegisterService {
  // ------------------------------------------------------------ settings
  static async getSessionSettings() {
    const s = await getSettings(SESSION_KEYS);
    return {
      morningStart: s.attendance_morning_start || '09:30',
      morningEnd: s.attendance_morning_end || '14:00',
      afternoonStart: s.attendance_afternoon_start || '14:00',
      afternoonEnd: s.attendance_afternoon_end || '21:30',
    };
  }

  static async updateSessionSettings(
    user: AuthUser,
    input: { morningStart: string; morningEnd: string; afternoonStart: string; afternoonEnd: string },
    ip?: string,
  ) {
    if (!canOverrideHoliday(user)) throw ApiError.forbidden('Only HR or a Super Admin can change half-day timings.');
    for (const v of Object.values(input)) {
      if (!HHMM.test(v)) throw ApiError.badRequest('Use 24-hour HH:MM times.');
    }
    if (!(input.morningStart < input.morningEnd && input.morningEnd <= input.afternoonStart && input.afternoonStart < input.afternoonEnd)) {
      throw ApiError.badRequest('Morning must end before (or when) the afternoon starts, and each session must end after it starts.');
    }
    const before = await AttendanceRegisterService.getSessionSettings();
    await setSetting('attendance_morning_start', input.morningStart, user.id);
    await setSetting('attendance_morning_end', input.morningEnd, user.id);
    await setSetting('attendance_afternoon_start', input.afternoonStart, user.id);
    await setSetting('attendance_afternoon_end', input.afternoonEnd, user.id);
    await recordAudit({ actorId: user.id, action: 'attendance.session_times_updated', entityType: 'system_settings', before, after: input, ip });
    return AttendanceRegisterService.getSessionSettings();
  }

  /** Filter dropdown options limited to the caller's permitted locations. */
  static async filterOptions(user: AuthUser) {
    const allowed = await allowedLocationIds(user);
    const inList = (col: string) =>
      allowed === null ? '' : allowed.length ? ` AND (${col} IS NULL OR ${col} IN (${allowed.map(() => '?').join(',')}))` : ` AND ${col} IS NULL`;
    const p = allowed ?? [];
    const [locations, floors, sections, departments, designations, shifts] = await Promise.all([
      query<{ id: number; code: string; name: string }>(
        `SELECT id, code, name FROM locations WHERE is_active = 1${allowed === null ? '' : allowed.length ? ` AND id IN (${allowed.map(() => '?').join(',')})` : ' AND 1 = 0'} ORDER BY name`,
        p,
      ),
      query<{ id: number; name: string; location_id: number | null }>(
        `SELECT f.id, f.name, f.location_id FROM mall_floors f WHERE f.is_active = 1${inList('f.location_id')} ORDER BY f.sort_order, f.name`,
        p,
      ),
      query<{ id: number; name: string; floor_id: number | null; location_id: number | null }>(
        `SELECT s.id, s.name, s.floor_id, COALESCE(s.location_id, f.location_id) AS location_id
         FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.is_active = 1${inList('COALESCE(s.location_id, f.location_id)')} ORDER BY s.name`,
        p,
      ),
      query<{ id: number; name: string; location_id: number | null }>(
        `SELECT d.id, d.name, d.location_id FROM departments d WHERE d.is_active = 1${inList('d.location_id')} ORDER BY d.name`,
        p,
      ).catch(() => [] as { id: number; name: string; location_id: number | null }[]),
      query<{ id: number; title: string }>('SELECT id, title FROM designations WHERE is_active = 1 ORDER BY title'),
      ShiftChangeService.shiftNames(),
    ]);
    return {
      locations: locations.map((l) => ({ id: Number(l.id), code: l.code, name: l.name })),
      floors: floors.map((f) => ({ id: Number(f.id), name: f.name, locationId: f.location_id === null ? null : Number(f.location_id) })),
      sections: sections.map((s) => ({
        id: Number(s.id), name: s.name,
        floorId: s.floor_id === null ? null : Number(s.floor_id),
        locationId: s.location_id === null ? null : Number(s.location_id),
      })),
      departments: departments.map((d) => ({ id: Number(d.id), name: d.name, locationId: d.location_id === null ? null : Number(d.location_id) })),
      designations: designations.map((d) => ({ id: Number(d.id), title: d.title })),
      shifts,
    };
  }

  // ------------------------------------------------------------ daily register
  static async getRegister(user: AuthUser, filters: RegisterFilters) {
    const date = filters.date && isValidIsoDate(filters.date) ? filters.date : today();
    const pageSize = PAGE_SIZES.includes(Number(filters.pageSize)) ? Number(filters.pageSize) : 50;
    const graceSetting = await getSettings(['attendance_grace_minutes']);
    const graceMinutes = Math.max(0, Number(graceSetting.attendance_grace_minutes ?? 15) || 15);
    const scope = await employeeScope(user, filters, { from: date, to: date });
    const derived = registerDerivedSql(scope, date);
    const sf = statusFilterSql(filters.status, filters.attendanceType, filters.lateOnly, graceMinutes);

    // Cards follow every filter except the status/type filter, so the breakdown stays meaningful.
    const [summaryRows, lateRow, groomStatsRows] = await Promise.all([
      query<{ eff_status: EffectiveStatus; eff_session: HalfSession | null; n: number }>(
        `SELECT t.eff_status, t.eff_session, COUNT(*) AS n FROM (${derived.sql}) t GROUP BY t.eff_status, t.eff_session`,
        derived.params,
      ),
      queryOne<{ n: number }>(
        `SELECT COUNT(*) AS n FROM (${derived.sql}) t
         WHERE ${LATE_SQL}`,
        [...derived.params, graceMinutes],
      ),
      query<{ employee_id: number; gender: 'male' | 'female' | 'other' | null; location_id: number | null; department_id: number | null; section_id: number | null; designation_id: number | null }>(
        `SELECT t.employee_id, t.gender, t.location_id, t.department_id, t.section_id, t.designation_id
         FROM (${derived.sql}) t
         WHERE t.eff_status NOT IN ('absent','on_leave','weekly_off','holiday')`,
        derived.params,
      ).catch(() => []),
    ]);

    const summary = emptySummary();
    for (const r of summaryRows) {
      const n = Number(r.n);
      summary.total += n;
      summary.attendanceUnits += dayUnits(r.eff_status) * n;
      switch (r.eff_status) {
        case 'present': summary.presentCount += n; break;
        case 'holiday_present': summary.holidayPresentCount += n; break;
        case 'half_day':
          summary.halfDayCount += n;
          if (r.eff_session === 'afternoon') summary.afternoonHalfCount += n;
          else summary.morningHalfCount += n;
          break;
        case 'absent': summary.absentCount += n; break;
        case 'on_leave': summary.onLeaveCount += n; break;
        case 'on_duty': summary.onDutyCount += n; break;
        case 'weekly_off': summary.weeklyOffCount += n; break;
        case 'holiday': summary.holidayCount += n; break;
        default: summary.notMarkedCount += n;
      }
    }
    summary.lateArrivalsCount = Number(lateRow?.n ?? 0);
    // Grooming counts cover employees expected at work (not absent, on leave or off).
    const groomingOpen: number[] = [0];
    const policies = await loadGroomingPolicies();
    const statsSaved = await loadSavedItems(groomStatsRows.map((g) => Number(g.employee_id)), date);
    for (const g of groomStatsRows) {
      const c = computeCompliance(buildItems(applicableItems(policies, g), statsSaved.get(Number(g.employee_id))));
      if (c.isCompliant) summary.groomingCompletedCount += 1;
      else { summary.groomingPendingCount += 1; groomingOpen.push(Number(g.employee_id)); }
      summary.groomingPendingItems += c.pending;
      if (!g.gender) summary.genderMissingCount += 1;
    }

    // The grooming state is worked out from the checklist, so its filter is the list of people found above.
    if (filters.groomingStatus === 'pending') {
      sf.clause = `${sf.clause ? `${sf.clause} AND` : 'WHERE'} t.employee_id IN (?)`;
      sf.params.push(groomingOpen);
    }
    const countRow = await queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM (${derived.sql}) t ${sf.clause}`, [...derived.params, ...sf.params]);
    const total = Number(countRow?.n ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(Math.max(1, Number(filters.page) || 1), totalPages);
    const offset = (page - 1) * pageSize;

    const rows = await query<RegisterRow>(
      `SELECT t.* FROM (${derived.sql}) t ${sf.clause}
       ORDER BY t.full_name ASC, t.employee_id ASC
       LIMIT ${pageSize} OFFSET ${offset}`,
      [...derived.params, ...sf.params],
    );

    const pageEmpIds = rows.map((r) => Number(r.employee_id));
    const [groomByEmp, holidays] = await Promise.all([
      loadSavedItems(pageEmpIds, date),
      AttendanceRegisterService.holidaysOnDate(user, date, filters.locationId),
    ]);

    return {
      date,
      dateFormatted: formatDateDDMMYYYY(date),
      isFuture: date > today(),
      canEdit: canEditAttendance(user),
      canOverride: canOverrideHoliday(user),
      shiftMode: await ShiftChangeService.mode(user),
      canManageHolidays: canManageHolidays(user),
      sessionTimes: await AttendanceRegisterService.getSessionSettings(),
      holidays,
      summary,
      page,
      pageSize,
      total,
      totalPages,
      records: rows.map((r, idx) => {
        const effStatus = r.eff_status as EffectiveStatus;
        const isMarked = r.raw_status !== null;
        return {
          sl: offset + idx + 1,
          employeeId: Number(r.employee_id),
          employeeCode: String(r.employee_code),
          fullName: String(r.full_name),
          photoUrl: r.photo_url ? String(r.photo_url) : null,
          locationId: r.location_id ? Number(r.location_id) : null,
          locationCode: r.location_code ? String(r.location_code) : null,
          locationName: r.location_name ? String(r.location_name) : null,
          floorId: r.floor_id ? Number(r.floor_id) : null,
          floorName: r.floor_name ? String(r.floor_name) : 'Unassigned',
          sectionId: r.section_id ? Number(r.section_id) : null,
          sectionName: r.section_name ? String(r.section_name) : 'General',
          departmentId: r.department_id ? Number(r.department_id) : null,
          departmentName: r.department_name ? String(r.department_name) : '—',
          designationId: r.designation_id ? Number(r.designation_id) : null,
          designationTitle: r.designation_title ? String(r.designation_title) : 'Staff',
          gender: r.gender ? (String(r.gender) as 'male' | 'female' | 'other') : null,
          shiftCode: r.shift_code ? String(r.shift_code) : null,
          pendingShift: r.shift_request_id ? { id: Number(r.shift_request_id), toShift: String(r.shift_request_to) } : null,
          arrivalTime: arrivalOf(r),
          groomingChecklist: (() => {
            if (!r.grooming_checklist_json) return {};
            try { return JSON.parse(String(r.grooming_checklist_json)) as Record<string, boolean>; } catch { return {}; }
          })(),
          ...(() => {
            const groomingItems = buildItems(applicableItems(policies, r), groomByEmp.get(Number(r.employee_id)));
            return { groomingItems, groomingCompliance: computeCompliance(groomingItems), genderMissing: !r.gender };
          })(),
          isQrVerified: r.raw_source === 'qr' || Boolean(r.check_in_at),
          qrCheckInAt: r.check_in_at ? String(r.check_in_at) : null,
          isLateArrival: lateMinutesOf(r) > graceMinutes,
          lateMinutes: lateMinutesOf(r),
          status: effStatus,
          halfDaySession: r.eff_session ?? null,
          statusLabel: statusLabel(effStatus, r.eff_session, r.holiday_type),
          isMarked,
          isAutoStatus: !isMarked && effStatus !== 'not_marked',
          dayType: r.holiday_name ? (r.holiday_type === 'company' ? 'company_holiday' : 'government_holiday') : Number(r.is_weekly_off) === 1 ? 'weekly_off' : 'working',
          holidayName: r.holiday_name ? String(r.holiday_name) : null,
          rawStatus: r.raw_status,
          notes: r.notes ? String(r.notes) : null,
          markedAt: r.marked_at ? String(r.marked_at) : null,
          markedByName: r.marked_by_name ? String(r.marked_by_name) : null,
        };
      }),
    };
  }

  /** How many people have each status, per store and department, for the same people as the register. */
  static async countsByDepartment(user: AuthUser, date: string) {
    const derived = registerDerivedSql(await employeeScope(user, {}, { from: date, to: date }), date);
    const rows = await query<{ location_id: number | null; location_name: string | null; department_id: number | null; eff_status: EffectiveStatus; n: number }>(
      `SELECT t.location_id, t.location_name, t.department_id, t.eff_status, COUNT(*) AS n FROM (${derived.sql}) t
       GROUP BY t.location_id, t.location_name, t.department_id, t.eff_status`,
      derived.params,
    );
    return rows.map((r) => ({
      locationId: r.location_id === null ? null : Number(r.location_id), locationName: r.location_name,
      departmentId: r.department_id === null ? null : Number(r.department_id), status: r.eff_status, count: Number(r.n),
    }));
  }

  /** Holidays on a date for the caller's permitted locations (banner on the register). */
  static async holidaysOnDate(user: AuthUser, date: string, locationId?: number) {
    const allowed = await allowedLocationIds(user);
    const where = ['h.holiday_date = ?'];
    const params: unknown[] = [date];
    if (locationId) {
      where.push('(h.location_id IS NULL OR h.location_id = ?)');
      params.push(locationId);
    } else if (allowed !== null) {
      where.push(allowed.length ? `(h.location_id IS NULL OR h.location_id IN (${allowed.map(() => '?').join(',')}))` : 'h.location_id IS NULL');
      params.push(...allowed);
    }
    const rows = await query<{ name: string; holiday_type: string; location_id: number | null; code: string | null; description: string | null }>(
      `SELECT h.name, h.holiday_type, h.location_id, l.code, h.description
       FROM holidays h LEFT JOIN locations l ON l.id = h.location_id
       WHERE ${where.join(' AND ')} ORDER BY h.location_id IS NULL DESC, l.code`,
      params,
    );
    const byName = new Map<string, { name: string; type: 'government' | 'company'; description: string | null; locations: string[]; allLocations: boolean }>();
    for (const r of rows) {
      const key = `${r.name}|${r.holiday_type}`;
      const cur = byName.get(key) ?? { name: r.name, type: r.holiday_type === 'company' ? 'company' as const : 'government' as const, description: r.description, locations: [], allLocations: false };
      if (r.location_id === null) cur.allLocations = true;
      else if (r.code) cur.locations.push(r.code);
      byName.set(key, cur);
    }
    return [...byName.values()];
  }

  /**
   * Saves register entries in one transaction. Idempotent: re-sending the same status is a no-op.
   * Optional `expectedMarkedAt` per entry gives optimistic concurrency: if someone else changed the
   * row after the client loaded it, that entry is skipped and reported as a conflict.
   */
  static async save(
    user: AuthUser,
    input: {
      date: string;
      entries: {
        employeeId: number;
        status: string;
        halfDaySession?: HalfSession | null;
        notes?: string | null;
        expectedMarkedAt?: string | null;
        arrivalTime?: string | null;
        shiftStartTime?: string | null;
        scheduledClosingTime?: string | null;
        groomingChecklist?: Record<string, boolean> | null;
        groomingItems?: { key: string; label?: string; status: 'completed' | 'pending' | 'not_applicable'; remarks?: string | null }[] | null;
      }[];
      override?: { reason: string } | null;
      source?: 'register' | 'bulk' | 'monthly';
    },
    ip?: string,
  ) {
    if (isEmployeeOnlyUser(user)) throw ApiError.forbidden('Employees are not authorized to edit the attendance register.');
    if (!canEditAttendance(user)) throw ApiError.forbidden('You do not have permission to update attendance.');
    if (!isValidIsoDate(input.date)) throw ApiError.badRequest('Select a valid attendance date.');

    // Last entry per employee wins (duplicate rows in one submission collapse to one write).
    const byEmployee = new Map<number, {
      employeeId: number;
      status: RegisterStatus;
      session: HalfSession | null;
      notes: string | null;
      expectedMarkedAt?: string | null;
      arrivalTime?: string | null;
      shiftStartTime?: string | null;
      scheduledClosingTime?: string | null;
      groomingChecklistJson?: string | null;
      groomingItems?: { key: string; label?: string; status: 'completed' | 'pending' | 'not_applicable'; remarks?: string | null }[] | null;
    }>();
    for (const e of input.entries) {
      const status = (e.status === 'leave' ? 'on_leave' : e.status) as RegisterStatus;
      if (!REGISTER_STATUSES.includes(status)) throw ApiError.badRequest(`Unknown attendance status "${e.status}".`);
      let session: HalfSession | null = null;
      if (status === 'half_day') {
        if (e.halfDaySession !== 'morning' && e.halfDaySession !== 'afternoon') {
          throw ApiError.badRequest('Choose Morning Half Day or Afternoon Half Day for every half-day entry.');
        }
        session = e.halfDaySession;
      }
      if (input.date > today() && PAST_ONLY_STATUSES.has(status)) {
        throw ApiError.badRequest('Present, half-day, absent and on-duty attendance cannot be recorded for a future date.');
      }
      byEmployee.set(e.employeeId, {
        employeeId: e.employeeId,
        status,
        session,
        notes: e.notes?.trim() || null,
        expectedMarkedAt: e.expectedMarkedAt,
        arrivalTime: e.arrivalTime ?? null,
        shiftStartTime: e.shiftStartTime ?? null,
        scheduledClosingTime: e.scheduledClosingTime ?? null,
        // The shift is changed only through ShiftChangeService, which asks for approval.
        // Grooming is saved item by item (GroomingService). A status save never
        // overwrites checklist items completed elsewhere, e.g. in the Daily Checklist.
        groomingChecklistJson: null,
        groomingItems: null,
      });
    }
    const entries = [...byEmployee.values()];
    if (entries.length === 0) throw ApiError.badRequest('No attendance entries to save.');

    const visible = await visibleEmployeeIds(user, 'attendance');
    const visibleSet = visible === null ? null : new Set(visible);
    for (const e of entries) {
      if (visibleSet !== null && !visibleSet.has(e.employeeId)) {
        throw ApiError.forbidden(`Employee ${e.employeeId} is outside your permitted scope.`);
      }
    }

    const ids = entries.map((e) => e.employeeId);
    const placeholders = ids.map(() => '?').join(',');
    const employees = await query<{ id: number; location_id: number | null; full_name: string; status: string; holiday_name: string | null; holiday_type: string | null }>(
      `SELECT e.id, e.location_id, e.full_name, e.status,
              ${holidaySubquery('name')} AS holiday_name, ${holidaySubquery('holiday_type')} AS holiday_type
       FROM employees e WHERE e.id IN (${placeholders})`,
      [input.date, input.date, ...ids],
    );
    const empMap = new Map(employees.map((e) => [Number(e.id), e]));
    for (const id of ids) {
      const emp = empMap.get(id);
      if (!emp) throw ApiError.notFound(`Employee ${id} not found.`);
      if (emp.status !== 'active') throw ApiError.badRequest(`${emp.full_name} is not an active employee.`);
    }

    // Holiday guard: normal work statuses on a holiday need an authorised, reasoned override.
    const onHoliday = entries.filter((e) => empMap.get(e.employeeId)?.holiday_name && WORKDAY_STATUSES.has(e.status));
    const overrideReason = input.override?.reason?.trim() || null;
    if (onHoliday.length > 0) {
      if (!overrideReason) {
        const first = empMap.get(onHoliday[0].employeeId)!;
        throw ApiError.conflict(
          `${formatDateDDMMYYYY(input.date)} is a ${first.holiday_type === 'company' ? 'company' : 'government'} holiday (${first.holiday_name}) for ${onHoliday.length} selected employee(s). An authorised override with a reason is required to mark normal attendance.`,
          { holiday: true, holidayName: first.holiday_name, employeeIds: onHoliday.map((e) => e.employeeId) },
        );
      }
      if (!canOverrideHoliday(user)) throw ApiError.forbidden('Only HR or a Super Admin can override a holiday.');
      if (overrideReason.length < 5) throw ApiError.badRequest('Give a reason (at least 5 characters) for the holiday override.');
    }
    const overrideIds = new Set(onHoliday.map((e) => e.employeeId));

    const batchId = crypto.randomUUID();
    const source = input.source ?? 'register';
    const result = await transaction(async (conn) => {
      // Lock existing rows so concurrent saves for the same employees serialise cleanly.
      const existing = await txQuery<{
        employee_id: number;
        status: string;
        holiday_work: number;
        half_day_session: HalfSession | null;
        arrival_time: string | null;
        shift_start_time: string | null;
        scheduled_closing_time: string | null;
        grooming_checklist_json: string | null;
        updated_at: string;
      }>(
        conn,
        `SELECT employee_id, status, holiday_work, half_day_session, arrival_time, shift_start_time, scheduled_closing_time, grooming_checklist_json, updated_at
         FROM attendance
         WHERE work_date = ? AND session_number = 1 AND employee_id IN (${placeholders}) FOR UPDATE`,
        [input.date, ...ids],
      );
      const before = new Map(existing.map((r) => [Number(r.employee_id), r]));
      const conflicts: { employeeId: number; fullName: string; currentStatus: string }[] = [];
      const logRows: unknown[][] = [];
      let saved = 0;
      let unchanged = 0;

      for (const e of entries) {
        const prev = before.get(e.employeeId);
        const prevStatus = normalizeStatus(prev?.status, prev?.holiday_work);
        const prevSession = prevStatus === 'half_day' ? prev?.half_day_session ?? null : null;
        if (e.expectedMarkedAt !== undefined) {
          const seen = e.expectedMarkedAt ?? null;
          const now = prev ? String(prev.updated_at) : null;
          if (seen !== now && !(prevStatus === e.status && prevSession === e.session)) {
            conflicts.push({ employeeId: e.employeeId, fullName: empMap.get(e.employeeId)!.full_name, currentStatus: statusLabel(prevStatus ?? 'not_marked', prevSession) });
            continue;
          }
        }
        const hasExtra = Boolean(e.arrivalTime || e.shiftStartTime || e.scheduledClosingTime || e.groomingChecklistJson || e.groomingItems?.length);
        if (prev && prevStatus === e.status && prevSession === e.session && (e.notes === null || e.notes === undefined) && !hasExtra) {
          unchanged += 1;
          continue;
        }
        await txExecute(
          conn,
          `INSERT INTO attendance (employee_id, work_date, session_number, status, holiday_work, half_day_session, source, notes, arrival_time, shift_start_time, scheduled_closing_time, grooming_checklist_json, marked_by)
           VALUES (?, ?, 1, ?, ?, ?, 'register', ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             status = VALUES(status),
             holiday_work = VALUES(holiday_work),
             half_day_session = VALUES(half_day_session),
             source = IF(source = 'qr', 'qr', 'register'),
             notes = COALESCE(VALUES(notes), notes),
             arrival_time = COALESCE(VALUES(arrival_time), arrival_time),
             shift_start_time = COALESCE(VALUES(shift_start_time), shift_start_time),
             scheduled_closing_time = COALESCE(VALUES(scheduled_closing_time), scheduled_closing_time),
             grooming_checklist_json = COALESCE(VALUES(grooming_checklist_json), grooming_checklist_json),
             marked_by = VALUES(marked_by)`,
          [
            e.employeeId,
            input.date,
            e.status === 'holiday_present' ? 'present' : e.status,
            e.status === 'holiday_present' ? 1 : 0,
            e.session,
            e.notes,
            e.arrivalTime ?? null,
            e.shiftStartTime ?? null,
            e.scheduledClosingTime ?? null,
            e.groomingChecklistJson ?? null,
            user.id,
          ],
        );
        const empLocId = empMap.get(e.employeeId)?.location_id ?? null;
        const prevTimes = prev ? JSON.stringify({ arrivalTime: prev.arrival_time, shiftStartTime: prev.shift_start_time, scheduledClosingTime: prev.scheduled_closing_time }) : null;
        const newTimes = JSON.stringify({ arrivalTime: e.arrivalTime ?? prev?.arrival_time ?? null, shiftStartTime: e.shiftStartTime ?? prev?.shift_start_time ?? null, scheduledClosingTime: e.scheduledClosingTime ?? prev?.scheduled_closing_time ?? null });
        const prevGroom = prev?.grooming_checklist_json ?? null;
        const newGroom = e.groomingItems ? JSON.stringify(e.groomingItems) : (e.groomingChecklistJson ?? prevGroom);
        logRows.push([
          e.employeeId, empLocId, input.date, prevStatus === 'holiday_present' ? prevStatus : prev?.status ?? null, prevSession, e.status, e.session, source, batchId,
          overrideIds.has(e.employeeId) ? 1 : 0, overrideIds.has(e.employeeId) ? overrideReason : e.notes,
          prevTimes, newTimes, prevGroom, newGroom, user.id, ip ?? null,
        ]);
        saved += 1;
      }

      if (logRows.length > 0) {
        await txExecute(
          conn,
          `INSERT INTO attendance_change_log
             (employee_id, location_id, work_date, before_status, before_session, after_status, after_session, change_source, batch_id, is_override, reason, previous_times_json, new_times_json, previous_grooming_json, new_grooming_json, changed_by, ip_address)
           VALUES ${logRows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
          logRows.flat(),
        );
      }
      return { saved, unchanged, conflicts };
    }, { retryDeadlocks: true });

    if (result.saved > 0) {
      await recordAudit({
        actorId: user.id,
        action: overrideIds.size > 0 ? 'attendance.register_override' : source === 'bulk' ? 'attendance.register_bulk' : 'attendance.register_save',
        entityType: 'attendance',
        after: { date: input.date, saved: result.saved, batchId, source, override: overrideReason },
        ip,
      });
      broadcastEvent('mall:updated', { module: 'attendance', date: input.date });
      broadcastEvent('attendance:updated', { date: input.date });
    }
    // The new version of each row, so the page can change it again without a reload.
    const marked = await query<{ employee_id: number; updated_at: string }>(
      `SELECT employee_id, updated_at FROM attendance WHERE work_date = ? AND session_number = 1 AND employee_id IN (${placeholders})`,
      [input.date, ...ids],
    );
    return { ok: true, date: input.date, batchId, ...result, marked: marked.map((r) => ({ employeeId: Number(r.employee_id), markedAt: String(r.updated_at) })) };
  }

  /** Change history for one employee/day (audit trail shown in the UI). */
  static async history(user: AuthUser, employeeId: number, date: string) {
    if (!isValidIsoDate(date)) throw ApiError.badRequest('Select a valid date.');
    const visible = isEmployeeOnlyUser(user) ? [user.id] : await visibleEmployeeIds(user, 'attendance');
    if (visible !== null && !visible.includes(employeeId)) throw ApiError.forbidden('This employee is outside your permitted scope.');
    const rows = await query<Record<string, unknown>>(
      `SELECT c.before_status, c.before_session, c.after_status, c.after_session, c.change_source, c.is_override, c.reason,
              c.created_at, u.full_name AS changed_by_name
       FROM attendance_change_log c LEFT JOIN employees u ON u.id = c.changed_by
       WHERE c.employee_id = ? AND c.work_date = ? ORDER BY c.id DESC LIMIT 50`,
      [employeeId, date],
    );
    return rows.map((r) => ({
      before: r.before_status ? statusLabel(normalizeStatus(String(r.before_status)) ?? 'not_marked', r.before_session as HalfSession | null) : 'Not Marked',
      after: statusLabel(normalizeStatus(String(r.after_status)) ?? 'not_marked', r.after_session as HalfSession | null),
      source: String(r.change_source),
      isOverride: Boolean(r.is_override),
      reason: r.reason ? String(r.reason) : null,
      changedAt: String(r.created_at),
      changedBy: r.changed_by_name ? String(r.changed_by_name) : null,
    }));
  }

  // ------------------------------------------------------------ holiday calendar
  static async listHolidays(user: AuthUser, f: { from?: string; to?: string; locationId?: number }) {
    const year = today().slice(0, 4);
    const from = f.from && isValidIsoDate(f.from) ? f.from : `${year}-01-01`;
    const to = f.to && isValidIsoDate(f.to) ? f.to : `${year}-12-31`;
    const allowed = await allowedLocationIds(user);
    const where = ['h.holiday_date BETWEEN ? AND ?'];
    const params: unknown[] = [from, to];
    if (f.locationId) {
      if (allowed !== null && !allowed.includes(f.locationId)) throw ApiError.forbidden('You do not have access to this location.');
      where.push('(h.location_id IS NULL OR h.location_id = ?)');
      params.push(f.locationId);
    } else if (allowed !== null) {
      where.push(allowed.length ? `(h.location_id IS NULL OR h.location_id IN (${allowed.map(() => '?').join(',')}))` : 'h.location_id IS NULL');
      params.push(...allowed);
    }
    const rows = await query<{
      id: number; group_key: string | null; name: string; holiday_date: string; holiday_type: string; description: string | null;
      location_id: number | null; code: string | null; lname: string | null;
    }>(
      `SELECT h.id, h.group_key, h.name, h.holiday_date, h.holiday_type, h.description, h.location_id, l.code, l.name AS lname
       FROM holidays h LEFT JOIN locations l ON l.id = h.location_id
       WHERE ${where.join(' AND ')} ORDER BY h.holiday_date, h.name, l.code`,
      params,
    );
    const groups = new Map<string, {
      groupKey: string; name: string; date: string; dateFormatted: string; type: 'government' | 'company'; description: string | null;
      allLocations: boolean; locations: { id: number; code: string; name: string }[]; isUpcoming: boolean;
    }>();
    const t = today();
    for (const r of rows) {
      const key = r.group_key ?? `legacy-${r.id}`;
      const date = String(r.holiday_date).slice(0, 10);
      const g = groups.get(key) ?? {
        groupKey: key, name: r.name, date, dateFormatted: formatDateDDMMYYYY(date),
        type: r.holiday_type === 'company' ? 'company' as const : 'government' as const,
        description: r.description, allLocations: false, locations: [], isUpcoming: date >= t,
      };
      if (r.location_id === null) g.allLocations = true;
      else g.locations.push({ id: Number(r.location_id), code: String(r.code ?? ''), name: String(r.lname ?? '') });
      groups.set(key, g);
    }
    return { from, to, canManage: canManageHolidays(user), holidays: [...groups.values()] };
  }

  private static async assertHolidayLocations(user: AuthUser, locationIds: number[] | null) {
    if (!canManageHolidays(user)) throw ApiError.forbidden('Only HR or a Super Admin can manage the holiday calendar.');
    const allowed = await allowedLocationIds(user);
    if (locationIds === null) {
      if (allowed !== null) throw ApiError.forbidden('Only an organisation-wide administrator can add a holiday for all locations.');
      return;
    }
    if (locationIds.length === 0) throw ApiError.badRequest('Select at least one location, or All Locations.');
    const found = await query<{ id: number }>(`SELECT id FROM locations WHERE id IN (${locationIds.map(() => '?').join(',')})`, locationIds);
    if (found.length !== new Set(locationIds).size) throw ApiError.badRequest('One or more selected locations do not exist.');
    if (allowed !== null) {
      for (const id of locationIds) if (!allowed.includes(id)) throw ApiError.forbidden('You can only add holidays for your permitted locations.');
    }
  }

  private static async groupRows(groupKey: string) {
    const legacy = /^legacy-(\d+)$/.exec(groupKey);
    return query<{ id: number; name: string; holiday_date: string; holiday_type: string; description: string | null; location_id: number | null }>(
      `SELECT id, name, holiday_date, holiday_type, description, location_id FROM holidays WHERE ${legacy ? 'id = ?' : 'group_key = ?'}`,
      [legacy ? Number(legacy[1]) : groupKey],
    );
  }

  static async createHoliday(
    user: AuthUser,
    input: { name: string; date: string; type: 'government' | 'company'; description?: string | null; locationIds: number[] | null },
    ip?: string,
  ) {
    if (!isValidIsoDate(input.date)) throw ApiError.badRequest('Select a valid holiday date.');
    const locationIds = input.locationIds === null ? null : [...new Set(input.locationIds)];
    await AttendanceRegisterService.assertHolidayLocations(user, locationIds);
    const groupKey = crypto.randomUUID();
    const dbType = input.type === 'company' ? 'company' : 'public';
    try {
      await transaction(async (conn) => {
        for (const loc of locationIds ?? [null]) {
          await txExecute(
            conn,
            `INSERT INTO holidays (name, holiday_date, holiday_type, description, location_id, location_scope, group_key, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [input.name.trim(), input.date, dbType, input.description?.trim() || null, loc, loc ?? 0, groupKey, user.id],
          );
        }
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw ApiError.conflict(`"${input.name}" already exists on ${formatDateDDMMYYYY(input.date)} for one of the selected locations.`);
      }
      throw err;
    }
    await recordAudit({ actorId: user.id, action: 'holiday.created', entityType: 'holiday', after: { ...input, groupKey }, ip });
    broadcastEvent('attendance:updated', { date: input.date, reason: 'holiday' });
    return { ok: true, groupKey };
  }

  static async updateHoliday(
    user: AuthUser,
    groupKey: string,
    input: { name: string; date: string; type: 'government' | 'company'; description?: string | null; locationIds: number[] | null },
    ip?: string,
  ) {
    if (!isValidIsoDate(input.date)) throw ApiError.badRequest('Select a valid holiday date.');
    const existing = await AttendanceRegisterService.groupRows(groupKey);
    if (existing.length === 0) throw ApiError.notFound('Holiday not found.');
    const existingLocs = existing.some((r) => r.location_id === null) ? null : existing.map((r) => Number(r.location_id));
    await AttendanceRegisterService.assertHolidayLocations(user, existingLocs);
    const locationIds = input.locationIds === null ? null : [...new Set(input.locationIds)];
    await AttendanceRegisterService.assertHolidayLocations(user, locationIds);
    const newKey = groupKey.startsWith('legacy-') ? crypto.randomUUID() : groupKey;
    const dbType = input.type === 'company' ? 'company' : 'public';
    try {
      await transaction(async (conn) => {
        await txExecute(conn, `DELETE FROM holidays WHERE id IN (${existing.map(() => '?').join(',')})`, existing.map((r) => r.id));
        for (const loc of locationIds ?? [null]) {
          await txExecute(
            conn,
            `INSERT INTO holidays (name, holiday_date, holiday_type, description, location_id, location_scope, group_key, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [input.name.trim(), input.date, dbType, input.description?.trim() || null, loc, loc ?? 0, newKey, user.id],
          );
        }
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'ER_DUP_ENTRY') throw ApiError.conflict('Another holiday with this name and date already exists for a selected location.');
      throw err;
    }
    await recordAudit({ actorId: user.id, action: 'holiday.updated', entityType: 'holiday', before: existing, after: { ...input, groupKey: newKey }, ip });
    broadcastEvent('attendance:updated', { date: input.date, reason: 'holiday' });
    return { ok: true, groupKey: newKey };
  }

  static async deleteHoliday(user: AuthUser, groupKey: string, ip?: string) {
    const existing = await AttendanceRegisterService.groupRows(groupKey);
    if (existing.length === 0) throw ApiError.notFound('Holiday not found.');
    const existingLocs = existing.some((r) => r.location_id === null) ? null : existing.map((r) => Number(r.location_id));
    await AttendanceRegisterService.assertHolidayLocations(user, existingLocs);
    await transaction(async (conn) => {
      await txExecute(conn, `DELETE FROM holidays WHERE id IN (${existing.map(() => '?').join(',')})`, existing.map((r) => r.id));
    });
    await recordAudit({ actorId: user.id, action: 'holiday.deleted', entityType: 'holiday', before: existing, ip });
    broadcastEvent('attendance:updated', { reason: 'holiday' });
    return { ok: true };
  }

  static async holidayTemplate(): Promise<{ buffer: Buffer; filename: string }> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Holidays');
    ws.columns = [
      { header: 'Date (YYYY-MM-DD or DD-MM-YYYY)', key: 'date', width: 30 },
      { header: 'Holiday Name', key: 'name', width: 32 },
      { header: 'Type (Government / Company)', key: 'type', width: 28 },
      { header: 'Locations (ALL or codes e.g. SHI, BEL)', key: 'locations', width: 36 },
      { header: 'Description', key: 'description', width: 40 },
    ];
    ws.getRow(1).font = { bold: true };
    const y = today().slice(0, 4);
    ws.addRow({ date: `${y}-01-26`, name: 'Republic Day', type: 'Government', locations: 'ALL', description: 'National holiday' });
    ws.addRow({ date: `${y}-11-01`, name: 'Kannada Rajyotsava', type: 'Government', locations: 'SHI, DAV, BEL', description: 'State holiday' });
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: 'holiday-calendar-template.xlsx' };
  }

  /** Bulk holiday upload from .xlsx or .csv. Rows that fail validation are reported, others are saved. */
  static async importHolidays(user: AuthUser, buffer: Buffer, filename: string, ip?: string) {
    if (!canManageHolidays(user)) throw ApiError.forbidden('Only HR or a Super Admin can manage the holiday calendar.');
    const wb = new ExcelJS.Workbook();
    if (/\.csv$/i.test(filename)) {
      const { Readable } = await import('node:stream');
      await wb.csv.read(Readable.from(buffer));
    } else if (/\.xlsx$/i.test(filename)) {
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    } else {
      throw ApiError.badRequest('Upload an .xlsx or .csv file.');
    }
    const ws = wb.worksheets[0];
    if (!ws) throw ApiError.badRequest('The file has no worksheet.');
    const locations = await query<{ id: number; code: string }>('SELECT id, code FROM locations');
    const codeToId = new Map(locations.map((l) => [l.code.trim().toUpperCase(), Number(l.id)]));

    const parseDate = (v: ExcelJS.CellValue): string | null => {
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      const s = String(v ?? '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isValidIsoDate(s) ? s : null;
      const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
      if (m) {
        const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
        return isValidIsoDate(iso) ? iso : null;
      }
      return null;
    };

    let created = 0;
    const errors: { row: number; message: string }[] = [];
    const rowCount = ws.rowCount;
    if (rowCount > 501) throw ApiError.badRequest('Upload at most 500 holidays at a time.');
    for (let i = 2; i <= rowCount; i += 1) {
      const row = ws.getRow(i);
      const raw = [1, 2, 3, 4, 5].map((c) => row.getCell(c).value);
      if (raw.every((v) => v === null || v === undefined || String(v).trim() === '')) continue;
      const date = parseDate(raw[0]);
      const name = String(raw[1] ?? '').trim();
      const typeText = String(raw[2] ?? 'Government').trim().toLowerCase();
      const locText = String(raw[3] ?? 'ALL').trim();
      const description = String(raw[4] ?? '').trim() || null;
      if (!date) { errors.push({ row: i, message: 'Invalid date' }); continue; }
      if (name.length < 2) { errors.push({ row: i, message: 'Holiday name is required' }); continue; }
      let locationIds: number[] | null = null;
      if (locText && locText.toUpperCase() !== 'ALL') {
        const codes = locText.split(/[,;\s]+/).map((c) => c.trim().toUpperCase()).filter(Boolean);
        const unknown = codes.filter((c) => !codeToId.has(c));
        if (unknown.length) { errors.push({ row: i, message: `Unknown location code(s): ${unknown.join(', ')}` }); continue; }
        locationIds = codes.map((c) => codeToId.get(c)!);
      }
      try {
        await AttendanceRegisterService.createHoliday(
          user,
          { name, date, type: typeText.startsWith('comp') ? 'company' : 'government', description, locationIds },
          ip,
        );
        created += 1;
      } catch (err) {
        errors.push({ row: i, message: err instanceof Error ? err.message : 'Could not save' });
      }
    }
    return { ok: true, created, failed: errors.length, errors };
  }

  // ------------------------------------------------------------ monthly sheet
  /**
   * Classifies every day of a month for a set of employees from the same records the
   * register writes. Shared by the monthly sheet, its exports and payroll.
   */
  static async computeMonth(
    employees: { id: number; location_id: number | null; weekly_off_day: number | null; joining_date: string | null; exit_date?: string | null }[],
    month: string,
    opts: { untilToday: boolean },
  ) {
    const [y, m] = month.split('-').map(Number);
    const dates = datesInMonth(y, m);
    const start = dates[0];
    const end = dates[dates.length - 1];
    const cutoff = opts.untilToday ? today() : end;
    const ids = employees.map((e) => e.id);

    const [attRows, holRows, leaveRows] = ids.length
      ? await Promise.all([
          query<{ employee_id: number; d: string; status: string; holiday_work: number; half_day_session: HalfSession | null }>(
            `SELECT employee_id, DATE_FORMAT(work_date, '%Y-%m-%d') AS d, status, holiday_work, half_day_session FROM attendance
             WHERE work_date BETWEEN ? AND ? AND session_number = 1 AND employee_id IN (${ids.map(() => '?').join(',')})`,
            [start, end, ...ids],
          ),
          query<{ d: string; name: string; holiday_type: string; location_id: number | null }>(
            `SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS d, name, holiday_type, location_id FROM holidays
             WHERE holiday_date BETWEEN ? AND ? ORDER BY location_id IS NULL, id`,
            [start, end],
          ),
          query<{ employee_id: number; start_date: string; end_date: string; code: string }>(
            `SELECT lr.employee_id, DATE_FORMAT(lr.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(lr.end_date, '%Y-%m-%d') AS end_date, lt.code
             FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
             WHERE lr.status = 'approved' AND lr.start_date <= ? AND lr.end_date >= ?
               AND lr.employee_id IN (${ids.map(() => '?').join(',')})`,
            [end, start, ...ids],
          ).catch(() => [] as { employee_id: number; start_date: string; end_date: string; code: string }[]),
        ])
      : [[], [], []];

    const att = new Map<string, { status: RegisterStatus | null; session: HalfSession | null }>();
    for (const r of attRows) {
      const status = normalizeStatus(r.status, r.holiday_work);
      att.set(`${r.employee_id}|${r.d}`, { status, session: status === 'half_day' ? r.half_day_session : null });
    }
    const holidayFor = (locationId: number | null, d: string) =>
      holRows.find((h) => h.d === d && h.location_id !== null && Number(h.location_id) === locationId) ?? holRows.find((h) => h.d === d && h.location_id === null) ?? null;
    const leavesByEmp = new Map<number, { start: string; end: string; code: string }[]>();
    for (const l of leaveRows) {
      const list = leavesByEmp.get(Number(l.employee_id)) ?? [];
      list.push({ start: l.start_date, end: l.end_date, code: String(l.code) });
      leavesByEmp.set(Number(l.employee_id), list);
    }

    return employees.map((emp) => {
      const totals = {
        present: 0, holidayPresent: 0, morningHalf: 0, afternoonHalf: 0, absent: 0, leave: 0, onDuty: 0,
        weeklyOff: 0, holidays: 0, notMarked: 0, workingDays: 0, attendedDays: 0,
        unpaidHalfDays: 0, lwpDays: 0, preJoiningDays: 0, afterExitDays: 0,
      };
      const days: Record<number, { code: string; auto: boolean; holiday?: string }> = {};
      const joining = emp.joining_date ? String(emp.joining_date).slice(0, 10) : null;
      const offDay = emp.weekly_off_day === null || emp.weekly_off_day === undefined ? 0 : Number(emp.weekly_off_day);
      const leaves = leavesByEmp.get(emp.id) ?? [];

      dates.forEach((d, idx) => {
        const day = idx + 1;
        if (joining && d < joining) { days[day] = { code: '-', auto: true }; totals.preJoiningDays += 1; return; }
        if (emp.exit_date && d > emp.exit_date) { days[day] = { code: '-', auto: true }; totals.afterExitDays += 1; return; }
        const rec = att.get(`${emp.id}|${d}`);
        const hol = holidayFor(emp.location_id === null ? null : Number(emp.location_id), d);
        const isOff = new Date(`${d}T00:00:00Z`).getUTCDay() === offDay;
        const coveringLeave = leaves.find((l) => d >= l.start && d <= l.end) ?? null;
        if (!hol && !isOff && d <= cutoff) totals.workingDays += 1;

        if (rec?.status) {
          const s = rec.status;
          if (s === 'present') { totals.present += 1; days[day] = { code: 'P', auto: false }; }
          // Part of `present`, so payroll and the attended days count it; holidayPresent shows how many.
          else if (s === 'holiday_present') { totals.present += 1; totals.holidayPresent += 1; days[day] = { code: 'HP', auto: false, holiday: hol?.name }; }
          else if (s === 'half_day') {
            if (rec.session === 'afternoon') { totals.afternoonHalf += 1; days[day] = { code: 'AH', auto: false }; }
            else { totals.morningHalf += 1; days[day] = { code: 'MH', auto: false }; }
            if (!coveringLeave) totals.unpaidHalfDays += 1;
            else if (coveringLeave.code === 'LWP') totals.lwpDays += 0.5;
          } else if (s === 'absent') { totals.absent += 1; days[day] = { code: 'A', auto: false }; }
          else if (s === 'on_leave') {
            totals.leave += 1; days[day] = { code: 'L', auto: false };
            if (coveringLeave?.code === 'LWP') totals.lwpDays += 1;
          } else if (s === 'on_duty') { totals.onDuty += 1; days[day] = { code: 'OD', auto: false }; }
          else if (s === 'weekly_off') { totals.weeklyOff += 1; days[day] = { code: 'WO', auto: false }; }
          else if (s === 'holiday') { totals.holidays += 1; days[day] = { code: hol?.holiday_type === 'company' ? 'CH' : 'GH', auto: false, holiday: hol?.name }; }
          return;
        }
        if (hol) { totals.holidays += 1; days[day] = { code: hol.holiday_type === 'company' ? 'CH' : 'GH', auto: true, holiday: hol.name }; return; }
        if (isOff) { totals.weeklyOff += 1; days[day] = { code: 'WO', auto: true }; return; }
        if (d > cutoff) { days[day] = { code: '', auto: true }; return; }
        totals.notMarked += 1;
        days[day] = { code: '', auto: false };
      });
      totals.attendedDays = totals.present + totals.onDuty + 0.5 * (totals.morningHalf + totals.afternoonHalf);
      return { employeeId: emp.id, totals, days, daysInMonth: dates.length, dates };
    });
  }

  private static parseMonth(month?: string): string {
    return month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : today().slice(0, 7);
  }

  static async monthlyEmployees(user: AuthUser, f: RegisterFilters & { month: string }, paged: boolean) {
    const [y, m] = f.month.split('-').map(Number);
    const dates = datesInMonth(y, m);
    const scope = await employeeScope(user, f, { from: dates[0], to: dates[dates.length - 1] });
    const where = scope.where.join(' AND ');
    const countRow = await queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM employees e WHERE ${where}`, scope.params);
    const total = Number(countRow?.n ?? 0);
    const pageSize = paged ? (PAGE_SIZES.includes(Number(f.pageSize)) ? Number(f.pageSize) : 50) : 5000;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = paged ? Math.min(Math.max(1, Number(f.page) || 1), totalPages) : 1;
    const rows = await query<{
      id: number; employee_code: string; full_name: string; location_id: number | null; location_code: string | null;
      floor_name: string | null; section_name: string | null; department_name: string | null; designation_title: string | null;
      weekly_off_day: number | null; joining_date: string | null;
    }>(
      `SELECT e.id, e.employee_code, e.full_name, e.location_id, l.code AS location_code, mf.name AS floor_name,
              ms.name AS section_name, d.name AS department_name, dg.title AS designation_title, e.weekly_off_day,
              DATE_FORMAT(e.joining_date, '%Y-%m-%d') AS joining_date
       FROM employees e
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN mall_floors mf ON mf.id = e.floor_id
       LEFT JOIN mall_sections ms ON ms.id = e.section_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       WHERE ${where}
       ORDER BY e.full_name ASC, e.id ASC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      scope.params,
    );
    return { rows, total, page, pageSize, totalPages };
  }

  static async getMonthly(user: AuthUser, f: RegisterFilters & { month?: string }) {
    const month = AttendanceRegisterService.parseMonth(f.month);
    const { rows, total, page, pageSize, totalPages } = await AttendanceRegisterService.monthlyEmployees(user, { ...f, month }, true);
    const computed = await AttendanceRegisterService.computeMonth(
      rows.map((r) => ({ id: Number(r.id), location_id: r.location_id, weekly_off_day: r.weekly_off_day, joining_date: r.joining_date })),
      month,
      { untilToday: true },
    );
    const daysInMonth = computed[0]?.daysInMonth ?? datesInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7))).length;
    const dailyTotals = Array.from({ length: daysInMonth }, (_, i) => ({
      day: i + 1,
      date: `${month}-${String(i + 1).padStart(2, '0')}`,
      present: 0, half: 0, absent: 0, leave: 0, onDuty: 0,
    }));
    for (const c of computed) {
      for (const [dayStr, cell] of Object.entries(c.days)) {
        const t = dailyTotals[Number(dayStr) - 1];
        if (cell.code === 'P' || cell.code === 'HP') t.present += 1;
        else if (cell.code === 'MH' || cell.code === 'AH') t.half += 1;
        else if (cell.code === 'A') t.absent += 1;
        else if (cell.code === 'L') t.leave += 1;
        else if (cell.code === 'OD') t.onDuty += 1;
      }
    }
    const byId = new Map(computed.map((c) => [c.employeeId, c]));
    return {
      month,
      daysInMonth,
      canEdit: canEditAttendance(user),
      page, pageSize, total, totalPages,
      dailyTotals,
      rows: rows.map((r, idx) => {
        const c = byId.get(Number(r.id))!;
        const pct = c.totals.workingDays > 0 ? Math.min(100, Math.round((c.totals.attendedDays / c.totals.workingDays) * 1000) / 10) : null;
        return {
          sl: (page - 1) * pageSize + idx + 1,
          employeeId: Number(r.id),
          employeeCode: r.employee_code,
          fullName: r.full_name,
          locationCode: r.location_code ?? '—',
          floorName: r.floor_name ?? '—',
          sectionName: r.section_name ?? '—',
          departmentName: r.department_name ?? '—',
          designationTitle: r.designation_title ?? '—',
          days: c.days,
          totals: c.totals,
          attendancePct: pct,
        };
      }),
    };
  }

  static async exportMonthly(user: AuthUser, f: RegisterFilters & { month?: string }, format: 'xlsx' | 'pdf', ip?: string) {
    const month = AttendanceRegisterService.parseMonth(f.month);
    const { rows } = await AttendanceRegisterService.monthlyEmployees(user, { ...f, month }, false);
    const computed = await AttendanceRegisterService.computeMonth(
      rows.map((r) => ({ id: Number(r.id), location_id: r.location_id, weekly_off_day: r.weekly_off_day, joining_date: r.joining_date })),
      month,
      { untilToday: true },
    );
    const byId = new Map(computed.map((c) => [c.employeeId, c]));
    const days = computed[0]?.daysInMonth ?? datesInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7))).length;
    const dayHeaders = Array.from({ length: days }, (_, i) => String(i + 1));
    const totalHeaders = ['P', 'HP', 'MH', 'AH', 'A', 'L', 'OD', 'WO', 'Hol', 'NM', 'Attended', 'Working', '%'];
    const lines = rows.map((r) => {
      const c = byId.get(Number(r.id))!;
      const t = c.totals;
      const pct = t.workingDays > 0 ? `${Math.min(100, Math.round((t.attendedDays / t.workingDays) * 1000) / 10)}%` : '—';
      return {
        code: r.employee_code, name: r.full_name, loc: r.location_code ?? '', floor: r.floor_name ?? '', section: r.section_name ?? '',
        cells: dayHeaders.map((_, i) => c.days[i + 1]?.code ?? ''),
        totals: [t.present - t.holidayPresent, t.holidayPresent, t.morningHalf, t.afternoonHalf, t.absent, t.leave, t.onDuty, t.weeklyOff, t.holidays, t.notMarked, t.attendedDays, t.workingDays, pct],
      };
    });
    await recordAudit({ actorId: user.id, action: 'attendance.monthly_exported', entityType: 'attendance', after: { month, format, rows: rows.length }, ip });
    const filename = `BSC-monthly-attendance-${month}.${format}`;

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(`Attendance ${month}`);
      ws.addRow([`BSC Textiles — Monthly Attendance Sheet ${month}`]).font = { bold: true, size: 13 };
      ws.addRow(['P = Present, HP = Holiday Present, MH = Morning Half, AH = Afternoon Half, A = Absent, L = Leave, OD = On Duty, WO = Weekly Off, GH = Government Holiday, CH = Company Holiday, NM = Not Marked']);
      const header = ws.addRow(['Emp ID', 'Employee', 'Loc', 'Floor', 'Section', ...dayHeaders, ...totalHeaders]);
      header.font = { bold: true };
      header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      for (const l of lines) ws.addRow([l.code, l.name, l.loc, l.floor, l.section, ...l.cells, ...l.totals]);
      ws.getColumn(1).width = 12;
      ws.getColumn(2).width = 28;
      for (let c = 6; c < 6 + days; c += 1) ws.getColumn(c).width = 4.5;
      ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 3 }];
      return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    }

    const doc = new PDFDocument({ size: 'A3', layout: 'landscape', margin: 24 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
    const widths = [52, 120, 26, ...dayHeaders.map(() => 22), ...totalHeaders.map((h) => (h === 'Attended' || h === 'Working' ? 36 : 24))];
    const heads = ['Emp ID', 'Employee', 'Loc', ...dayHeaders, ...totalHeaders];
    const drawHeader = () => {
      doc.font('Helvetica-Bold').fontSize(12).text(`BSC Textiles — Monthly Attendance Sheet ${month}`, 24, 24);
      doc.font('Helvetica').fontSize(7).text('P Present · HP Holiday Present · MH Morning Half · AH Afternoon Half · A Absent · L Leave · OD On Duty · WO Weekly Off · GH Govt Holiday · CH Company Holiday · NM Not Marked', 24, 42);
      let x = 24;
      doc.font('Helvetica-Bold').fontSize(6.5);
      heads.forEach((h, i) => { doc.text(h, x + 1, 58, { width: widths[i] - 2, align: i < 2 ? 'left' : 'center' }); x += widths[i]; });
      doc.moveTo(24, 68).lineTo(x, 68).stroke();
      return 72;
    };
    let yPos = drawHeader();
    doc.font('Helvetica').fontSize(6.5);
    for (const l of lines) {
      if (yPos > doc.page.height - 36) { doc.addPage(); yPos = drawHeader(); doc.font('Helvetica').fontSize(6.5); }
      const values = [l.code, l.name.slice(0, 28), l.loc, ...l.cells, ...l.totals.map(String)];
      let x = 24;
      values.forEach((v, i) => { doc.text(String(v), x + 1, yPos, { width: widths[i] - 2, align: i < 2 ? 'left' : 'center', lineBreak: false }); x += widths[i]; });
      yPos += 11;
    }
    if (lines.length === 0) doc.text('No employees matched the selected filters.', 24, yPos);
    doc.end();
    return { buffer: await done, filename, contentType: 'application/pdf' };
  }

  /**
   * One line per employee for the salary of a month, in Excel. Counted like the monthly sheet and
   * payroll: weekly offs, holidays, paid leave and duty are paid; absences, unpaid leave, unpaid half
   * days and the days before joining or after leaving are not. People who left in the month are included.
   * The bank account is only there for those who may open the employee documents.
   */
  static async exportSalary(user: AuthUser, f: RegisterFilters & { month?: string }, ip?: string) {
    if (isEmployeeOnlyUser(user)) throw ApiError.forbidden('The salary sheet is for managers.');
    const month = AttendanceRegisterService.parseMonth(f.month);
    const [y, m] = month.split('-').map(Number);
    const dates = datesInMonth(y, m);
    const [start, end] = [dates[0], dates[dates.length - 1]];
    const scope = await employeeScope(user, f, { from: start, to: end });
    const where = scope.where.map((w) => (w === "e.status = 'active'" ? "(e.status = 'active' OR (e.status = 'inactive' AND e.exit_date >= ?))" : w));
    const withBank = user.permissions.includes('*') || user.permissions.includes('employees.manage');
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.employee_code, e.full_name, e.location_id, e.weekly_off_day, l.name AS store, d.name AS department, dg.title AS designation,
              DATE_FORMAT(e.joining_date, '%Y-%m-%d') AS joining_date, IF(e.status = 'inactive', DATE_FORMAT(e.exit_date, '%Y-%m-%d'), NULL) AS exit_date,
              b.bank_name, b.account_number, b.ifsc
       FROM employees e LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN employee_bank_details b ON b.employee_id = e.id
       WHERE ${where.join(' AND ')} ORDER BY l.name, d.name, e.full_name, e.id LIMIT 5000`,
      [start, ...scope.params]);
    const text = (v: unknown) => (v ? String(v) : '');
    const people = rows.map((r) => ({ id: Number(r.id), location_id: r.location_id as number | null, weekly_off_day: r.weekly_off_day as number | null, joining_date: r.joining_date as string | null, exit_date: r.exit_date as string | null }));
    const byId = new Map((await AttendanceRegisterService.computeMonth(people, month, { untilToday: true })).map((c) => [c.employeeId, c.totals]));

    const grace = Math.max(0, Number((await getSettings(['attendance_grace_minutes'])).attendance_grace_minutes ?? 15) || 15);
    const late = new Map<number, number>();
    if (people.length > 0) {
      const marks = await query<{ employee_id: number; arrival_time: string | null; check_in_at: string | null; shift_start_time: string | null }>(
        `SELECT employee_id, arrival_time, check_in_at, shift_start_time FROM attendance
         WHERE session_number = 1 AND work_date BETWEEN ? AND ? AND status NOT IN ('absent','leave','on_leave','weekly_off','holiday') AND employee_id IN (?)`,
        [start, end, people.map((p) => p.id)]);
      for (const a of marks) {
        const arrival = arrivalOf(a);
        if (arrival && parseMinutes(arrival, '10:00') - parseMinutes(a.shift_start_time, '10:00') > grace) late.set(Number(a.employee_id), (late.get(Number(a.employee_id)) ?? 0) + 1);
      }
    }
    await recordAudit({ actorId: user.id, action: 'attendance.salary_sheet_exported', entityType: 'attendance', after: { month, rows: rows.length, withBank }, ip });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(`Salary ${month}`);
    ws.addRow([`BSC Textiles: attendance for salary, ${start.split('-').reverse().join('-')} to ${end.split('-').reverse().join('-')}`]).font = { bold: true, size: 13 };
    ws.addRow([end >= today()
      ? 'The month is not over: the days still to come are counted as paid. Make this sheet again after the last day.'
      : 'Days to pay = days in the month minus absent, unpaid leave, half days without leave (0.5 each) and days before joining or after leaving.']);
    ws.addRow(['Not marked days are counted as paid. Mark them first, so the salary is right.']);
    const columns: [string, number][] = [
      ['Emp ID', 14], ['Employee', 28], ['Store', 16], ['Department', 24], ['Designation', 22], ['Joined', 12], ['Last day', 12],
      ['Days in month', 10], ['Present', 9], ['Half days', 9], ['On duty', 9], ['Leave', 9], ['Of that unpaid leave', 11], ['Weekly off', 9], ['Holidays', 9], ['Absent', 9], ['Late days', 9], ['Not marked', 9], ['Days to pay', 10],
      ...(withBank ? [['Bank', 22], ['Account number', 22], ['IFSC', 14]] as [string, number][] : []),
    ];
    const header = ws.addRow(columns.map(([title]) => title));
    header.font = { bold: true };
    header.alignment = { wrapText: true, vertical: 'middle' };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    columns.forEach(([, width], i) => { ws.getColumn(i + 1).width = width; });
    const payColumn = columns.findIndex(([title]) => title === 'Days to pay') + 1;
    for (const r of rows) {
      const t = byId.get(Number(r.id))!;
      const toPay = Math.max(0, dates.length - t.absent - 0.5 * t.unpaidHalfDays - t.lwpDays - t.preJoiningDays - t.afterExitDays);
      const row = ws.addRow([
        r.employee_code, r.full_name, text(r.store), text(r.department), text(r.designation), text(r.joining_date), text(r.exit_date),
        dates.length, t.present, t.morningHalf + t.afternoonHalf, t.onDuty, t.leave, t.lwpDays, t.weeklyOff, t.holidays, t.absent, late.get(Number(r.id)) ?? 0, t.notMarked, toPay,
        ...(withBank ? [text(r.bank_name), text(r.account_number), text(r.ifsc)] : []),
      ]);
      row.getCell(payColumn).font = { bold: true };
      if (t.notMarked > 0) row.getCell(payColumn - 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE68A' } };
    }
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: header.number }];
    ws.autoFilter = { from: { row: header.number, column: 1 }, to: { row: header.number + rows.length, column: columns.length } };
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `BSC-salary-attendance-${month}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }

  /** Exports daily attendance, shift timings, late status, and grooming compliance in Excel or PDF. */
  static async exportDaily(user: AuthUser, f: RegisterFilters, format: 'xlsx' | 'pdf', ip?: string) {
    const date = f.date && isValidIsoDate(f.date) ? f.date : today();
    const graceSetting = await getSettings(['attendance_grace_minutes']);
    const graceMinutes = Math.max(0, Number(graceSetting.attendance_grace_minutes ?? 15) || 15);
    const scope = await employeeScope(user, f, { from: date, to: date });
    const derived = registerDerivedSql(scope, date);
    const sf = statusFilterSql(f.status, f.attendanceType, f.lateOnly, graceMinutes);

    let rows = await query<RegisterRow>(
      `SELECT t.* FROM (${derived.sql}) t ${sf.clause} ORDER BY t.full_name ASC, t.employee_id ASC LIMIT 2000`,
      [...derived.params, ...sf.params],
    );

    const empIds = rows.map((r) => Number(r.employee_id));
    const [policies, savedGroom] = await Promise.all([
      loadGroomingPolicies(),
      loadSavedItems(empIds, date),
    ]);

    if (f.groomingStatus === 'pending') {
      rows = rows.filter((r) => !NOT_AT_WORK.has(String(r.eff_status)) && !computeCompliance(buildItems(applicableItems(policies, r), savedGroom.get(Number(r.employee_id)))).isCompliant);
    }
    await recordAudit({ actorId: user.id, action: 'attendance.daily_export', entityType: 'attendance', after: { date, format, rows: rows.length }, ip });

    const filename = `bsc-daily-attendance-${date}.${format}`;
    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(`Daily ${date}`);
      ws.addRow([`BSC Textiles — Daily Attendance & Grooming Report (${date})`]).font = { bold: true, size: 13 };
      const header = ws.addRow([
        'Emp ID', 'Employee', 'Loc', 'Department', 'Floor', 'Section', 'Designation', 'Gender', 'Shift',
        'Arrival', 'Late', 'Hairline', 'Grooming Items', 'Grooming Status',
        'Attendance Status', 'Marked By', 'Last Updated',
      ]);
      header.font = { bold: true };
      for (const r of rows) {
        const eff = r.eff_status as EffectiveStatus;
        const items = buildItems(applicableItems(policies, r), savedGroom.get(Number(r.employee_id)));
        const comp = computeCompliance(items);
        const hairlineItem = items.find((i) => i.key === 'hairline' || i.key === 'hair_tied');
        const hairlineStr = r.gender === 'female' ? (hairlineItem?.status ?? 'pending') : 'N/A';
        const itemSummary = items.map((i) => `${i.label}: ${i.status}`).join(', ');
        ws.addRow([
          r.employee_code,
          r.full_name,
          r.location_code ?? '—',
          r.department_name ?? '—',
          r.floor_name ?? 'Unassigned',
          r.section_name ?? 'General',
          r.designation_title ?? 'Staff',
          r.gender ?? 'Missing',
          r.shift_code,
          arrivalOf(r) ?? '—',
          !arrivalOf(r) || !WORKED.includes(eff) ? '—' : lateMinutesOf(r) > graceMinutes ? 'Late' : 'On Time',
          hairlineStr,
          itemSummary || '—',
          comp.label,
          statusLabel(eff, r.eff_session, r.holiday_type),
          r.marked_by_name ?? '—',
          r.marked_at ? String(r.marked_at) : '—',
        ]);
      }
      return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    }

    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 24 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
    doc.font('Helvetica-Bold').fontSize(12).text(`BSC Textiles — Daily Attendance & Grooming Report (${date})`, 24, 24);
    let y = 50;
    doc.font('Helvetica-Bold').fontSize(8).text('Emp ID | Name | Loc | Dept | Floor/Section | Gender | Shift | Arrival | Hairline | Grooming | Status', 24, y);
    y += 14;
    doc.font('Helvetica').fontSize(7.5);
    for (const r of rows) {
      if (y > doc.page.height - 30) { doc.addPage(); y = 30; }
      const items = buildItems(applicableItems(policies, r), savedGroom.get(Number(r.employee_id)));
      const comp = computeCompliance(items);
      const hairlineItem = items.find((i) => i.key === 'hairline' || i.key === 'hair_tied');
      const hairlineStr = r.gender === 'female' ? (hairlineItem?.status ?? 'pending') : 'N/A';
      const line = `${r.employee_code} | ${r.full_name} | ${r.location_code ?? '—'} | ${r.department_name ?? '—'} | ${r.floor_name ?? 'Unassigned'}/${r.section_name ?? 'General'} | ${r.gender ?? 'Missing'} | ${r.shift_code} | ${arrivalOf(r) ?? '—'} | ${hairlineStr} | ${comp.label} | ${statusLabel(r.eff_status as EffectiveStatus, r.eff_session, r.holiday_type)}`;
      doc.text(line, 24, y, { width: doc.page.width - 48, lineBreak: false });
      y += 11;
    }
    doc.end();
    return { buffer: await done, filename, contentType: 'application/pdf' };
  }

  /**
   * Automatically saves a single grooming checklist checkbox toggle in a transaction,
   * recalculates selected/applicable/N/A counts, logs an audit entry, and broadcasts live sync.
   */
  static async toggleGroomingItem(
    user: AuthUser,
    input: {
      employeeId: number;
      date: string;
      itemKey: string;
      itemLabel?: string;
      status: 'completed' | 'pending' | 'not_applicable';
      remarks?: string | null;
    },
    ip?: string,
  ) {
    return GroomingService.setItem(user, { ...input, source: 'attendance' }, ip);
  }
}
