import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { isBiller } from '../lib/billing.js';
import { dayBounds, formatDateDDMMYYYY, formatDateTime24, formatTime24, localDate, parseUtc } from '../lib/dates.js';
import { readAnswer } from '../lib/checklistAnswers.js';
import { sopAppliesSql } from '../lib/sopAudience.js';
import { ApiError } from '../lib/http.js';
import { pdfReport, type Cell, type TimelineEntry, type Tone } from '../lib/pdfReport.js';
import {
  allowedLocationIds,
  assertLocationAccess,
  assertReportAccess,
  reportScope,
  storeManagerIds,
} from '../lib/scope.js';
import { NotificationService } from './NotificationService.js';
import type { AuthUser } from './AuthService.js';

export type EodStatus = 'draft' | 'submitted' | 'under_review' | 'approved' | 'rejected' | 'revision_requested';

/**
 * Tasks that belong to one business day: still open and already started, due that day, or finished that day.
 * Daily tasks without a deadline (billers) belong to their own day only.
 * Takes the table prefix; the values are the date three times and then the day's start and end.
 */
export const tasksOfDaySql = (t = '') => `${t}archived_at IS NULL AND ${t}status <> 'cancelled'
  AND (${t}due_date = ? OR (COALESCE(${t}start_date, ${t}due_date, DATE(${t}created_at)) <= ? AND ${t}status <> 'completed'
      AND (${t}due_date IS NOT NULL OR ${t}generated_key IS NULL OR ${t}start_date = ?))
    OR (${t}completed_at >= ? AND ${t}completed_at < ?))`;
export const tasksOfDayParams = (date: string) => { const day = dayBounds(date); return [date, date, date, day.start, day.end]; };

/** What a day counts as in the reports. Each person is counted once: a half day is not also a present day. */
export type Mark = 'present' | 'half' | 'absent' | 'leave' | 'off' | 'notMarked';
const MARKS: Record<string, Mark> = { absent: 'absent', half_day: 'half', leave: 'leave', on_leave: 'leave', weekly_off: 'off', holiday: 'off' };
export const markOf = (status: string | null): Mark => (status ? MARKS[status] ?? 'present' : 'notMarked');
export const AWAY: [Mark, string][] = [['absent', 'Absent'], ['leave', 'Leave'], ['half', 'Half day'], ['off', 'Weekly off or holiday']];
const ALL_MARKS: [Mark, string, Tone][] = [
  ['present', 'Present', 'good'], ['half', 'Half day', 'warn'], ['absent', 'Absent', 'bad'], ['leave', 'Leave', 'info'], ['off', 'Weekly off or holiday', 'quiet'], ['notMarked', 'Not marked', 'none'],
];

type WorkKind = 'SOP' | 'Checklist' | 'Task' | 'Stock';
/** Something that was finished on the day; `at` is the local time, null when it was written down on another day. */
interface Work { at: string | null; kind: WorkKind; title: string; person: string | null }
const WORK_TONE: Record<WorkKind, Tone> = { SOP: 'good', Checklist: 'info', Task: 'warn', Stock: 'quiet' };

