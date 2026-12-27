import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { dayBounds, formatDateDDMMYYYY, formatDateTime24 } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { pdfReport } from '../lib/pdfReport.js';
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
 * Takes the table prefix; the values are the date twice and then the day's start and end.
 */
export const tasksOfDaySql = (t = '') => `${t}archived_at IS NULL AND ${t}status <> 'cancelled'
  AND (${t}due_date = ? OR (COALESCE(${t}start_date, ${t}due_date, DATE(${t}created_at)) <= ? AND ${t}status <> 'completed')
    OR (${t}completed_at >= ? AND ${t}completed_at < ?))`;
export const tasksOfDayParams = (date: string) => { const day = dayBounds(date); return [date, date, day.start, day.end]; };

/** What a day counts as in the reports. Each person is counted once: a half day is not also a present day. */
export type Mark = 'present' | 'half' | 'absent' | 'leave' | 'off' | 'notMarked';
const MARKS: Record<string, Mark> = { absent: 'absent', half_day: 'half', leave: 'leave', on_leave: 'leave', weekly_off: 'off', holiday: 'off' };
export const markOf = (status: string | null): Mark => (status ? MARKS[status] ?? 'present' : 'notMarked');
export const AWAY: [Mark, string][] = [['absent', 'Absent'], ['leave', 'Leave'], ['half', 'Half day'], ['off', 'Weekly off or holiday']];
const NOT_PRESENT: [Mark, string][] = [...AWAY, ['notMarked', 'Not marked']];