/** Up to six names; of more people the number and the first five. */
const someNames = (names: string[]) => (names.length > 6 ? `${names.length} people: ${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', '));

/** The day in parts, in order of time. The same work done by several people is one line with their names. */
export function dayInParts(work: Work[]): { part: string; entries: TimelineEntry[] }[] {
  const partOf = (at: string | null) => (!at ? 'Time not known' : at < '12:00' ? 'Morning' : at < '16:00' ? 'Afternoon' : 'Evening');
  const parts = new Map<string, Map<string, { first: Work; people: string[] }>>();
  for (const w of [...work].sort((a, b) => (a.at ?? '99').localeCompare(b.at ?? '99'))) {
    const part = partOf(w.at);
    if (!parts.has(part)) parts.set(part, new Map());
    const lines = parts.get(part)!;
    const key = `${w.kind}|${w.title}`;
    const found = lines.get(key) ?? { first: w, people: [] };
    if (w.person && !found.people.includes(w.person)) found.people.push(w.person);
    lines.set(key, found);
  }
  return [...parts].map(([part, lines]) => ({
    part,
    entries: [...lines.values()].map(({ first, people }) => ({
      time: first.at ?? '-', kind: first.kind, tone: WORK_TONE[first.kind], title: first.title,
      people: someNames(people),
    })),
  }));
}

interface EodPlace { location_id: unknown; department_id: unknown; section_id: unknown; supervisor_id: unknown }
interface EodHead { employee_id: number; location_id: number; scope_type: string; department_id: number | null; section_id: number | null }
const EOD_HEADS = "SELECT employee_id, location_id, scope_type, department_id, section_id FROM supervisor_assignments WHERE is_active = 1 AND scope_type IN ('department','section')";
/** Whether this head looks after exactly the unit of the report. */
const headsUnit = (h: EodHead, r: EodPlace) => Number(h.location_id) === Number(r.location_id)
  && (r.section_id ? h.scope_type === 'section' && Number(h.section_id) === Number(r.section_id) : h.scope_type === 'department' && Number(h.department_id) === Number(r.department_id));

/**
 * Who may check a report: the managers of the store, and for the report of a section also the heads of
 * its department. Nobody below them checks the report of a unit they head themselves, alone or with others.
 */
function mayReviewEod(user: AuthUser, r: EodPlace, own: EodHead[]): boolean {
  const perms = user.permissions ?? [];
  const level = user.roleLevel ?? 0;
  if (level < 45 && (Number(r.supervisor_id) === user.id || own.some((h) => headsUnit(h, r)))) return false;
  return user.roleSlug === 'super_admin' || perms.includes('*') || perms.includes('reports.review') || level >= 45
    || ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager'].includes(user.roleSlug)
    || (Boolean(r.section_id) && own.some((h) => h.scope_type === 'department' && Number(h.location_id) === Number(r.location_id) && Number(h.department_id) === Number(r.department_id)));
}

export class DepartmentEodService {
  /**
   * Collects actual saved operational figures across Attendance, Stock, SOP, Tasks,
   * Issues, and Queries without fabricating missing values.
   */
  static async collectData(
    user: AuthUser,
    input: { businessDate: string; locationId: number; departmentId: number; sectionId?: number | null },
  ) {
    await assertReportAccess(user, input);
    const day = dayBounds(input.businessDate);
    const section = input.sectionId ?? null;

    const [locRow, deptRow, secRow, supRow] = await Promise.all([
      queryOne<{ name: string; code: string }>('SELECT name, code FROM locations WHERE id = ?', [input.locationId]),
      queryOne<{ name: string; floor_id: number | null }>('SELECT name, floor_id FROM departments WHERE id = ?', [input.departmentId]),
      input.sectionId ? queryOne<{ name: string; floor_id: number | null }>('SELECT name, floor_id FROM mall_sections WHERE id = ?', [input.sectionId]) : Promise.resolve(null),
      queryOne<{ full_name: string }>('SELECT full_name FROM employees WHERE id = ?', [user.id]),
    ]);
    if (!locRow || !deptRow) throw ApiError.notFound('Store or department not found.');

    const floorId = secRow?.floor_id ?? deptRow.floor_id ?? null;
    const floorRow = floorId ? await queryOne<{ name: string }>('SELECT name FROM mall_floors WHERE id = ?', [floorId]) : null;

    // B. Attendance
    const attParams: unknown[] = [input.businessDate, input.locationId, input.departmentId];
    let secClause = '';
    if (input.sectionId) {
      secClause = 'AND e.section_id = ?';
      attParams.push(input.sectionId);
    }
    const staff = await query<{ id: number; full_name: string; designation: string | null; status: string | null; arrival_time: string | null; check_in_at: string | null; check_out_at: string | null }>(
      `SELECT e.id, e.full_name, g.title AS designation, a.status, a.arrival_time, a.check_in_at,
              -- The last time out, and only when nobody is still inside after a break.
              (SELECT IF(SUM(x.check_in_at IS NOT NULL AND x.check_out_at IS NULL) > 0, NULL, MAX(x.check_out_at)) FROM attendance x WHERE x.employee_id = e.id AND x.work_date = a.work_date) AS check_out_at
       FROM employees e
       LEFT JOIN designations g ON g.id = e.designation_id
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE e.status = 'active' AND e.location_id = ? AND e.department_id = ? ${secClause}
       ORDER BY e.full_name`,
      attParams,
    );
    const clock = (value: string | null) => (value ? formatTime24(value).slice(0, 5) : null);
    const people = staff.map((r) => ({ name: r.full_name, mark: markOf(r.status) }));
    const count = (mark: Mark) => people.filter((p) => p.mark === mark).length;
    const attendance = {
      totalStaff: people.length,
      present: count('present'),
      absent: count('absent'),
      halfDay: count('half'),
      leave: count('leave'),
      weeklyOff: count('off'),
      notMarked: count('notMarked'),
      /** Everybody who was not there the whole day, by name. */
      away: people.filter((p) => p.mark !== 'present'),
    };

    // C. Stock (distinguishes unsubmitted from zero!)
    const stockRow = await queryOne<Record<string, unknown>>(
      `SELECT COUNT(*) AS row_count,
              SUM(opening_stock_balance) AS opening,
              SUM(inward_qty) AS inward,
              SUM(cartons_received) AS cartons_received,
              SUM(cartons_opened) AS cartons_opened,
              SUM(items_opened_from_cartons) AS pieces_opened,
              SUM(outward_qty) AS outward,
              SUM(damaged_qty) AS damaged,
              SUM(closing_stock) AS closing
       FROM department_stock_daily
       WHERE stock_date = ? AND location_id = ? AND department_id = ?
         AND (? IS NULL OR section_id = ?)`,
      [input.businessDate, input.locationId, input.departmentId, input.sectionId ?? null, input.sectionId ?? null],
    );
    const hasStockRecord = Number(stockRow?.row_count ?? 0) > 0;
    const stock = {
      /** Billing counters have no stock; the report leaves that part out. */
      applies: !(user.biller || isBiller('department_head', [String(deptRow.name)])),
      hasRecord: hasStockRecord,
      openingBalance: hasStockRecord ? Number(stockRow?.opening ?? 0) : null,
      inwardQty: hasStockRecord ? Number(stockRow?.inward ?? 0) : null,
      cartonsReceived: hasStockRecord ? Number(stockRow?.cartons_received ?? 0) : null,
      cartonsOpened: hasStockRecord ? Number(stockRow?.cartons_opened ?? 0) : null,
      piecesOpened: hasStockRecord ? Number(stockRow?.pieces_opened ?? 0) : null,
      outwardQty: hasStockRecord ? Number(stockRow?.outward ?? 0) : null,
      damagedQty: hasStockRecord ? Number(stockRow?.damaged ?? 0) : null,
      closingStock: hasStockRecord ? Number(stockRow?.closing ?? 0) : null,
    };

    // D. SOP Report
    const sopRow = await queryOne<Record<string, unknown>>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN status = 'not_completed' THEN 1 ELSE 0 END) AS not_completed,
              SUM(CASE WHEN status = 'not_applicable' THEN 1 ELSE 0 END) AS not_applicable,
              SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending
       FROM role_sop_submissions
       WHERE sop_date = ? AND location_id = ? AND department_id = ?`,
      [input.businessDate, input.locationId, input.departmentId],
    );
    const daySops = await query<Record<string, unknown>>(
      `SELECT s.id, s.employee_id, t.title, s.status, s.completed_at, e.full_name AS person
       FROM role_sop_submissions s
       JOIN role_sop_templates t ON t.id = s.template_id
       JOIN employees e ON e.id = s.employee_id
       WHERE s.sop_date = ? AND s.location_id = ? AND s.department_id = ?
       ORDER BY e.full_name, t.title`,
      [input.businessDate, input.locationId, input.departmentId],
    );
    const openSops = daySops.filter((x) => x.status === 'pending' || x.status === 'not_completed').slice(0, 50);
    const sopTotal = Number(sopRow?.total ?? 0);
    const sopCompleted = Number(sopRow?.completed ?? 0);
    const sopNa = Number(sopRow?.not_applicable ?? 0);
    const sopApp = sopTotal - sopNa;
    const sop = {
      hasSubmissions: sopTotal > 0,
      total: sopTotal,
      completed: sopCompleted,
      notCompleted: Number(sopRow?.not_completed ?? 0),
      notApplicable: sopNa,
      pending: Number(sopRow?.pending ?? 0),
      completionPercent: sopApp > 0 ? Math.round((sopCompleted / sopApp) * 1000) / 10 : sopTotal > 0 ? 100 : 0,
      open: openSops.map((x) => ({ id: Number(x.id), title: String(x.title), status: String(x.status), person: String(x.person) })),
    };

    // E. Task Report
    const taskRow = await queryOne<Record<string, unknown>>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN status IN ('assigned','accepted','acknowledged','in_progress','on_hold','pending','pending_approval') THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN status = 'overdue' OR (status NOT IN ('completed','pending_approval','cancelled') AND due_date < ?) THEN 1 ELSE 0 END) AS overdue,
              SUM(CASE WHEN status NOT IN ('completed','cancelled') AND start_date < ? THEN 1 ELSE 0 END) AS carried_forward
       FROM tasks
       WHERE ${tasksOfDaySql()} AND location_id = ? AND department_id = ?`,
      [input.businessDate, input.businessDate, ...tasksOfDayParams(input.businessDate), input.locationId, input.departmentId],
    );
    const taskList = await query<Record<string, unknown>>(
      `SELECT t.id, t.title, t.status, t.completed_at, DATE_FORMAT(t.due_date, '%Y-%m-%d') AS due,
              (SELECT GROUP_CONCAT(a.full_name ORDER BY a.full_name SEPARATOR ', ') FROM task_assignments ta JOIN employees a ON a.id = ta.employee_id WHERE ta.task_id = t.id) AS people
       FROM tasks t
       WHERE ${tasksOfDaySql('t.')} AND t.location_id = ? AND t.department_id = ?
       ORDER BY t.status = 'completed', t.due_date, t.id LIMIT 200`,
      [...tasksOfDayParams(input.businessDate), input.locationId, input.departmentId],
    );
    const tasks = {
      total: Number(taskRow?.total ?? 0),
      completed: Number(taskRow?.completed ?? 0),
      pending: Number(taskRow?.pending ?? 0),
      overdue: Number(taskRow?.overdue ?? 0),
      carriedForward: Number(taskRow?.carried_forward ?? 0),
      items: taskList.map((t) => ({ id: Number(t.id), title: String(t.title), status: String(t.status), due: t.due ? String(t.due) : null, doneAt: t.completed_at ? String(t.completed_at) : null, people: t.people ? String(t.people) : null })),
    };

    // What was finished during the day, by whom and when.
    const at = (value: unknown) => {
      const date = parseUtc(value as string | null);
      return date && localDate(date) === input.businessDate ? formatTime24(date).slice(0, 5) : null;
    };
    const [checks, moves, finished] = await Promise.all([
      query<{ title: string; answer_type: string; answer: string | null; marked_at: string; person: string | null }>(
        `SELECT i.title, i.answer_type, m.answer, m.marked_at, e.full_name AS person
         FROM section_checklist_marks m JOIN section_checklist_items i ON i.id = m.item_id
         LEFT JOIN mall_sections s ON s.id = i.section_id LEFT JOIN employees e ON e.id = m.marked_by
         WHERE m.work_date = ? AND m.done = 1 AND i.location_id = ? AND COALESCE(i.department_id, s.department_id) = ? AND (? IS NULL OR i.section_id = ?)`,
        [input.businessDate, input.locationId, input.departmentId, section, section]),
      // An entry that was corrected later is left to the totals.
      query<{ tx_type: string; quantity: string; cartons_count: number | null; unit: string | null; reference_no: string | null; tx_timestamp: string; person: string | null }>(
        `SELECT x.tx_type, x.quantity, x.cartons_count, x.unit, x.reference_no, x.tx_timestamp, e.full_name AS person
         FROM department_stock_transactions x LEFT JOIN employees e ON e.id = x.created_by
         WHERE x.stock_date = ? AND x.location_id = ? AND x.department_id = ? AND (? IS NULL OR x.section_id = ?)
           AND x.tx_type IN ('inward','opened','outward','damaged') AND x.is_correction = 0
           AND NOT EXISTS (SELECT 1 FROM department_stock_transactions c WHERE c.correction_of_tx_id = x.id)`,
        [input.businessDate, input.locationId, input.departmentId, section, section]),
      query<{ employee_id: number; n: number }>(
        `SELECT ta.employee_id, COUNT(DISTINCT t.id) AS n FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id
         WHERE ${tasksOfDaySql('t.')} AND t.status = 'completed' AND t.location_id = ? AND t.department_id = ? GROUP BY ta.employee_id`,
        [...tasksOfDayParams(input.businessDate), input.locationId, input.departmentId]),
    ]);
    const moved = (m: (typeof moves)[number]) => {
      const cartons = Number(m.cartons_count ?? 0);
      const parcels = cartons > 0 ? `${cartons} carton${cartons === 1 ? '' : 's'}` : '';
      const pieces = Number(m.quantity) > 0 ? `${Number(m.quantity)} ${m.unit ?? 'pieces'}` : '';
      const label = ({ inward: 'Stock received', opened: 'Stock opened', outward: 'Stock sent out', damaged: 'Damaged stock noted' } as Record<string, string>)[m.tx_type];
      return `${label}: ${[pieces, parcels, m.tx_type === 'opened' && m.reference_no && `invoice ${m.reference_no}`].filter(Boolean).join(', ') || 'no quantity'}`;
    };
    const work: Work[] = [
      ...daySops.filter((x) => x.status === 'completed').map((x) => ({ at: at(x.completed_at), kind: 'SOP' as const, title: String(x.title), person: String(x.person) })),
      ...checks.map((x) => ({ at: at(x.marked_at), kind: 'Checklist' as const, title: ['done', 'yesno', 'progress'].includes(x.answer_type) || !x.answer ? x.title : `${x.title}: ${readAnswer(x.answer_type, true, x.answer).label}`, person: x.person })),
      ...tasks.items.filter((x) => x.status === 'completed' && at(x.doneAt)).map((x) => ({ at: at(x.doneAt), kind: 'Task' as const, title: x.title, person: x.people })),
      ...moves.map((x) => ({ at: at(x.tx_timestamp), kind: 'Stock' as const, title: moved(x), person: x.person })),
    ];
    const tasksDone = new Map(finished.map((x) => [Number(x.employee_id), Number(x.n)]));
    const staffDay = staff.map((r) => {
      const own = daySops.filter((x) => Number(x.employee_id) === Number(r.id) && x.status !== 'not_applicable');
      return {
        name: r.full_name, designation: r.designation, mark: markOf(r.status), late: r.status === 'late',
        in: r.arrival_time ? String(r.arrival_time).slice(0, 5) : clock(r.check_in_at), out: clock(r.check_out_at),
        sops: own.length, sopsDone: own.filter((x) => x.status === 'completed').length, tasksDone: tasksDone.get(Number(r.id)) ?? 0,
      };
    });

    // F. Issues
    const issRow = await queryOne<Record<string, unknown>>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS new_today,
              SUM(CASE WHEN status IN ('resolved','closed') AND COALESCE(resolved_at, updated_at) >= ? AND COALESCE(resolved_at, updated_at) < ? THEN 1 ELSE 0 END) AS resolved_today,
              SUM(CASE WHEN status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS open_cnt,
              SUM(CASE WHEN priority = 'critical' AND status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS critical_cnt
       FROM issues
       WHERE location_id = ? AND department_id = ? AND (? IS NULL OR section_id IS NULL OR section_id = ?)`,
      [day.start, day.end, day.start, day.end, input.locationId, input.departmentId, section, section],
    );
    // What is still open, or was raised that day, named in the report and not only counted.
    const listed = (table: 'issues' | 'department_queries', no: string, title: string, by: string) => query<Record<string, unknown>>(
      `SELECT x.${no} AS no, x.${title} AS title, x.status, e.full_name AS raised_by
       FROM ${table} x JOIN employees e ON e.id = x.${by}
       WHERE x.location_id = ? AND x.department_id = ? AND (? IS NULL OR x.section_id IS NULL OR x.section_id = ?)
         AND (x.status NOT IN ('resolved','closed') OR (x.created_at >= ? AND x.created_at < ?))
       ORDER BY x.created_at DESC LIMIT 20`,
      [input.locationId, input.departmentId, section, section, day.start, day.end],
    ).then((rows) => rows.map((row) => ({ no: String(row.no), title: String(row.title), status: String(row.status), raisedBy: String(row.raised_by) })));
    const [issueList, queryList] = await Promise.all([
      listed('issues', 'issue_no', 'title', 'reporter_id'), listed('department_queries', 'query_no', 'subject', 'raised_by'),
    ]);
    const issues = {
      total: Number(issRow?.total ?? 0),
      newIssues: Number(issRow?.new_today ?? 0),
      resolvedIssues: Number(issRow?.resolved_today ?? 0),
      openIssues: Number(issRow?.open_cnt ?? 0),
      criticalIssues: Number(issRow?.critical_cnt ?? 0),
      items: issueList,
    };

    // G. Queries
    const qryRow = await queryOne<Record<string, unknown>>(
      `SELECT SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS new_today,
              SUM(CASE WHEN status = 'answered' THEN 1 ELSE 0 END) AS answered_cnt,
              SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS pending_cnt
       FROM department_queries
       WHERE location_id = ? AND department_id = ? AND (? IS NULL OR section_id IS NULL OR section_id = ?)`,
      [day.start, day.end, input.locationId, input.departmentId, section, section],
    );
    const queries = {
      newQueries: Number(qryRow?.new_today ?? 0),
      answeredQueries: Number(qryRow?.answered_cnt ?? 0),
      pendingQueries: Number(qryRow?.pending_cnt ?? 0),
      items: queryList,
    };

    const warnings: string[] = [];
    if (attendance.totalStaff > 0 && attendance.notMarked > 0) {
      warnings.push(`${attendance.notMarked} staff member(s) have attendance not marked.`);
    }
    // Stock is entered when there is something to enter; a day without it is complete.
    if (!sop.hasSubmissions && await this.hasSops(input)) {
      warnings.push('No role-wise SOP submissions recorded for this date.');
    } else if (sop.pending > 0 || sop.notCompleted > 0) {
      warnings.push(`${sop.pending + sop.notCompleted} SOP item(s) are pending or not completed.`);
    }

    return {
      departmentInfo: {
        storeName: locRow.name,
        storeCode: locRow.code,
        businessDate: input.businessDate,
        floorId,
        floorName: floorRow?.name ?? 'All Floors',
        departmentId: input.departmentId,
        departmentName: deptRow.name,
        sectionId: input.sectionId ?? null,
        sectionName: secRow?.name ?? 'All Sections',
        supervisorId: user.id,
        supervisorName: supRow?.full_name ?? user.fullName,
      },
      attendance: { ...attendance, staff: staffDay },
      stock,
      sop,
      tasks,
      work,
      issues,
      queries,
      validation: {
        isValid: warnings.length === 0,
        warnings,
      },
    };
  }

  /** Whether anybody who signs in for this department has daily SOPs at all. */
  private static async hasSops(input: { locationId: number; departmentId: number }): Promise<boolean> {
    const row = await queryOne<{ id: number }>(
      `SELECT e.id FROM employees e JOIN role_sop_templates t ON t.is_active = 1
       WHERE e.status = 'active' AND e.app_access = 1 AND e.location_id = ? AND e.department_id = ? AND ${sopAppliesSql()} LIMIT 1`, [input.locationId, input.departmentId]);
    return Boolean(row);
  }

  static async generateDraft(
    user: AuthUser,
    input: {
      businessDate: string;
      locationId: number;
      departmentId: number;
      sectionId?: number | null;
      supervisorRemarks?: string | null;
    },
    ip?: string,
  ) {
    const collected = await this.collectData(user, input);
    const existing = await queryOne<{ id: number; is_locked: number; eod_no: string; revision_no: number }>(
      `SELECT id, is_locked, eod_no, revision_no FROM department_eod_reports
       WHERE business_date = ? AND location_id = ? AND department_id = ? AND IFNULL(section_id, 0) = IFNULL(?, 0)`,
      [input.businessDate, input.locationId, input.departmentId, input.sectionId ?? null],
    );
    if (existing && existing.is_locked) {
      throw ApiError.conflict('This EOD report is locked after submission. Request a revision to edit.');
    }

    const eodNo = existing?.eod_no ?? `EOD-${input.businessDate.replace(/-/g, '')}-${input.locationId}-${input.departmentId}${input.sectionId ? `-S${input.sectionId}` : ''}`;
    let eodId = existing?.id;

    if (existing) {
      await execute(
        `UPDATE department_eod_reports
         SET snapshot_json = ?, supervisor_remarks = COALESCE(?, supervisor_remarks),
             validation_warnings_json = ?, supervisor_id = ?
         WHERE id = ?`,
        [
          JSON.stringify(collected),
          input.supervisorRemarks ?? null,
          JSON.stringify(collected.validation.warnings),
          user.id,
          existing.id,
        ],
      );
    } else {
      const res = await execute(
        `INSERT INTO department_eod_reports
         (eod_no, business_date, location_id, floor_id, department_id, section_id, supervisor_id,
          status, snapshot_json, supervisor_remarks, validation_warnings_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
        [
          eodNo,
          input.businessDate,
          input.locationId,
          collected.departmentInfo.floorId,
          input.departmentId,
          input.sectionId ?? null,
          user.id,
          JSON.stringify(collected),
          input.supervisorRemarks ?? null,
          JSON.stringify(collected.validation.warnings),
        ],
      );
      eodId = res.insertId;
    }

    await recordAudit({
      actorId: user.id,
      action: 'department_eod.draft_generated',
      entityType: 'department_eod_report',
      entityId: eodId,
      after: { eodNo, businessDate: input.businessDate },
      ip,
    });

    return { id: eodId, eodNo, data: collected };
  }

  static async submitEod(
    user: AuthUser,
    eodId: number,
    input: { supervisorRemarks: string; exceptionReason?: string | null },
    ip?: string,
  ) {
    const row = await queryOne<Record<string, unknown>>('SELECT * FROM department_eod_reports WHERE id = ?', [eodId]);
    if (!row) throw ApiError.notFound('EOD report not found.');
    if (row.is_locked) throw ApiError.conflict('EOD report is already submitted and locked.');

    const fresh = await this.collectData(user, {
      businessDate: String(row.business_date).slice(0, 10),
      locationId: Number(row.location_id),
      departmentId: Number(row.department_id),
      sectionId: row.section_id ? Number(row.section_id) : null,
    });

    if (!fresh.validation.isValid && !input.exceptionReason?.trim()) {
      throw ApiError.badRequest(`EOD validation failed: ${fresh.validation.warnings.join(' ')} Provide an exception reason to submit.`);
    }

    await transaction(async (conn) => {
      await conn.execute(
        `UPDATE department_eod_reports
         SET status = 'submitted', is_locked = 1, snapshot_json = ?, supervisor_remarks = ?,
             exception_reason = ?, validation_warnings_json = ?, submitted_at = NOW(3)
         WHERE id = ?`,
        [
          JSON.stringify(fresh),
          input.supervisorRemarks.trim(),
          input.exceptionReason?.trim() || null,
          JSON.stringify(fresh.validation.warnings),
          eodId,
        ],
      );
      await conn.execute(
        `INSERT INTO department_eod_revisions (eod_id, revision_no, actor_id, action, snapshot_json, supervisor_remarks, reason)
         VALUES (?, ?, ?, 'submitted', ?, ?, ?)`,
        [eodId, Number(row.revision_no), user.id, JSON.stringify(fresh), input.supervisorRemarks.trim(), input.exceptionReason ?? null],
      );
    });

    await recordAudit({
      actorId: user.id,
      action: 'department_eod.submitted',
      entityType: 'department_eod_report',
      entityId: eodId,
      after: { remarks: input.supervisorRemarks, exceptionReason: input.exceptionReason },
      ip,
    });
    const info = fresh.departmentInfo;
    await NotificationService.notify({
      // The report of a section also goes to the heads of its department.
      employeeIds: [...new Set([...(await storeManagerIds(Number(row.location_id))), ...(!row.section_id ? [] : (await query<{ employee_id: number }>(
        "SELECT employee_id FROM supervisor_assignments WHERE is_active = 1 AND scope_type = 'department' AND location_id = ? AND department_id = ?", [Number(row.location_id), Number(row.department_id)])).map((h) => Number(h.employee_id)))])].filter((id) => id !== user.id),
      type: 'department_eod',
      title: `EOD report: ${info.departmentName}`,
      body: `${info.supervisorName} submitted the report for ${info.businessDate}. Please review it.`,
      link: '/department-eod?tab=history',
      actorId: user.id,
    });
    return { ok: true, status: 'submitted' };
  }

  static async reviewEod(
    user: AuthUser,
    eodId: number,
    input: { status: 'under_review' | 'approved' | 'rejected' | 'revision_requested'; note?: string | null },
    ip?: string,
  ) {
    const row = await queryOne<Record<string, unknown>>('SELECT * FROM department_eod_reports WHERE id = ?', [eodId]);
    if (!row) throw ApiError.notFound('EOD report not found.');
    await assertReportAccess(user, { locationId: Number(row.location_id), departmentId: Number(row.department_id) });
    const heads = await query<EodHead>(`${EOD_HEADS} AND location_id = ?`, [Number(row.location_id)]);
    const eod = row as unknown as EodPlace;
    if (!mayReviewEod(user, eod, heads.filter((h) => Number(h.employee_id) === user.id))) {
      throw ApiError.forbidden('The next role checks this report, not the heads who made it.');
    }
    const unitHeads = heads.filter((h) => headsUnit(h, eod)).map((h) => Number(h.employee_id));

    const unlock = input.status === 'revision_requested';
    const nextRev = unlock ? Number(row.revision_no) + 1 : Number(row.revision_no);

    await transaction(async (conn) => {
      await conn.execute(
        `UPDATE department_eod_reports
         SET status = ?, is_locked = ?, revision_no = ?, reviewed_by = ?, reviewed_at = NOW(3), review_note = ?
         WHERE id = ?`,
        [input.status, unlock ? 0 : 1, nextRev, user.id, input.note ?? null, eodId],
      );
      await conn.execute(
        `INSERT INTO department_eod_revisions (eod_id, revision_no, actor_id, action, snapshot_json, supervisor_remarks, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [eodId, Number(row.revision_no), user.id, input.status, String(row.snapshot_json), row.supervisor_remarks ? String(row.supervisor_remarks) : null, input.note ?? null],
      );
    });

    await recordAudit({
      actorId: user.id,
      action: `department_eod.${input.status}`,
      entityType: 'department_eod_report',
      entityId: eodId,
      after: input,
      ip,
    });
    if (Number(row.supervisor_id) !== user.id && input.status !== 'under_review') {
      await NotificationService.notify({
        employeeIds: [...new Set([Number(row.supervisor_id), ...unitHeads])].filter((id) => id !== user.id),
        type: 'department_eod',
        title: `EOD report ${input.status.replace(/_/g, ' ')}: ${row.eod_no}`,
        body: input.note ?? undefined,
        link: '/department-eod?tab=history',
        actorId: user.id,
      });
    }
    return { ok: true, status: input.status };
  }

  static async listHistory(
    user: AuthUser,
    filters: { from?: string; to?: string; locationId?: number; departmentId?: number; supervisorId?: number; status?: string } = {},
  ) {
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    if (filters.departmentId) await assertReportAccess(user, { departmentId: filters.departmentId });

    const allowedLocs = await allowedLocationIds(user);
    const struct = await reportScope(user);

    const clauses: string[] = ['1 = 1'];
    const params: unknown[] = [];

    if (filters.from && filters.to) {
      clauses.push('e.business_date BETWEEN ? AND ?');
      params.push(filters.from, filters.to);
    }
    if (filters.locationId) {
      clauses.push('e.location_id = ?');
      params.push(filters.locationId);
    } else if (allowedLocs !== null) {
      if (allowedLocs.length === 0) return [];
      clauses.push(`e.location_id IN (${allowedLocs.map(() => '?').join(',')})`);
      params.push(...allowedLocs);
    }
    if (filters.departmentId) {
      clauses.push('e.department_id = ?');
      params.push(filters.departmentId);
    } else if (struct.departmentIds) {
      clauses.push(`(e.supervisor_id = ? OR e.department_id IN (${struct.departmentIds.map(() => '?').join(',')}))`);
      params.push(user.id, ...struct.departmentIds);
    } else if (struct.sectionIds) {
      // A section head sees the reports of their section and the ones they made.
      clauses.push(`(e.supervisor_id = ? OR e.section_id IN (${struct.sectionIds.map(() => '?').join(',')}))`);
      params.push(user.id, ...struct.sectionIds);
    }
    if (filters.supervisorId) {
      clauses.push('e.supervisor_id = ?');
      params.push(filters.supervisorId);
    }
    if (filters.status) {
      clauses.push('e.status = ?');
      params.push(filters.status);
    }

    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.eod_no, DATE_FORMAT(e.business_date, '%Y-%m-%d') AS business_date,
              e.location_id, l.name AS location_name,
              e.department_id, d.name AS department_name,
              e.section_id, s.name AS section_name,
              e.supervisor_id, sup.full_name AS supervisor_name,
              e.status, e.is_locked, e.revision_no, e.supervisor_remarks, e.submitted_at,
              rb.full_name AS reviewed_by_name, e.reviewed_at, e.review_note
       FROM department_eod_reports e
       JOIN locations l ON l.id = e.location_id
       JOIN departments d ON d.id = e.department_id
       LEFT JOIN mall_sections s ON s.id = e.section_id
       JOIN employees sup ON sup.id = e.supervisor_id
       LEFT JOIN employees rb ON rb.id = e.reviewed_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY e.business_date DESC, e.updated_at DESC
       LIMIT 200`,
      params,
    );

    const own = await query<EodHead>(`${EOD_HEADS} AND employee_id = ?`, [user.id]);
    return rows.map((r) => ({
      id: Number(r.id),
      canReview: ['submitted', 'under_review'].includes(String(r.status)) && mayReviewEod(user, r as unknown as EodPlace, own),
      eodNo: String(r.eod_no),
      businessDate: String(r.business_date),
      locationName: String(r.location_name),
      departmentName: String(r.department_name),
      sectionName: r.section_name ? String(r.section_name) : null,
      supervisorId: Number(r.supervisor_id),
      supervisorName: String(r.supervisor_name),
      status: String(r.status) as EodStatus,
      isLocked: Boolean(r.is_locked),
      revisionNo: Number(r.revision_no),
      supervisorRemarks: r.supervisor_remarks ? String(r.supervisor_remarks) : null,
      submittedAt: r.submitted_at ? String(r.submitted_at) : null,
      reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : null,
      reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
      reviewNote: r.review_note ? String(r.review_note) : null,
    }));
  }

  static async exportPdf(user: AuthUser, eodId: number): Promise<Buffer> {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT e.*, DATE_FORMAT(e.business_date, '%Y-%m-%d') AS bdate,
              rb.full_name AS reviewed_by_name
       FROM department_eod_reports e
       LEFT JOIN employees rb ON rb.id = e.reviewed_by
       WHERE e.id = ?`,
      [eodId],
    );
    if (!row) throw ApiError.notFound('EOD report not found.');
    if (Number(row.supervisor_id) !== user.id) await assertReportAccess(user, { locationId: Number(row.location_id), departmentId: Number(row.department_id) });

    const snap = JSON.parse(String(row.snapshot_json)) as Awaited<ReturnType<typeof DepartmentEodService.collectData>>;
    const info = snap.departmentInfo;
    const words = (value: unknown) => String(value).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
    const when = (value: unknown) => formatDateTime24(value as string).slice(0, 16);
    const amount = (value: number | null) => value ?? 0;

    const a = snap.attendance;
    const s = snap.sop;
    const t = snap.tasks;
    const k = snap.stock;
    // Reports sent before these lists were kept only have the numbers.
    const staff = a.staff ?? [];
    const work = snap.work ?? [];
    const items = t.items ?? [];
    const chip = (status: string): Cell => ({
      chip: words(status),
      tone: ['completed', 'resolved', 'closed', 'answered'].includes(status) ? 'good' : ['overdue', 'not_completed', 'rejected'].includes(status) ? 'bad' : 'warn',
    });
    const due = a.totalStaff - a.weeklyOff;
    const came = a.present + a.halfDay;

    return pdfReport('portrait', (pdf) => {
      pdf.title(info.departmentName, [
        [`${info.storeName} (${info.storeCode})`, info.sectionId ? `Section ${info.sectionName}` : 'All sections', info.floorId ? info.floorName : ''].filter(Boolean).join('   ·   '),
        `${formatDateDDMMYYYY(String(row.bdate))}   ·   By ${info.supervisorName}${row.submitted_at ? `   ·   Sent ${when(row.submitted_at)}` : ''}`,
      ], row.submitted_at ? words(row.status) : 'Not sent yet');

      pdf.rings([
        { label: 'Staff at work', percent: due > 0 ? (came / due) * 100 : null, note: due > 0 ? `${came} of ${due} came${a.weeklyOff ? `, ${a.weeklyOff} had the day off` : ''}` : 'Nobody was due' },
        { label: 'Tasks done', percent: t.total > 0 ? (t.completed / t.total) * 100 : null, note: t.total > 0 ? `${t.completed} of ${t.total}${t.overdue ? `, ${t.overdue} late` : ''}` : 'No tasks this day' },
        { label: 'SOPs done', percent: s.hasSubmissions ? s.completionPercent : null, note: s.hasSubmissions ? `${s.completed} of ${s.total - s.notApplicable}` : 'None filled in' },
      ]);
      if (row.supervisor_remarks) pdf.quote('Remarks', String(row.supervisor_remarks));
      if (row.exception_reason) pdf.quote('Why some work is still open', String(row.exception_reason));

      pdf.heading('Staff attendance', `${a.totalStaff} employees`);
      const counts: Record<Mark, number> = { present: a.present, half: a.halfDay, absent: a.absent, leave: a.leave, off: a.weeklyOff, notMarked: a.notMarked };
      pdf.bar(ALL_MARKS.map(([mark, label, tone]) => ({ label, value: counts[mark], tone })));
      if (staff.length > 0) {
        const order = ALL_MARKS.map(([mark]) => mark);
        // A column nobody has anything in is left out.
        const columns = ([
          ['Employee', 4, (p) => ({ name: p.name, sub: p.designation })],
          ['Attendance', 1.9, (p) => { const [, label, tone] = ALL_MARKS[order.indexOf(p.mark)]; return { chip: p.late ? 'Present, late' : p.mark === 'off' ? 'Day off' : label, tone: p.late ? 'warn' : tone }; }],
          ['In', 0.9, (p) => p.in ?? '-', (p) => p.in],
          ['Out', 0.9, (p) => p.out ?? '-', (p) => p.out],
          ['SOPs done', 1.3, (p) => (p.sops ? `${p.sopsDone} of ${p.sops}` : '-'), (p) => p.sops],
          ['Tasks done', 1.3, (p) => (p.tasksDone ? String(p.tasksDone) : '-'), (p) => p.tasksDone],
        ] as [string, number, (p: (typeof staff)[number]) => Cell, ((p: (typeof staff)[number]) => unknown)?][]).filter(([, , , has]) => !has || staff.some(has));
        pdf.table(columns.map(([name, width]) => [name, width]), [...staff].sort((x, y) => order.indexOf(x.mark) - order.indexOf(y.mark)).map((p) => columns.map(([, , cell]) => cell(p))));
      } else {
        const away = ALL_MARKS.slice(1).map(([mark, label]) => [label, (a.away ?? []).filter((p) => p.mark === mark).map((p) => p.name).join(', ')]).filter(([, names]) => names);
        if (away.length > 0) pdf.table([['Who was away', 1.4], ['Names', 5]], away);
      }

      const parts = dayInParts(work);
      pdf.heading('Work done today', parts.length ? 'From the morning to the close' : undefined);
      if (parts.length === 0) pdf.text('Nothing was marked as finished on this day.');
      for (const { part, entries } of parts) pdf.timeline(part, entries);

      const done = items.filter((x) => x.status === 'completed');
      const open = items.filter((x) => x.status !== 'completed');
      pdf.heading('Tasks', t.total ? `${t.completed} done, ${t.total - t.completed} still open` : undefined);
      if (t.total === 0) pdf.text('No tasks for this day.');
      if (done.length > 0) pdf.table([['Done', 4], ['Employee', 2.2], ['Finished', 1.6]], done.map((x) => [x.title, x.people ?? '-', x.doneAt ? when(x.doneAt) : '-']));
      if (open.length > 0) pdf.table([['Still open', 4], ['Employee', 2.2], ['Status', 1.6]], open.map((x) => [x.title, x.people ?? '-', chip(x.status)]));
      if (items.length < t.total) pdf.text(`${t.total - items.length} more tasks are in the app.`);

      if (s.open?.length) {
        pdf.heading('SOPs still open', `${s.pending + s.notCompleted} open`);
        const byTitle = new Map<string, string[]>();
        for (const x of s.open) byTitle.set(x.title, [...(byTitle.get(x.title) ?? []), x.person]);
        pdf.table([['SOP', 3], ['Employees', 4.8]], [...byTitle].map(([name, people]) => [name, someNames([...new Set(people)])]));
        if (s.open.length < s.pending + s.notCompleted) pdf.text('Only the first ones are named here; all of them are in the app.');
      }

      const goods = k.applies !== false || k.hasRecord;
      if (goods) pdf.heading('Stock');
      if (k.hasRecord) {
        pdf.figures([['Opening', amount(k.openingBalance)], ['Received', amount(k.inwardQty)], ['Sent out', amount(k.outwardQty)], ['Damaged', amount(k.damagedQty)], ['Closing', amount(k.closingStock)]]);
        if (k.cartonsReceived || k.cartonsOpened) pdf.text(`Cartons: ${amount(k.cartonsReceived)} received, ${amount(k.cartonsOpened)} opened.`);
        if (k.piecesOpened) pdf.text(`Pieces opened: ${amount(k.piecesOpened)}.`);
      } else if (goods) pdf.text('No stock entry for this day.');

      pdf.heading('Issues and queries', `${snap.issues.openIssues} open issues, ${snap.queries.pendingQueries} open queries`);
      const raised = [...(snap.issues.items ?? []).map((x) => ['Issue', x] as const), ...(snap.queries.items ?? []).map((x) => ['Query', x] as const)];
      if (raised.length > 0) pdf.table([['Type', 0.8], ['Subject', 3.6], ['Raised by', 2], ['Status', 1.4]], raised.map(([kind, x]) => [kind, x.title, x.raisedBy, chip(x.status)]));
      else pdf.text('Nothing open and nothing new.');

      if (row.reviewed_by_name) pdf.quote(`Checked by ${row.reviewed_by_name}, ${when(row.reviewed_at)}`, String(row.review_note || words(row.status)));
      pdf.text(' ');
      pdf.text(`Report ${row.eod_no}${Number(row.revision_no) > 1 ? `, version ${row.revision_no}` : ''}`);
    });
  }
}