function assertEodReviewer(user: AuthUser): void {
  const perms = user.permissions ?? [];
  if (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('reports.review') ||
    ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager'].includes(user.roleSlug) ||
    (user.roleLevel ?? 0) >= 45
  ) {
    return;
  }
  throw ApiError.forbidden('You do not have permission to review or approve EOD reports.');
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
    const staff = await query<{ full_name: string; status: string | null }>(
      `SELECT e.full_name, a.status
       FROM employees e
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE e.status = 'active' AND e.location_id = ? AND e.department_id = ? ${secClause}
       ORDER BY e.full_name`,
      attParams,
    );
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
      hasRecord: hasStockRecord,
      openingBalance: hasStockRecord ? Number(stockRow?.opening ?? 0) : null,
      inwardQty: hasStockRecord ? Number(stockRow?.inward ?? 0) : null,
      cartonsReceived: hasStockRecord ? Number(stockRow?.cartons_received ?? 0) : null,
      cartonsOpened: hasStockRecord ? Number(stockRow?.cartons_opened ?? 0) : null,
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
    const openSops = await query<Record<string, unknown>>(
      `SELECT s.id, t.title, s.status, e.full_name AS person
       FROM role_sop_submissions s
       JOIN role_sop_templates t ON t.id = s.template_id
       JOIN employees e ON e.id = s.employee_id
       WHERE s.sop_date = ? AND s.location_id = ? AND s.department_id = ? AND s.status IN ('pending','not_completed')
       ORDER BY e.full_name, t.title LIMIT 50`,
      [input.businessDate, input.locationId, input.departmentId],
    );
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
              SUM(CASE WHEN status = 'overdue' OR (status NOT IN ('completed','cancelled') AND due_date < ?) THEN 1 ELSE 0 END) AS overdue,
              SUM(CASE WHEN status NOT IN ('completed','cancelled') AND start_date < ? THEN 1 ELSE 0 END) AS carried_forward
       FROM tasks
       WHERE ${tasksOfDaySql()} AND location_id = ? AND department_id = ?`,
      [input.businessDate, input.businessDate, ...tasksOfDayParams(input.businessDate), input.locationId, input.departmentId],
    );
    const taskList = await query<Record<string, unknown>>(
      `SELECT t.id, t.title, t.status, DATE_FORMAT(t.due_date, '%Y-%m-%d') AS due,
              (SELECT GROUP_CONCAT(a.full_name ORDER BY a.full_name SEPARATOR ', ') FROM task_assignments ta JOIN employees a ON a.id = ta.employee_id WHERE ta.task_id = t.id) AS people
       FROM tasks t
       WHERE ${tasksOfDaySql('t.')} AND t.location_id = ? AND t.department_id = ?
       ORDER BY t.status = 'completed', t.due_date, t.id LIMIT 50`,
      [...tasksOfDayParams(input.businessDate), input.locationId, input.departmentId],
    );
    const tasks = {
      total: Number(taskRow?.total ?? 0),
      completed: Number(taskRow?.completed ?? 0),
      pending: Number(taskRow?.pending ?? 0),
      overdue: Number(taskRow?.overdue ?? 0),
      carriedForward: Number(taskRow?.carried_forward ?? 0),
      items: taskList.map((t) => ({ id: Number(t.id), title: String(t.title), status: String(t.status), due: t.due ? String(t.due) : null, people: t.people ? String(t.people) : null })),
    };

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
    if (!stock.hasRecord) {
      warnings.push('Daily department stock has not been submitted for this date.');
    }
    if (!sop.hasSubmissions) {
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
      attendance,
      stock,
      sop,
      tasks,
      issues,
      queries,
      validation: {
        isValid: warnings.length === 0,
        warnings,
      },
    };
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
      employeeIds: (await storeManagerIds(Number(row.location_id))).filter((id) => id !== user.id),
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
    assertEodReviewer(user);
    const row = await queryOne<Record<string, unknown>>('SELECT * FROM department_eod_reports WHERE id = ?', [eodId]);
    if (!row) throw ApiError.notFound('EOD report not found.');
    await assertReportAccess(user, { locationId: Number(row.location_id), departmentId: Number(row.department_id) });
    // A head may review the reports of their sections, but their own goes to the store manager.
    if (Number(row.supervisor_id) === user.id && (user.roleLevel ?? 0) < 45) {
      throw ApiError.forbidden('Your own report is reviewed by your store manager.');
    }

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
        employeeIds: [Number(row.supervisor_id)],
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

    return rows.map((r) => ({
      id: Number(r.id),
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

    return pdfReport('portrait', (pdf) => {
      pdf.title(`End of Day Report: ${info.departmentName}`, [
        `${info.storeName} (${info.storeCode})   |   ${formatDateDDMMYYYY(String(row.bdate))}   |   ${[info.sectionId ? `Section ${info.sectionName}` : 'All sections', info.floorId ? info.floorName : ''].filter(Boolean).join(', ')}`,
        `${words(row.status)}   |   By ${info.supervisorName}${row.submitted_at ? `, sent ${when(row.submitted_at)}` : ', not sent yet'}   |   ${row.eod_no}${Number(row.revision_no) > 1 ? `, version ${row.revision_no}` : ''}`,
      ]);

      const a = snap.attendance;
      pdf.heading('Attendance');
      pdf.figures([['Employees', a.totalStaff], ['Present', a.present], ['Half day', a.halfDay], ['Absent', a.absent], ['Leave', a.leave], ['Weekly off or holiday', a.weeklyOff], ['Not marked', a.notMarked]]);
      // Reports sent before the names were kept only have the numbers.
      const away = NOT_PRESENT.map(([mark, label]) => [label, (a.away ?? []).filter((p) => p.mark === mark).map((p) => p.name).join(', ')]).filter(([, names]) => names);
      if (away.length > 0) pdf.table([['', 1], ['Names', 5]], away);

      const k = snap.stock;
      pdf.heading('Stock');
      if (k.hasRecord) {
        pdf.figures([['Opening', amount(k.openingBalance)], ['In', amount(k.inwardQty)], ['Out', amount(k.outwardQty)], ['Damaged', amount(k.damagedQty)], ['Closing', amount(k.closingStock)], ['Cartons received', amount(k.cartonsReceived)], ['Cartons opened', amount(k.cartonsOpened)]]);
      } else pdf.text('No stock entry for this day.');

      const s = snap.sop;
      pdf.heading('Daily SOPs');
      if (s.hasSubmissions) {
        pdf.figures([['Total', s.total], ['Done', s.completed], ['Not done', s.notCompleted], ['Pending', s.pending], ['Not applicable', s.notApplicable], ['Finished', `${s.completionPercent}%`]]);
        if (s.open?.length) pdf.table([['Still open', 4], ['Employee', 2], ['Status', 1.2]], s.open.map((x) => [x.title, x.person, words(x.status)]));
      } else pdf.text('No SOPs were filled in for this day.');

      const t = snap.tasks;
      pdf.heading('Tasks');
      if (t.total > 0) {
        pdf.figures([['Total', t.total], ['Done', t.completed], ['Pending', t.pending], ['Late', t.overdue], ['From earlier days', t.carriedForward]]);
        if (t.items?.length) pdf.table([['Task', 4], ['Employee', 2], ['Status', 1.2]], t.items.map((x) => [x.title, x.people ?? '', words(x.status)]));
      } else pdf.text('No tasks for this day.');

      pdf.heading('Issues and queries');
      pdf.figures([['Open issues', snap.issues.openIssues], ['Critical', snap.issues.criticalIssues], ['New today', snap.issues.newIssues], ['Solved today', snap.issues.resolvedIssues], ['Open queries', snap.queries.pendingQueries], ['Answered queries', snap.queries.answeredQueries]]);
      const raised = [...(snap.issues.items ?? []).map((x) => ['Issue', x] as const), ...(snap.queries.items ?? []).map((x) => ['Query', x] as const)];
      if (raised.length > 0) pdf.table([['', 0.7], ['Subject', 4], ['Raised by', 2], ['Status', 1.2]], raised.map(([kind, x]) => [kind, x.title, x.raisedBy, words(x.status)]));

      const remarks = [
        ['Remarks', row.supervisor_remarks],
        ['Why some work is still open', row.exception_reason],
        ['Checked by', row.reviewed_by_name && `${row.reviewed_by_name}, ${when(row.reviewed_at)}${row.review_note ? `: ${row.review_note}` : ''}`],
      ].filter(([, value]) => value).map(([label, value]) => [String(label), String(value)]);
      pdf.heading('Remarks');
      if (remarks.length > 0) pdf.table([['', 1.4], ['', 5]], remarks);
      else pdf.text('No remarks.');
    });
  }
}
