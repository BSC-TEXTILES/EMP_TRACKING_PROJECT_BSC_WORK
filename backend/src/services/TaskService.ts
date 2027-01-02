import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { execute, nextSequence, query, queryOne, transaction, txQuery, txQueryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { needsBillPhoto, notABillerTask } from '../lib/billing.js';
import { addDays, dayBounds, today, toIso } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { assertNoSuperAdmin, withoutSuperAdmin } from '../lib/superAdmin.js';
import { assertCanAllocateTo, assertEmployeeAccess, idsFilterSql, locationEmployeeClause, subtreeIds } from '../lib/scope.js';
import { USABLE_FILE_SQL } from '../lib/uploadSecurity.js';
import { emitToEmployee, emitToEmployees } from '../realtime/io.js';
import { NotificationService } from './NotificationService.js';
import type { AuthUser } from './AuthService.js';

export const TASK_STATUSES = [
  'not_started',
  'assigned',
  'accepted',
  'in_progress',
  'on_hold',
  'pending_approval',
  'completed',
  'rejected',
  'overdue',
  'cancelled',
  'escalated',
] as const;

export const TASK_ACTIONS = [
  'accept',
  'start',
  'hold',
  'resume',
  'progress',
  'submit',
  'approve',
  'request_changes',
  'reassign',
  'cancel',
  'reopen',
  'verify',
  'reject',
  'escalate',
] as const;

export interface CreateTaskInput {
  title: string;
  description?: string | null;
  category?: string | null;
  departmentId?: number | null;
  projectId?: number | null;
  priority?: string;
  assigneeIds: number[];
  startDate?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  estimatedMinutes?: number | null;
  instructions?: string | null;
  remarks?: string | null;
  recurrence?: 'none' | 'daily' | 'weekly' | 'monthly';
  recurrenceEndDate?: string | null;
  subtasks?: string[];
  attachmentIds?: number[];
  parentTaskId?: number | null;
  timeSlot?: 'morning' | 'operations' | 'evening' | 'closing';
  requiresEvidence?: boolean;
  evidenceType?: string | null;
  requiresMetric?: boolean;
  metricLabel?: string | null;
  metricUnit?: string | null;
}

interface TaskRow {
  location_codes?: string | null;
  id: number;
  task_no: string;
  title: string;
  description: string | null;
  category: string | null;
  department_id: number | null;
  project_id: number | null;
  priority: string;
  status: string;
  created_by: number;
  manager_id: number | null;
  start_date: string | null;
  due_date: string | null;
  due_time: string | null;
  estimated_minutes: number | null;
  instructions: string | null;
  remarks: string | null;
  progress: number;
  recurrence: string;
  recurrence_end_date: string | null;
  parent_task_id: number | null;
  submitted_at: string | null;
  completed_at: string | null;
  approved_at: string | null;
  approved_by: number | null;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
  creator_name?: string;
  manager_name?: string | null;
  department_name?: string | null;
  project_name?: string | null;
  assignee_names?: string | null;
  assignee_ids?: string | null;
  time_slot?: string | null;
  requires_evidence?: number | null;
  evidence_type?: string | null;
  evidence_file_id?: number | null;
  requires_metric?: number | null;
  metric_label?: string | null;
  metric_value?: number | null;
  metric_unit?: string | null;
  verification_status?: string | null;
  photo_ids?: string | null;
  notes?: string | null;
}

/** The day a task belongs to. Work of billers has no due date; very old tasks have neither. */
export const TASK_DAY = 'COALESCE(t.start_date, t.due_date, DATE(t.created_at))';

/** Tasks of one day: given for it, due on it or running over it, and other tasks that were finished on it. */
export function onDay(day: string): { sql: string; params: unknown[] } {
  const { start, end } = dayBounds(day);
  return {
    sql: `(${TASK_DAY} = ? OR t.due_date = ? OR (t.start_date < ? AND t.due_date > ?) OR (t.generated_key IS NULL AND COALESCE(t.submitted_at, t.completed_at) >= ? AND COALESCE(t.submitted_at, t.completed_at) < ?))`,
    params: [day, day, day, day, start, end],
  };
}

const PHOTOS_SQL = "(SELECT GROUP_CONCAT(x.file_id ORDER BY x.id) FROM task_attachments x JOIN files xf ON xf.id = x.file_id AND xf.mime_type LIKE 'image/%' WHERE x.task_id = t.id)";

export async function taskAccessClause(user: AuthUser): Promise<{ clause: string; params: unknown[] }> {
  if (user.permissions.includes('tasks.view.all')) {
    const location = await locationEmployeeClause(user, 'ta_loc.employee_id');
    if (location.clause === '1 = 1') return { clause: '', params: [] };
    const creator = await locationEmployeeClause(user, 't.created_by');
    return {
      clause: ` AND (${creator.clause} OR EXISTS (SELECT 1 FROM task_assignments ta_loc WHERE ta_loc.task_id = t.id AND ${location.clause}))`,
      params: [...creator.params, ...location.params],
    };
  }
  if (user.permissions.includes('tasks.view.team')) {
    const ids = await subtreeIds(user.id);
    if (ids.length === 0) return { clause: ' AND 1 = 0', params: [] };
    const placeholders = ids.map(() => '?').join(',');
    return {
      clause: ` AND (t.created_by IN (${placeholders}) OR t.manager_id IN (${placeholders})
                OR EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = t.id AND ta.employee_id IN (${placeholders})))`,
      params: [...ids, ...ids, ...ids],
    };
  }
  return {
    clause: ' AND (t.created_by = ? OR EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = t.id AND ta.employee_id = ?))',
    params: [user.id, user.id],
  };
}

/** Tasks of one person: for those who may see the person, and for whoever manages a task of theirs. */
export async function assertTaskPerson(user: AuthUser, employeeId: number): Promise<void> {
  try {
    await assertEmployeeAccess(user, employeeId, 'tasks');
  } catch (err) {
    const access = await taskAccessClause(user);
    const visible = await queryOne(`SELECT t.id FROM tasks t JOIN task_assignments ta0 ON ta0.task_id = t.id WHERE ta0.employee_id = ? AND t.archived_at IS NULL ${access.clause} LIMIT 1`, [employeeId, ...access.params]);
    if (!visible) throw err;
  }
}

/** Kanban stages. Must match the four board columns in the frontend. */
export const TASK_STAGES: Record<string, string[]> = {
  assigned: ['assigned', 'not_started', 'overdue', 'rejected'],
  in_progress: ['accepted', 'in_progress'],
  review: ['pending_approval', 'on_hold', 'escalated'],
  done: ['completed', 'verified', 'cancelled'],
};

/** Extra list filters on top of the stages (summary card "Verified & completed" excludes cancelled tasks). */
const STAGE_FILTERS: Record<string, string[]> = { ...TASK_STAGES, completed: ['completed', 'verified'] };

const OVERDUE_SQL = "(t.due_date < CURDATE() AND t.status NOT IN ('completed','pending_approval','verified','cancelled','rejected'))";

/** Each sort is a list of ORDER BY expressions; the direction applies to all but the NULLS-last guard. */
const SORTS: Record<string, string[]> = {
  task: ['t.task_no'],
  title: ['t.title'],
  priority: ["FIELD(t.priority, 'critical','high','medium','low')"],
  status: ["FIELD(t.status, 'overdue','rejected','assigned','not_started','accepted','in_progress','on_hold','escalated','pending_approval','completed','verified','cancelled')"],
  due: ['t.due_date IS NULL', 't.due_date', 't.due_time'],
  progress: ['t.progress'],
  slot: ["FIELD(t.time_slot, 'morning','operations','evening','closing')"],
};

/** Answers of today and yesterday may still be put right by the person who gave them. */
export function correctable(task: { due_date: string | null; start_date?: string | null }): boolean {
  const day = task.due_date ?? task.start_date;
  return Boolean(day) && String(day).slice(0, 10) >= addDays(today(), -1);
}

export class TaskService {
  /** Throws 404 if not found, or 403 unless the task is inside the user's task scope (role + location). */
  static async assertAccess(taskId: number, user: AuthUser): Promise<void> {
    const existing = await queryOne<{ id: number }>('SELECT id FROM tasks WHERE id = ? AND archived_at IS NULL', [taskId]);
    if (!existing) throw ApiError.notFound('Task not found');
    const access = await taskAccessClause(user);
    const row = await queryOne<{ id: number }>(`SELECT t.id FROM tasks t WHERE t.id = ? AND t.archived_at IS NULL ${access.clause}`, [
      taskId,
      ...access.params,
    ]);
    if (!row) throw ApiError.forbidden('You do not have access to this task.');
  }

  /** Whoever may open a task may also see the photos and papers added to it. */
  static async mayReadFile(user: AuthUser, fileId: number): Promise<boolean> {
    if (!user.permissions.some((p) => p === 'tasks.view.all' || p === 'tasks.view.team')) return false;
    const access = await taskAccessClause(user);
    return Boolean(await queryOne(
      `SELECT t.id FROM tasks t WHERE t.archived_at IS NULL AND (t.evidence_file_id = ? OR EXISTS (SELECT 1 FROM task_attachments x WHERE x.task_id = t.id AND x.file_id = ?)) ${access.clause} LIMIT 1`,
      [fileId, fileId, ...access.params]));
  }

  static async create(input: CreateTaskInput, actor: AuthUser, context: { ip?: string; userAgent?: string }): Promise<{ id: number; taskNo: string }> {
    if (input.assigneeIds.length === 0) throw ApiError.badRequest('Select at least one employee to allocate this task to.');
    if (!input.title?.trim()) throw ApiError.badRequest('Task title is required.');
    if (input.dueDate && input.startDate && input.dueDate < input.startDate) {
      throw ApiError.badRequest('Due date cannot be before the start date.');
    }
    await assertNoSuperAdmin(input.assigneeIds);
    for (const assignee of input.assigneeIds) {
      await assertCanAllocateTo(actor, assignee);
      const employee = await queryOne<{ id: number }>("SELECT id FROM employees WHERE id = ? AND status = 'active'", [assignee]);
      if (!employee) throw ApiError.badRequest('One of the selected employees is not active.');
    }
    if (input.projectId) {
      const project = await queryOne<{ id: number }>('SELECT id FROM projects WHERE id = ?', [input.projectId]);
      if (!project) throw ApiError.badRequest('Select a valid project.');
    }

    for (const fileId of input.attachmentIds ?? []) {
      const file = await queryOne<{ id: number }>(`SELECT id FROM files WHERE id = ? AND owner_id = ? AND ${USABLE_FILE_SQL}`, [fileId, actor.id]);
      if (!file) throw ApiError.forbidden('You can only add files that you uploaded yourself.');
    }
    const created = await transaction(async (conn) => {
      const seq = await nextSequence(conn, 'task_no_seq');
      const taskNo = `TSK-${String(seq).padStart(5, '0')}`;
      const [result] = await conn.query(
        `INSERT INTO tasks
          (task_no, title, description, category, department_id, project_id, priority, status, created_by, manager_id,
           start_date, due_date, due_time, estimated_minutes, instructions, remarks, recurrence, recurrence_end_date, parent_task_id, progress)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'assigned', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [
          taskNo,
          input.title.trim(),
          input.description?.trim() || null,
          input.category ?? null,
          input.departmentId ?? actor.departmentId ?? null,
          input.projectId ?? null,
          input.priority ?? 'medium',
          actor.id,
          actor.id,
          input.startDate ?? today(),
          input.dueDate ?? null,
          input.dueTime ?? null,
          input.estimatedMinutes ?? null,
          input.instructions ?? null,
          input.remarks ?? null,
          input.recurrence ?? 'none',
          input.recurrenceEndDate ?? null,
          input.parentTaskId ?? null,
        ],
      );
      const taskId = Number((result as { insertId: number }).insertId);

      await conn.query(
        'UPDATE tasks SET time_slot = ?, requires_evidence = ?, evidence_type = ?, requires_metric = ?, metric_label = ?, metric_unit = ? WHERE id = ?',
        [input.timeSlot ?? 'operations', input.requiresEvidence ? 1 : 0, input.evidenceType ?? null, input.requiresMetric ? 1 : 0, input.metricLabel ?? null, input.metricUnit ?? null, taskId],
      );
      for (const assignee of [...new Set(input.assigneeIds)]) {
        await conn.query(
          `INSERT INTO task_assignments (task_id, employee_id, assigned_by, status) VALUES (?, ?, ?, 'assigned')`,
          [taskId, assignee, actor.id],
        );
      }
      if (input.subtasks?.length) {
        let position = 0;
        for (const title of input.subtasks.filter((s) => s.trim().length > 0)) {
          await conn.query('INSERT INTO task_subtasks (task_id, title, position) VALUES (?, ?, ?)', [taskId, title.trim(), position]);
          position += 1;
        }
      }
      for (const fileId of input.attachmentIds ?? []) {
        await conn.query('INSERT INTO task_attachments (task_id, file_id, uploaded_by) VALUES (?, ?, ?)', [taskId, fileId, actor.id]);
      }
      return { id: taskId, taskNo };
    });

    await recordAudit({
      actorId: actor.id,
      action: 'task.created',
      entityType: 'task',
      entityId: created.id,
      after: { ...input, taskNo: created.taskNo },
      ip: context.ip,
      userAgent: context.userAgent,
    });

    await NotificationService.notify({
      employeeIds: input.assigneeIds,
      type: 'task_assigned',
      title: 'New task allocated',
      body: `${actor.fullName} allocated "${input.title.trim()}" (${created.taskNo}).`,
      link: `/tasks?task=${created.id}`,
      priority: input.priority === 'critical' || input.priority === 'high' ? 'high' : 'normal',
      actorId: actor.id,
    });
    emitToEmployees(input.assigneeIds, 'task:created', { id: created.id, taskNo: created.taskNo, title: input.title });
    emitToEmployee(actor.id, 'task:created', { id: created.id, taskNo: created.taskNo, title: input.title });

    return created;
  }

  static async list(
    user: AuthUser,
    filters: {
      status?: string;
      priority?: string;
      assigneeId?: number;
      departmentId?: number;
      projectId?: number;
      search?: string;
      dueFrom?: string;
      dueTo?: string;
      overdueOnly?: boolean;
      /** Only the tasks of this day; see onDay. */
      day?: string;
      withPhotos?: boolean;
      timeSlot?: string;
      stage?: string;
      locationId?: number | null;
      sort?: string;
      dir?: 'asc' | 'desc';
      page?: number;
      pageSize?: number;
      view?: 'mine' | 'allocated' | 'all';
    },
  ) {
    const access = await taskAccessClause(user);
    const clauses: string[] = ['t.archived_at IS NULL'];
    const params: unknown[] = [];

    clauses.push(`1 = 1${access.clause}`);
    params.push(...access.params);

    // Scope filters (view, store, search, priority) drive both the list and the summary counts.
    if (filters.locationId) {
      clauses.push(
        'EXISTS (SELECT 1 FROM task_assignments ta_l JOIN employees e_l ON e_l.id = ta_l.employee_id WHERE ta_l.task_id = t.id AND e_l.location_id = ?)',
      );
      params.push(filters.locationId);
    }
    if (filters.view === 'mine') {
      clauses.push('EXISTS (SELECT 1 FROM task_assignments ta2 WHERE ta2.task_id = t.id AND ta2.employee_id = ?)');
      params.push(user.id);
    } else if (filters.view === 'allocated') {
      clauses.push('t.created_by = ?');
      params.push(user.id);
    }
    if (filters.priority) {
      clauses.push('t.priority = ?');
      params.push(filters.priority);
    }
    if (filters.assigneeId) {
      await assertTaskPerson(user, filters.assigneeId);
      clauses.push('EXISTS (SELECT 1 FROM task_assignments ta3 WHERE ta3.task_id = t.id AND ta3.employee_id = ?)');
      params.push(filters.assigneeId);
    }
    if (filters.departmentId) {
      clauses.push('t.department_id = ?');
      params.push(filters.departmentId);
    }
    if (filters.projectId) {
      clauses.push('t.project_id = ?');
      params.push(filters.projectId);
    }
    if (filters.search) {
      clauses.push('(t.title LIKE ? OR t.task_no LIKE ? OR t.description LIKE ?)');
      const term = `%${filters.search}%`;
      params.push(term, term, term);
    }
    if (filters.dueFrom) {
      clauses.push('t.due_date >= ?');
      params.push(filters.dueFrom);
    }
    if (filters.dueTo) {
      clauses.push('t.due_date <= ?');
      params.push(filters.dueTo);
    }

    // Work of earlier days that is still open is counted before the day narrows the list.
    const olderSql = `${clauses.join(' AND ')} AND t.due_date < ? AND t.status NOT IN ('completed','verified','approved','pending_approval','cancelled')`;
    const olderParams = [...params, filters.day];
    if (filters.day) {
      const day = onDay(filters.day);
      clauses.push(day.sql);
      params.push(...day.params);
    }
    if (filters.withPhotos) clauses.push("EXISTS (SELECT 1 FROM task_attachments xp JOIN files fp ON fp.id = xp.file_id AND fp.mime_type LIKE 'image/%' WHERE xp.task_id = t.id)");

    // Per-shift progress ignores the shift / status / overdue filters, so all four SOP cards always show real numbers.
    const slotWhere = clauses.join(' AND ');
    const slotParams = [...params];

    if (filters.timeSlot) {
      clauses.push('t.time_slot = ?');
      params.push(filters.timeSlot);
    }
    if (filters.overdueOnly) {
      clauses.push(OVERDUE_SQL);
    }
    // Summary cards ignore the status / stage filter so every card keeps its real count while one is selected.
    const summaryWhere = clauses.join(' AND ');
    const summaryParams = [...params];

    if (filters.stage && STAGE_FILTERS[filters.stage]) {
      clauses.push(`t.status IN (${STAGE_FILTERS[filters.stage].map(() => '?').join(',')})`);
      params.push(...STAGE_FILTERS[filters.stage]);
    }
    if (filters.status) {
      clauses.push('t.status = ?');
      params.push(filters.status);
    }

    const page = Math.max(1, filters.page ?? 1);
    const pageSize = Math.min(1000, Math.max(5, filters.pageSize ?? 20));
    const where = clauses.join(' AND ');
    const dir = filters.dir === 'desc' ? 'DESC' : 'ASC';
    const orderBy =
      filters.sort && SORTS[filters.sort]
        ? `${SORTS[filters.sort].map((part) => (part.endsWith('IS NULL') ? part : `${part} ${dir}`)).join(', ')}, t.id DESC`
        : `FIELD(t.status, 'pending_approval','in_progress','accepted','assigned','not_started','on_hold','overdue','rejected','completed','cancelled'),
                FIELD(t.priority, 'critical','high','medium','low'), t.due_date IS NULL, t.due_date ASC, t.id DESC`;

    const [totalRow, rows, statusRows, overdueRow, slotRows, olderRow] = await Promise.all([
      queryOne<{ total: number }>(`SELECT COUNT(*) AS total FROM tasks t WHERE ${where}`, params),
      query<TaskRow>(
        `SELECT t.*, c.full_name AS creator_name, m.full_name AS manager_name, d.name AS department_name, p.name AS project_name,
              (SELECT GROUP_CONCAT(e.full_name SEPARATOR ', ') FROM task_assignments ta JOIN employees e ON e.id = ta.employee_id WHERE ta.task_id = t.id) AS assignee_names,
              (SELECT GROUP_CONCAT(ta.employee_id) FROM task_assignments ta WHERE ta.task_id = t.id) AS assignee_ids,
              (SELECT GROUP_CONCAT(DISTINCT l.code ORDER BY l.code SEPARATOR ', ')
                 FROM task_assignments ta JOIN employees e ON e.id = ta.employee_id JOIN locations l ON l.id = e.location_id
                WHERE ta.task_id = t.id) AS location_codes,
              ${PHOTOS_SQL} AS photo_ids,
              (SELECT GROUP_CONCAT(NULLIF(ta.completion_note, 'Completed') SEPARATOR '; ') FROM task_assignments ta WHERE ta.task_id = t.id) AS notes
       FROM tasks t
       LEFT JOIN employees c ON c.id = t.created_by
       LEFT JOIN employees m ON m.id = t.manager_id
       LEFT JOIN departments d ON d.id = t.department_id
       LEFT JOIN projects p ON p.id = t.project_id
       WHERE ${where}
       ORDER BY ${orderBy}
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params,
      ),
      query<{ status: string; total: number }>(`SELECT t.status, COUNT(*) AS total FROM tasks t WHERE ${summaryWhere} GROUP BY t.status`, summaryParams),
      queryOne<{ total: number }>(`SELECT COUNT(*) AS total FROM tasks t WHERE ${summaryWhere} AND ${OVERDUE_SQL}`, summaryParams),
      query<{ time_slot: string | null; total: number; done: number }>(
        `SELECT t.time_slot, COUNT(*) AS total, SUM(t.status IN ('completed','verified')) AS done
         FROM tasks t WHERE ${slotWhere} AND t.status <> 'cancelled' GROUP BY t.time_slot`,
        slotParams,
      ),
      filters.day ? queryOne<{ total: number }>(`SELECT COUNT(*) AS total FROM tasks t WHERE ${olderSql}`, olderParams) : null,
    ]);

    const byStatus: Record<string, number> = {};
    for (const row of statusRows) byStatus[row.status] = Number(row.total);
    const stages: Record<string, number> = {};
    for (const [stage, statuses] of Object.entries(TASK_STAGES)) {
      stages[stage] = statuses.reduce((sum, value) => sum + (byStatus[value] ?? 0), 0);
    }
    const slots: Record<string, { total: number; done: number }> = {};
    for (const row of slotRows) {
      if (row.time_slot) slots[row.time_slot] = { total: Number(row.total), done: Number(row.done ?? 0) };
    }

    return {
      items: rows.map((r) => TaskService.mapTask(r)),
      total: Number(totalRow?.total ?? 0),
      page,
      pageSize,
      summary: {
        total: Object.values(byStatus).reduce((sum, value) => sum + value, 0),
        overdue: Number(overdueRow?.total ?? 0),
        byStatus,
        stages,
        completed: (byStatus.completed ?? 0) + (byStatus.verified ?? 0),
        cancelled: byStatus.cancelled ?? 0,
        /** Still open from before the chosen day. */
        olderOpen: Number(olderRow?.total ?? 0),
      },
      slots,
    };
  }

  private static mapTask(r: TaskRow) {
    return {
      id: Number(r.id),
      taskNo: r.task_no,
      title: r.title,
      description: r.description,
      category: r.category,
      priority: r.priority,
      status: r.status,
      progress: Number(r.progress),
      departmentId: r.department_id ? Number(r.department_id) : null,
      departmentName: r.department_name ?? null,
      projectId: r.project_id ? Number(r.project_id) : null,
      projectName: r.project_name ?? null,
      createdBy: Number(r.created_by),
      creatorName: r.creator_name ?? null,
      managerId: r.manager_id ? Number(r.manager_id) : null,
      managerName: r.manager_name ?? null,
      assigneeNames: r.assignee_names ?? null,
      assigneeIds: r.assignee_ids ? String(r.assignee_ids).split(',').map(Number) : [],
      startDate: r.start_date,
      dueDate: r.due_date,
      dueTime: r.due_time,
      estimatedMinutes: r.estimated_minutes === null ? null : Number(r.estimated_minutes),
      recurrence: r.recurrence,
      submittedAt: toIso(r.submitted_at),
      completedAt: toIso(r.completed_at),
      approvedAt: toIso(r.approved_at),
      rejectionReason: r.rejection_reason,
      createdAt: toIso(r.created_at),
      timeSlot: r.time_slot ?? null,
      locationCodes: r.location_codes ?? null,
      requiresEvidence: Boolean(r.requires_evidence),
      evidenceType: r.evidence_type ?? null,
      evidenceFileId: r.evidence_file_id ? Number(r.evidence_file_id) : null,
      requiresMetric: Boolean(r.requires_metric),
      metricLabel: r.metric_label ?? null,
      metricValue: r.metric_value !== null && r.metric_value !== undefined ? Number(r.metric_value) : null,
      metricUnit: r.metric_unit ?? null,
      photoIds: r.photo_ids ? String(r.photo_ids).split(',').map(Number) : [],
      note: r.notes ?? null,
      verificationStatus: r.verification_status ?? 'unverified',
      isOverdue:
        Boolean(r.due_date) &&
        String(r.due_date) < today() &&
        !['completed', 'verified', 'pending_approval', 'cancelled', 'rejected'].includes(r.status),
    };
  }

  static async detail(taskId: number, user: AuthUser) {
    const access = await taskAccessClause(user);
    const row = await queryOne<TaskRow & { instructions: string | null; remarks: string | null }>(
      `SELECT t.*, c.full_name AS creator_name, m.full_name AS manager_name, d.name AS department_name, p.name AS project_name,
              (SELECT GROUP_CONCAT(e.full_name SEPARATOR ', ') FROM task_assignments ta JOIN employees e ON e.id = ta.employee_id WHERE ta.task_id = t.id) AS assignee_names,
              (SELECT GROUP_CONCAT(ta.employee_id) FROM task_assignments ta WHERE ta.task_id = t.id) AS assignee_ids,
              (SELECT GROUP_CONCAT(DISTINCT l.code ORDER BY l.code SEPARATOR ', ')
                 FROM task_assignments ta JOIN employees e ON e.id = ta.employee_id JOIN locations l ON l.id = e.location_id
                WHERE ta.task_id = t.id) AS location_codes
       FROM tasks t
       LEFT JOIN employees c ON c.id = t.created_by
       LEFT JOIN employees m ON m.id = t.manager_id
       LEFT JOIN departments d ON d.id = t.department_id
       LEFT JOIN projects p ON p.id = t.project_id
       WHERE t.id = ? AND t.archived_at IS NULL ${access.clause}`,
      [taskId, ...access.params],
    );
    if (!row) throw ApiError.notFound('Task not found or you do not have access to it.');

    const [assignments, subtasks, comments, timeLogs, attachments, history] = await Promise.all([
      query<{
        id: number;
        employee_id: number;
        full_name: string;
        status: string;
        assigned_at: string;
        accepted_at: string | null;
        started_at: string | null;
        completed_at: string | null;
        time_spent_minutes: number;
        completion_note: string | null;
      }>(
        `SELECT ta.id, ta.employee_id, e.full_name, ta.status, ta.assigned_at, ta.accepted_at, ta.started_at, ta.completed_at,
                ta.time_spent_minutes, ta.completion_note
         FROM task_assignments ta JOIN employees e ON e.id = ta.employee_id WHERE ta.task_id = ? ORDER BY ta.id`,
        [taskId],
      ),
      query<{ id: number; title: string; is_done: number; position: number }>(
        'SELECT id, title, is_done, position FROM task_subtasks WHERE task_id = ? ORDER BY position, id',
        [taskId],
      ),
      query<{ id: number; author_id: number; author_name: string; body: string; created_at: string }>(
        `SELECT tc.id, tc.author_id, e.full_name AS author_name, tc.body, tc.created_at
         FROM task_comments tc JOIN employees e ON e.id = tc.author_id WHERE tc.task_id = ? ORDER BY tc.created_at ASC`,
        [taskId],
      ),
      query<{ id: number; employee_id: number; full_name: string; started_at: string; ended_at: string | null; minutes: number; note: string | null }>(
        `SELECT tl.id, tl.employee_id, e.full_name, tl.started_at, tl.ended_at, tl.minutes, tl.note
         FROM task_time_logs tl JOIN employees e ON e.id = tl.employee_id WHERE tl.task_id = ? ORDER BY tl.started_at DESC`,
        [taskId],
      ),
      query<{ id: number; file_id: number; original_name: string; mime_type: string; size_bytes: number }>(
        `SELECT ta.id, ta.file_id, f.original_name, f.mime_type, f.size_bytes
         FROM task_attachments ta JOIN files f ON f.id = ta.file_id WHERE ta.task_id = ?`,
        [taskId],
      ),
      query<{ id: number; action: string; actor_name: string | null; after_data: unknown; created_at: string }>(
        `SELECT a.id, a.action, e.full_name AS actor_name, a.after_data, a.created_at
         FROM audit_logs a LEFT JOIN employees e ON e.id = a.actor_id
         WHERE a.entity_type = 'task' AND a.entity_id = ?
         ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
        [taskId],
      ).catch(() => []),
    ]);

    const totalLogged = timeLogs.reduce((sum, log) => sum + Number(log.minutes), 0);

    return {
      ...TaskService.mapTask(row),
      description: row.description,
      instructions: row.instructions,
      remarks: row.remarks,
      totalLoggedMinutes: totalLogged,
      assignments: assignments.map((a) => ({
        id: Number(a.id),
        employeeId: Number(a.employee_id),
        employeeName: a.full_name,
        status: a.status,
        assignedAt: toIso(a.assigned_at),
        acceptedAt: toIso(a.accepted_at),
        startedAt: toIso(a.started_at),
        completedAt: toIso(a.completed_at),
        timeSpentMinutes: Number(a.time_spent_minutes),
        completionNote: a.completion_note,
      })),
      subtasks: subtasks.map((s) => ({ id: Number(s.id), title: s.title, isDone: Boolean(s.is_done) })),
      comments: comments.map((c) => ({
        id: Number(c.id),
        authorId: Number(c.author_id),
        authorName: c.author_name,
        body: c.body,
        createdAt: toIso(c.created_at),
      })),
      timeLogs: timeLogs.map((t) => ({
        id: Number(t.id),
        employeeId: Number(t.employee_id),
        employeeName: t.full_name,
        startedAt: toIso(t.started_at),
        endedAt: toIso(t.ended_at),
        minutes: Number(t.minutes),
        note: t.note,
      })),
      attachments,
      history: history.map((h) => {
        let after: Record<string, unknown> = {};
        try {
          after = (typeof h.after_data === 'string' ? JSON.parse(h.after_data) : h.after_data ?? {}) as Record<string, unknown>;
        } catch {
          after = {};
        }
        return {
          id: Number(h.id),
          action: h.action.replace(/^task\./, ''),
          actorName: h.actor_name ?? null,
          status: typeof after.status === 'string' ? after.status : null,
          note: typeof after.note === 'string' ? after.note : null,
          createdAt: toIso(h.created_at),
        };
      }),
    };
  }

  private static async loadForAction(taskId: number, conn?: PoolConnection) {
    const sql = `SELECT * FROM tasks WHERE id = ? AND archived_at IS NULL FOR UPDATE`;
    const row = conn ? await txQueryOne<TaskRow>(conn, sql, [taskId]) : await queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ? AND archived_at IS NULL', [taskId]);
    if (!row) throw ApiError.notFound('Task not found');
    return row;
  }

  static async applyAction(
    taskId: number,
    action: string,
    user: AuthUser,
    payload: {
      status?: string;
      note?: string;
      progress?: number;
      assigneeId?: number;
      completionNote?: string;
      evidenceFileId?: number;
      /** Several photos of the same work. */
      evidenceFileIds?: number[];
      metricValue?: number;
      /** The person cannot see this number. A head may hand in without it and says why in the note. */
      metricUnavailable?: boolean;
      rejectionReason?: string;
    },
    context: { ip?: string; userAgent?: string },
  ): Promise<void> {
    // Role + location scope first: a manager with tasks.approve may only act on tasks in their stores / team.
    await TaskService.assertAccess(taskId, user);
    const task = await TaskService.loadForAction(taskId);
    const assignment = await queryOne<{ id: number; employee_id: number; status: string; started_at: string | null }>(
      'SELECT id, employee_id, status, started_at FROM task_assignments WHERE task_id = ? AND employee_id = ?',
      [taskId, user.id],
    );
    const isManager = Number(task.created_by) === user.id || Number(task.manager_id) === user.id || user.permissions.includes('tasks.approve');
    const isAssignee = Boolean(assignment);
    const before = { status: task.status, progress: Number(task.progress) };
    const transitions: Record<string, string[]> = {
      accept: ['assigned', 'not_started', 'rejected', 'overdue', 'delayed'],
      start: ['assigned', 'not_started', 'acknowledged', 'pending', 'accepted', 'overdue', 'delayed'],
      hold: ['accepted', 'in_progress', 'overdue', 'delayed'],
      resume: ['on_hold'],
      submit: ['accepted', 'acknowledged', 'pending', 'in_progress', 'on_hold', 'overdue', 'delayed'],
      approve: ['pending_approval'], verify: ['pending_approval'],
      reject: ['assigned', 'not_started', 'accepted', 'in_progress', 'overdue', 'delayed', 'pending_approval'],
      progress: ['assigned', 'not_started', 'accepted', 'in_progress', 'overdue', 'delayed'],
      correct: ['pending_approval'],
    };
    if (transitions[action] && !transitions[action].includes(task.status)) {
      throw ApiError.conflict(`Cannot ${action} a task while it is ${task.status}.`);
    }
    if ((action === 'hold' || (action === 'set_status' && payload.status === 'on_hold')) && !payload.note?.trim()) {
      throw ApiError.badRequest('Provide a reason for putting this task on hold.');
    }
    const billPhoto = needsBillPhoto(task);
    const proof = [...new Set([payload.evidenceFileId, ...(payload.evidenceFileIds ?? [])].filter((id): id is number => Boolean(id)))];
    if (proof.length > 0) {
      const files = await query<{ id: number; mime_type: string }>(`SELECT id, mime_type FROM files WHERE id IN (?) AND owner_id = ? AND ${USABLE_FILE_SQL}`, [proof, user.id]);
      if (files.length !== proof.length) throw ApiError.forbidden('The photo must be one that you uploaded yourself. Choose it again.');
      if (billPhoto && files.some((f) => !f.mime_type.startsWith('image/'))) throw ApiError.badRequest('Add photos here, not other files.');
      if (billPhoto && await queryOne('SELECT id FROM task_attachments WHERE file_id IN (?) AND task_id <> ? LIMIT 1', [proof, taskId])) {
        throw ApiError.badRequest('This photo already belongs to another task. Take a new one.');
      }
    }
    const keepProof = async (conn: PoolConnection) => {
      for (const fileId of proof) {
        await conn.query('INSERT INTO task_attachments (task_id, file_id, uploaded_by) SELECT ?, ?, ? FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM task_attachments x WHERE x.task_id = ? AND x.file_id = ?)',
          [taskId, fileId, user.id, taskId, fileId]);
      }
    };
    const noNumber = Boolean(payload.metricUnavailable) && Boolean(user.isSectionHead) && Number(task.requires_metric) === 1;
    if ((action === 'submit' || action === 'correct') && Number(task.requires_metric) === 1) {
      if (noNumber && (payload.completionNote ?? '').trim().length < 5) throw ApiError.badRequest('Write why you cannot give the number.');
      // Adding a photo later on keeps the number that was given.
      const keepsNumber = action === 'correct' && payload.metricValue === undefined && proof.length > 0;
      if (!noNumber && !keepsNumber && !Number.isFinite(payload.metricValue)) throw ApiError.badRequest('Enter the required completion metric.');
    }
    const completionNote = noNumber ? `Number not available: ${payload.completionNote!.trim()}` : payload.completionNote?.trim();

    const closeOpenLog = async (conn: PoolConnection, employeeId: number) => {
      await conn.query(
        `UPDATE task_time_logs SET ended_at = NOW(3), minutes = GREATEST(0, TIMESTAMPDIFF(MINUTE, started_at, NOW(3)))
         WHERE task_id = ? AND employee_id = ? AND ended_at IS NULL`,
        [taskId, employeeId],
      );
      await conn.query(
        `UPDATE task_assignments SET time_spent_minutes =
           (SELECT COALESCE(SUM(minutes),0) FROM task_time_logs WHERE task_id = ? AND employee_id = ?)
         WHERE task_id = ? AND employee_id = ?`,
        [taskId, employeeId, taskId, employeeId],
      );
    };

    switch (action) {
      case 'accept': {
        if (!isAssignee) throw ApiError.forbidden('Only assigned employees can accept this task.');
        if (!['assigned', 'not_started', 'rejected', 'on_hold', 'overdue', 'delayed'].includes(task.status)) {
          throw ApiError.badRequest(`Task cannot be accepted while it is ${task.status}.`);
        }
        await execute('UPDATE task_assignments SET status = ?, accepted_at = COALESCE(accepted_at, NOW(3)) WHERE id = ?', ['accepted', assignment!.id]);
        await execute("UPDATE tasks SET status = 'accepted' WHERE id = ?", [taskId]);
        await NotificationService.notify({
          employeeIds: [Number(task.created_by)],
          type: 'task_update',
          title: 'Task accepted',
          body: `${user.fullName} accepted "${task.title}".`,
          link: `/tasks?task=${taskId}`,
          actorId: user.id,
        });
        break;
      }
      case 'start': {
        if (!isAssignee) throw ApiError.forbidden('Only assigned employees can start this task.');
        if (['completed', 'cancelled', 'pending_approval'].includes(task.status)) {
          throw ApiError.badRequest(`Task cannot be started while it is ${task.status}.`);
        }
        await transaction(async (conn) => {
          const open = await txQuery<{ id: number }>(
            conn,
            'SELECT id FROM task_time_logs WHERE task_id = ? AND employee_id = ? AND ended_at IS NULL',
            [taskId, user.id],
          );
          if (open.length === 0) {
            await conn.query('INSERT INTO task_time_logs (task_id, employee_id, started_at, note) VALUES (?, ?, NOW(3), ?)', [
              taskId,
              user.id,
              payload.note ?? null,
            ]);
          }
          await conn.query('UPDATE task_assignments SET status = ?, started_at = COALESCE(started_at, NOW(3)) WHERE id = ?', [
            'in_progress',
            assignment!.id,
          ]);
          await conn.query("UPDATE tasks SET status = 'in_progress' WHERE id = ?", [taskId]);
        });
        break;
      }
      case 'hold': {
        if (!isAssignee && !isManager) throw ApiError.forbidden('You cannot change this task.');
        await transaction(async (conn) => {
          await closeOpenLog(conn, isAssignee ? user.id : Number(task.manager_id ?? task.created_by));
          await conn.query("UPDATE tasks SET status = 'on_hold' WHERE id = ?", [taskId]);
          if (isAssignee) await conn.query("UPDATE task_assignments SET status = 'on_hold' WHERE id = ?", [assignment!.id]);
        });
        break;
      }
      case 'resume': {
        if (!isAssignee) throw ApiError.forbidden('Only the assignee can resume this task.');
        await transaction(async (conn) => {
          await conn.query('INSERT INTO task_time_logs (task_id, employee_id, started_at) VALUES (?, ?, NOW(3))', [taskId, user.id]);
          await conn.query("UPDATE tasks SET status = 'in_progress' WHERE id = ?", [taskId]);
          await conn.query("UPDATE task_assignments SET status = 'in_progress' WHERE id = ?", [assignment!.id]);
        });
        break;
      }
      case 'progress': {
        if (!isAssignee && !isManager) throw ApiError.forbidden('You cannot update this task.');
        const progress = Math.max(0, Math.min(100, Number(payload.progress ?? task.progress)));
        if (isAssignee) {
          await execute("UPDATE tasks SET progress = ?, status = IF(status IN ('assigned','accepted','not_started','delayed'), 'in_progress', status) WHERE id = ?", [
            progress,
            taskId,
          ]);
        } else {
          await execute('UPDATE tasks SET progress = ? WHERE id = ?', [progress, taskId]);
        }
        if (payload.note) {
          await execute('INSERT INTO task_comments (task_id, author_id, body) VALUES (?, ?, ?)', [taskId, user.id, payload.note]);
        }
        break;
      }
      case 'submit': {
        if (!isAssignee) throw ApiError.forbidden('Only the assignee can submit this task.');
        if (!payload.completionNote || payload.completionNote.trim().length < 5) {
          throw ApiError.badRequest('Describe the completed work before submitting for approval.');
        }
        if (billPhoto && proof.length === 0 && !task.evidence_file_id) throw ApiError.badRequest('Add at least one photo before you finish this task.');
        // Section and department heads may add any other photo, but do not have to.
        if (!user.isSectionHead && Number(task.requires_evidence) === 1 && proof.length === 0 && !task.evidence_file_id) {
          throw ApiError.badRequest('This SOP task needs proof (photo or document) before it can be submitted.');
        }
        await transaction(async (conn) => {
          await closeOpenLog(conn, user.id);
          await conn.query(
            `UPDATE task_assignments SET status = 'pending_approval', completed_at = NOW(3), completion_note = ? WHERE id = ?`,
            [completionNote, assignment!.id],
          );
          await conn.query(
            `UPDATE tasks SET 
              status = 'pending_approval', 
              submitted_at = NOW(3), 
              progress = 100, 
              rejection_reason = NULL,
              evidence_file_id = COALESCE(?, evidence_file_id),
              metric_value = IF(?, NULL, COALESCE(?, metric_value))
             WHERE id = ?`,
            [proof[0] ?? null, noNumber ? 1 : 0, payload.metricValue ?? null, taskId],
          );
          await keepProof(conn);
        });
        await NotificationService.notify({
          employeeIds: [Number(task.created_by), ...(task.manager_id ? [Number(task.manager_id)] : [])],
          type: 'task_update',
          title: 'Task awaiting your approval',
          body: `${user.fullName} submitted "${task.title}" for review.`,
          link: `/tasks?task=${taskId}`,
          priority: 'high',
          actorId: user.id,
        });
        break;
      }
      case 'correct': {
        // Like the closing figures: today's and yesterday's answers can be put right until the manager has checked them.
        if (!isAssignee) throw ApiError.forbidden('Only the person who did this task can change the answer.');
        if (!correctable(task)) throw ApiError.badRequest('Only answers of today and yesterday can be changed. Ask your manager to send this one back.');
        await transaction(async (conn) => {
          const [locked] = await conn.query<RowDataPacket[]>('SELECT status, metric_value FROM tasks WHERE id = ? FOR UPDATE', [taskId]);
          if (locked[0]?.status !== 'pending_approval') throw ApiError.conflict('Your manager has already checked this task.');
          await conn.query('UPDATE tasks SET evidence_file_id = COALESCE(?, evidence_file_id), metric_value = IF(?, NULL, COALESCE(?, metric_value)) WHERE id = ?',
            [proof[0] ?? null, noNumber ? 1 : 0, payload.metricValue ?? null, taskId]);
          if (completionNote) await conn.query('UPDATE task_assignments SET completion_note = ? WHERE id = ?', [completionNote, assignment!.id]);
          await keepProof(conn);
          const was = locked[0].metric_value === null ? 'no number' : Number(locked[0].metric_value);
          const now = noNumber ? 'no number' : payload.metricValue ?? was;
          await conn.query("INSERT INTO task_history (task_id, actor_id, event_type, from_status, to_status, notes) VALUES (?, ?, 'correct', 'pending_approval', 'pending_approval', ?)",
            [taskId, user.id, Number(task.requires_metric) === 1 && was !== now ? `Answer changed from ${was} to ${now}` : proof.length > 0 ? `${proof.length} photo(s) added` : 'Answer changed']);
        });
        break;
      }
      case 'verify':
      case 'approve': {
        if (!isManager) throw ApiError.forbidden('Only the allocating manager or supervisor can approve/verify this task.');
        if (!['pending_approval', 'in_progress', 'completed'].includes(task.status)) {
          throw ApiError.badRequest('Only submitted or in-progress tasks can be approved.');
        }
        await transaction(async (conn) => {
          await conn.query(
            "UPDATE tasks SET status = 'completed', verification_status = 'verified', progress = 100, completed_at = COALESCE(completed_at, NOW(3)), approved_at = NOW(3), approved_by = ? WHERE id = ?",
            [user.id, taskId],
          );
          await conn.query("UPDATE task_assignments SET status = 'completed', completed_at = COALESCE(completed_at, NOW(3)) WHERE task_id = ?", [taskId]);
          await closeOpenLog(conn, user.id);
        });
        const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [taskId]);
        await NotificationService.notify({
          employeeIds: [...new Set([...assignees.map((a) => Number(a.employee_id)), Number(task.created_by)])],
          type: 'task_update',
          title: 'Task verified & approved',
          body: `Your work on "${task.title}" was verified and approved.`,
          link: `/tasks?task=${taskId}`,
          actorId: user.id,
        });
        await TaskService.createNextRecurrence(task, user);
        break;
      }
      case 'reject': {
        if (!isManager && !isAssignee) throw ApiError.forbidden('Only an assignee or authorized manager can reject this task.');
        const reason = (payload.rejectionReason || payload.note || '').trim();
        if (reason.length < 3) throw ApiError.badRequest('A rejection reason must be provided.');
        await transaction(async (conn) => {
          await conn.query(
            "UPDATE tasks SET status = 'rejected', verification_status = 'rejected', rejection_reason = ?, submitted_at = NULL, progress = 50 WHERE id = ?",
            [reason, taskId],
          );
          await conn.query("UPDATE task_assignments SET status = 'rejected' WHERE task_id = ?", [taskId]);
          await conn.query('INSERT INTO task_comments (task_id, author_id, body) VALUES (?, ?, ?)', [
            taskId,
            user.id,
            `Task Rejected: ${reason}`,
          ]);
        });
        const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [taskId]);
        await NotificationService.notify({
          employeeIds: [...new Set([...assignees.map((a) => Number(a.employee_id)), Number(task.created_by)])],
          type: 'task_update',
          title: 'Task rejected - correction needed',
          body: `"${task.title}" was rejected: ${reason}`,
          link: `/tasks?task=${taskId}`,
          priority: 'high',
          actorId: user.id,
        });
        break;
      }
      case 'escalate': {
        if (!isAssignee && !isManager) throw ApiError.forbidden('Only the assignee or the allocating manager can escalate this task.');
        const escalationNote = (payload.note || 'Task escalated for immediate supervisor resolution.').trim();
        await transaction(async (conn) => {
          await conn.query(
            "UPDATE tasks SET status = 'escalated', verification_status = 'escalated', priority = 'critical' WHERE id = ?",
            [taskId],
          );
          await conn.query('INSERT INTO task_comments (task_id, author_id, body) VALUES (?, ?, ?)', [
            taskId,
            user.id,
            `CRITICAL ESCALATION: ${escalationNote}`,
          ]);
        });
        const managerIds = [Number(task.created_by), ...(task.manager_id ? [Number(task.manager_id)] : [])];
        await NotificationService.notify({
          employeeIds: managerIds,
          type: 'task_update',
          title: 'CRITICAL: Task Escalated',
          body: `"${task.title}" was escalated by ${user.fullName}: ${escalationNote}`,
          link: `/tasks?task=${taskId}`,
          priority: 'critical',
          actorId: user.id,
        });
        break;
      }
      case 'request_changes': {
        if (!isManager) throw ApiError.forbidden('Only the allocating manager can request changes.');
        if (!payload.note) throw ApiError.badRequest('Explain what needs to change.');
        await execute(
          "UPDATE tasks SET status = 'in_progress', rejection_reason = ?, submitted_at = NULL, progress = 80 WHERE id = ?",
          [payload.note.slice(0, 255), taskId],
        );
        await execute("UPDATE task_assignments SET status = 'in_progress' WHERE task_id = ?", [taskId]);
        await execute('INSERT INTO task_comments (task_id, author_id, body) VALUES (?, ?, ?)', [taskId, user.id, payload.note]);
        const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [taskId]);
        await NotificationService.notify({
          employeeIds: [...new Set([...assignees.map((a) => Number(a.employee_id)), Number(task.created_by)])],
          type: 'task_update',
          title: 'Changes requested',
          body: `"${task.title}" needs revision: ${payload.note}`,
          link: `/tasks?task=${taskId}`,
          priority: 'high',
          actorId: user.id,
        });
        break;
      }
      case 'reassign': {
        if (!isManager) throw ApiError.forbidden('Only the allocating manager can reassign tasks.');
        if (!payload.assigneeId) throw ApiError.badRequest('Select an employee to reassign to.');
        await assertNoSuperAdmin([payload.assigneeId]);
        await assertCanAllocateTo(user, payload.assigneeId);
        await transaction(async (conn) => {
          await conn.query('DELETE FROM task_assignments WHERE task_id = ? AND status = ?', [taskId, 'assigned']);
          const existing = await txQuery<{ id: number }>(conn, 'SELECT id FROM task_assignments WHERE task_id = ? AND employee_id = ?', [
            taskId,
            payload.assigneeId,
          ]);
          if (existing.length === 0) {
            await conn.query("INSERT INTO task_assignments (task_id, employee_id, assigned_by, status) VALUES (?, ?, ?, 'assigned')", [
              taskId,
              payload.assigneeId,
              user.id,
            ]);
          }
          await conn.query("UPDATE tasks SET status = 'assigned', progress = 0 WHERE id = ?", [taskId]);
        });
        await recordAudit({
          actorId: user.id,
          action: 'task.reassigned',
          entityType: 'task',
          entityId: taskId,
          before: { assignees: 'previous' },
          after: { assigneeId: payload.assigneeId },
          ip: context.ip,
          userAgent: context.userAgent,
        });
        await NotificationService.notify({
          employeeIds: [payload.assigneeId],
          type: 'task_assigned',
          title: 'Task reassigned to you',
          body: `${user.fullName} reassigned "${task.title}" to you.`,
          link: `/tasks?task=${taskId}`,
          priority: 'high',
          actorId: user.id,
        });
        break;
      }
      case 'cancel': {
        if (!isManager) throw ApiError.forbidden('Only the allocating manager can cancel this task.');
        await execute("UPDATE tasks SET status = 'cancelled' WHERE id = ?", [taskId]);
        const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [taskId]);
        await NotificationService.notify({
          employeeIds: [...new Set([...assignees.map((a) => Number(a.employee_id)), Number(task.created_by)])],
          type: 'task_update',
          title: 'Task cancelled',
          body: `"${task.title}" was cancelled.`,
          link: `/tasks?task=${taskId}`,
          actorId: user.id,
        });
        break;
      }
      case 'reopen': {
        if (!isManager) throw ApiError.forbidden('Only the allocating manager can reopen a task.');
        await execute("UPDATE tasks SET status = 'in_progress', progress = 50, completed_at = NULL, approved_at = NULL WHERE id = ?", [taskId]);
        await execute("UPDATE task_assignments SET status = 'in_progress', completed_at = NULL WHERE task_id = ?", [taskId]);
        break;
      }
      case 'set_status': {
        const nextStatus = payload.status;
        const validStatuses = ['assigned', 'accepted', 'in_progress', 'on_hold', 'pending_approval', 'completed', 'cancelled'];
        if (!nextStatus || !validStatuses.includes(nextStatus)) {
          throw ApiError.badRequest('Invalid target status.');
        }
        if (!isAssignee && !isManager) {
          throw ApiError.forbidden('You are not authorized to update this task status.');
        }
        // Verification and cancellation are manager decisions; submission must go through "submit" (note + proof).
        if (['completed', 'cancelled'].includes(nextStatus) && !isManager) {
          throw ApiError.forbidden('Only the allocating manager can mark this task completed or cancelled.');
        }
        if (nextStatus === 'pending_approval' && !isManager) {
          throw ApiError.badRequest('Use "Submit for verification" so the completion note and proof are recorded.');
        }
        const mappedAction: Record<string, string> = { assigned: 'reopen', accepted: 'accept', in_progress: task.status === 'on_hold' ? 'resume' : 'start', on_hold: 'hold', pending_approval: 'submit', completed: 'approve', cancelled: 'cancel' };
        return TaskService.applyAction(taskId, mappedAction[nextStatus] as typeof action, user, payload, context);
      }
      default:
        throw ApiError.badRequest('Unsupported task action');
    }

    const detail = await TaskService.detail(taskId, user);
    await recordAudit({
      actorId: user.id,
      action: `task.${action}`,
      entityType: 'task',
      entityId: taskId,
      before,
      after: {
        status: detail.status,
        progress: detail.progress,
        note: payload.note ?? payload.rejectionReason ?? payload.completionNote ?? null,
      },
      ip: context.ip,
      userAgent: context.userAgent,
    });

    if (isAssignee && !['accept', 'submit', 'reject'].includes(action)) {
      await NotificationService.notify({ employeeIds: [...new Set([detail.createdBy, ...(detail.managerId ? [detail.managerId] : [])])].filter((id) => id !== user.id), type: 'task_update', title: action === 'correct' ? 'Task answer changed' : 'Task status updated', body: action === 'correct' ? `${user.fullName} changed the answer of "${detail.title}". It still waits for your check.` : `${user.fullName}: ${detail.title} — ${detail.status}`, link: `/tasks?task=${taskId}`, actorId: user.id });
    }
    emitToEmployees([...detail.assigneeIds, detail.createdBy, ...(detail.managerId ? [detail.managerId] : [])].filter(Boolean), 'task:updated', {
      id: taskId,
      status: detail.status,
    });
  }

  private static async createNextRecurrence(task: TaskRow, actor: AuthUser): Promise<void> {
    if (!task.recurrence || task.recurrence === 'none' || !task.due_date) return;
    const step = task.recurrence === 'daily' ? 1 : task.recurrence === 'weekly' ? 7 : 0;
    let nextDue: string;
    if (task.recurrence === 'monthly') {
      const [y, m, d] = String(task.due_date).split('-').map(Number);
      const date = new Date(Date.UTC(y, m, d));
      date.setUTCMonth(date.getUTCMonth() + 1);
      nextDue = date.toISOString().slice(0, 10);
    } else {
      nextDue = addDays(String(task.due_date), step);
    }
    if (task.recurrence_end_date && nextDue > String(task.recurrence_end_date)) return;

    const had = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [task.id]);
    const assignees = (await withoutSuperAdmin(had.map((a) => Number(a.employee_id)))).map((employee_id) => ({ employee_id }));
    if (had.length > 0 && assignees.length === 0) return;
    const seqRow = await queryOne<{ setting_value: string }>("SELECT setting_value FROM system_settings WHERE setting_key = 'task_no_seq'");
    const nextNo = Number(seqRow?.setting_value ?? 0) + 1;
    await execute(
      `INSERT INTO tasks (task_no, title, description, category, department_id, project_id, priority, status, created_by, manager_id,
        start_date, due_date, due_time, estimated_minutes, instructions, remarks, recurrence, recurrence_end_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'assigned', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `TSK-${String(nextNo).padStart(5, '0')}`,
        task.title,
        task.description,
        task.category,
        task.department_id,
        task.project_id,
        task.priority,
        task.created_by,
        task.manager_id,
        nextDue,
        nextDue,
        task.due_time,
        task.estimated_minutes,
        task.instructions,
        task.remarks,
        task.recurrence,
        task.recurrence_end_date,
      ],
    );
    await execute("UPDATE system_settings SET setting_value = ? WHERE setting_key = 'task_no_seq'", [String(nextNo)]);
    const created = await queryOne<{ id: number }>('SELECT id FROM tasks WHERE task_no = ?', [`TSK-${String(nextNo).padStart(5, '0')}`]);
    if (created) {
      for (const a of assignees) {
        await execute(
          `INSERT INTO task_assignments (task_id, employee_id, assigned_by, status) VALUES (?, ?, ?, 'assigned')`,
          [created.id, a.employee_id, actor.id],
        );
      }
      await NotificationService.notify({
        employeeIds: assignees.map((a) => Number(a.employee_id)),
        type: 'task_assigned',
        title: 'Recurring task scheduled',
        body: `Next occurrence of "${task.title}" is due ${nextDue}.`,
        link: `/tasks?task=${created.id}`,
        actorId: actor.id,
      });
    }
  }

  static async addComment(taskId: number, user: AuthUser, body: string): Promise<void> {
    await TaskService.detail(taskId, user); // access check
    if (!body.trim()) throw ApiError.badRequest('Comment cannot be empty');
    await execute('INSERT INTO task_comments (task_id, author_id, body) VALUES (?, ?, ?)', [taskId, user.id, body.trim()]);
    const rows = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [taskId]);
    const detail = await queryOne<{ created_by: number; title: string }>('SELECT created_by, title FROM tasks WHERE id = ?', [taskId]);
    const recipients = new Set<number>(rows.map((r) => Number(r.employee_id)));
    if (detail) recipients.add(Number(detail.created_by));
    recipients.delete(user.id);
    await NotificationService.notify({
      employeeIds: [...recipients],
      type: 'task_comment',
      title: 'New task comment',
      body: `${user.fullName} commented on "${detail?.title ?? 'a task'}".`,
      link: `/tasks?task=${taskId}`,
      actorId: user.id,
    });
  }

  static async toggleSubtask(taskId: number, subtaskId: number, user: AuthUser): Promise<void> {
    await TaskService.detail(taskId, user);
    await execute('UPDATE task_subtasks SET is_done = 1 - is_done WHERE id = ? AND task_id = ?', [subtaskId, taskId]);
  }

  static async addSubtask(taskId: number, user: AuthUser, title: string): Promise<void> {
    await TaskService.detail(taskId, user);
    const result = await execute('INSERT INTO task_subtasks (task_id, title) VALUES (?, ?)', [taskId, title]);
    await execute('UPDATE task_subtasks SET position = ? WHERE id = ?', [result.insertId, result.insertId]);
  }

  static async logTime(taskId: number, user: AuthUser, minutes: number, note?: string): Promise<void> {
    await TaskService.detail(taskId, user);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) throw ApiError.badRequest('Enter valid minutes (1-1440).');
    await execute(
      `INSERT INTO task_time_logs (task_id, employee_id, started_at, ended_at, minutes, note, is_manual)
       VALUES (?, ?, DATE_SUB(NOW(3), INTERVAL ? MINUTE), NOW(3), ?, ?, 1)`,
      [taskId, user.id, minutes, minutes, note ?? null],
    );
    await execute(
      `UPDATE task_assignments SET time_spent_minutes =
         (SELECT COALESCE(SUM(minutes),0) FROM task_time_logs WHERE task_id = ? AND employee_id = ?)
       WHERE task_id = ? AND employee_id = ?`,
      [taskId, user.id, taskId, user.id],
    );
  }

  static async stats(user: AuthUser) {
    const access = await taskAccessClause(user);
    const row = await queryOne<{
      total: number;
      active: number;
      completed: number;
      pending: number;
      overdue: number;
      pending_approval: number;
    }>(
      `SELECT COUNT(*) AS total,
              SUM(t.status IN ('assigned','accepted','in_progress','on_hold','not_started')) AS active,
              SUM(t.status = 'completed') AS completed,
              SUM(t.status IN ('assigned','accepted','in_progress','on_hold','not_started','pending_approval')) AS pending,
              SUM(t.due_date < CURDATE() AND t.status NOT IN ('completed','pending_approval','cancelled','rejected')) AS overdue,
              SUM(t.status = 'pending_approval') AS pending_approval
       FROM tasks t WHERE t.archived_at IS NULL ${access.clause.replace(/^ AND /, ' AND ')}`,
      access.params,
    );
    return {
      total: Number(row?.total ?? 0),
      active: Number(row?.active ?? 0),
      completed: Number(row?.completed ?? 0),
      pending: Number(row?.pending ?? 0),
      overdue: Number(row?.overdue ?? 0),
      awaitingApproval: Number(row?.pending_approval ?? 0),
    };
  }

  /** Marks tasks past their due date as overdue and notifies once per task per day. */
  static async markOverdue(): Promise<number> {
    // Work that was handed in and waits for a check is not overdue. Earlier versions marked it so, and nobody could check it any more.
    await execute(
      `UPDATE tasks t SET t.status = 'pending_approval'
       WHERE t.archived_at IS NULL AND t.status = 'overdue'
         AND EXISTS (SELECT 1 FROM task_assignments a WHERE a.task_id = t.id AND a.status = 'pending_approval')`,
    );
    const rows = await query<{ id: number; title: string; created_by: number; manager_id: number | null; generated_key: string | null }>(
      `SELECT id, title, created_by, manager_id, generated_key FROM tasks
       WHERE archived_at IS NULL AND due_date < CURDATE() AND status NOT IN ('completed','pending_approval','cancelled','rejected','overdue')
         AND ${notABillerTask('tasks')}
       LIMIT 500`,
    );
    const daily = new Map<number, number>();
    for (const row of rows) {
      await execute("UPDATE tasks SET status = 'overdue' WHERE id = ?", [row.id]);
      const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [row.id]);
      if (row.generated_key) {
        for (const a of assignees) daily.set(Number(a.employee_id), (daily.get(Number(a.employee_id)) ?? 0) + 1);
        continue;
      }
      const recipients = new Set<number>(assignees.map((a) => Number(a.employee_id)));
      recipients.add(Number(row.created_by));
      if (row.manager_id) recipients.add(Number(row.manager_id));
      await NotificationService.notify({
        employeeIds: [...recipients],
        type: 'task_overdue',
        title: 'Task overdue',
        body: `"${row.title}" is past its due date.`,
        link: `/tasks?task=${row.id}`,
        priority: 'high',
        dedupeKey: `overdue:${row.id}:${today()}`,
      });
    }
    // A day's unfinished daily tasks: one message per person, not one per task.
    for (const [employeeId, count] of daily) {
      await NotificationService.notify({
        employeeIds: [employeeId],
        type: 'task_overdue',
        title: `${count} daily task(s) overdue`,
        body: `${count} of your daily tasks were not finished on time. Please finish them or tell your manager.`,
        link: '/tasks',
        priority: 'high',
        dedupeKey: `daily_overdue:${employeeId}:${today()}`,
      });
    }
    return rows.length;
  }

  /** Reminds assignees about work due tomorrow. */
  static async dueTomorrowReminders(): Promise<number> {
    const rows = await query<{ id: number; title: string; employee_id: number }>(
      `SELECT t.id, t.title, ta.employee_id FROM tasks t
       JOIN task_assignments ta ON ta.task_id = t.id
       WHERE t.archived_at IS NULL AND t.due_date = DATE_ADD(CURDATE(), INTERVAL 1 DAY)
         AND t.status NOT IN ('completed','cancelled','rejected')`,
    );
    for (const row of rows) {
      await NotificationService.notify({
        employeeIds: [Number(row.employee_id)],
        type: 'task_due',
        title: 'Task due tomorrow',
        body: `"${row.title}" is due tomorrow.`,
        link: `/tasks?task=${row.id}`,
        priority: 'normal',
        dedupeKey: `due_tomorrow:${row.id}:${today()}`,
      });
    }
    return rows.length;
  }

  static async update(
    taskId: number,
    actor: AuthUser,
    input: {
      title?: string;
      description?: string;
      priority?: 'low' | 'medium' | 'high' | 'critical';
      category?: string;
      timeSlot?: string;
      dueDate?: string;
      proofRequired?: boolean;
      status?: string;
      assigneeIds?: number[];
    },
    context: { ip?: string; userAgent?: string } = {},
  ) {
    const existing = await queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ? AND archived_at IS NULL', [taskId]);
    if (!existing) throw ApiError.notFound('Task not found');
    if (input.assigneeIds?.length) await assertNoSuperAdmin(input.assigneeIds);

    const updates: string[] = [];
    const params: unknown[] = [];

    if (input.title !== undefined) {
      updates.push('title = ?');
      params.push(input.title.trim());
    }
    if (input.description !== undefined) {
      updates.push('description = ?');
      params.push(input.description.trim());
    }
    if (input.priority !== undefined) {
      updates.push('priority = ?');
      params.push(input.priority);
    }
    if (input.category !== undefined) {
      updates.push('category = ?');
      params.push(input.category.trim());
    }
    if (input.timeSlot !== undefined) {
      updates.push('time_slot = ?');
      params.push(input.timeSlot.trim());
    }
    if (input.dueDate !== undefined) {
      updates.push('due_date = ?');
      params.push(input.dueDate);
    }
    if (input.proofRequired !== undefined) {
      updates.push('proof_required = ?');
      params.push(input.proofRequired ? 1 : 0);
    }
    if (input.status !== undefined) {
      updates.push('status = ?');
      params.push(input.status);
    }

    if (updates.length > 0) {
      params.push(taskId);
      await execute(`UPDATE tasks SET ${updates.join(', ')} WHERE id = ?`, params);
    }

    if (input.assigneeIds && Array.isArray(input.assigneeIds)) {
      await execute('DELETE FROM task_assignments WHERE task_id = ?', [taskId]);
      for (const empId of input.assigneeIds) {
        await execute('INSERT IGNORE INTO task_assignments (task_id, employee_id, role, status) VALUES (?, ?, ?, ?)', [
          taskId,
          empId,
          'assignee',
          input.status ?? existing.status ?? 'assigned',
        ]);
      }
    }

    const detail = await TaskService.detail(taskId, actor);
    emitToEmployees([...detail.assigneeIds, detail.createdBy, ...(detail.managerId ? [detail.managerId] : []), actor.id].filter(Boolean), 'task:updated', {
      id: taskId,
      status: detail.status,
    });

    return detail;
  }

  static async delete(
    taskId: number,
    actor: AuthUser,
    context: { ip?: string; userAgent?: string } = {},
  ) {
    const existing = await queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ?', [taskId]);
    if (!existing) throw ApiError.notFound('Task not found');
    // A generated daily task belongs to the SOP, not to the person who received it.
    const own = Number(existing.created_by) === actor.id && !(existing as { generated_key?: string | null }).generated_key;
    if (actor.roleSlug !== 'super_admin' && !own) {
      throw ApiError.forbidden('Only the person who created this task, or the Super Admin, can delete it.');
    }

    await transaction(async (conn) => {
      await conn.query('DELETE FROM task_time_logs WHERE task_id = ?', [taskId]);
      await conn.query('DELETE FROM task_subtasks WHERE task_id = ?', [taskId]);
      await conn.query('DELETE FROM task_comments WHERE task_id = ?', [taskId]);
      await conn.query('DELETE FROM task_assignments WHERE task_id = ?', [taskId]);
      await conn.query('DELETE FROM tasks WHERE id = ?', [taskId]);
    });

    emitToEmployees([Number(existing.created_by), actor.id].filter(Boolean), 'task:deleted', { id: taskId });

    return { success: true, id: taskId };
  }

  static async purgeAllTasks(
    actor: AuthUser,
    context: { ip?: string; userAgent?: string } = {},
  ) {
    if (actor.roleSlug !== 'super_admin') {
      throw new ApiError(403, 'Only the Super Admin can clear all task records.');
    }

    await transaction(async (conn) => {
      // Foreign keys stay on: deleting the tasks then also removes their history and deadline
      // extensions, and a failure cannot leave a pooled connection with the checks switched off.
      await conn.query('DELETE FROM task_time_logs WHERE id > 0');
      await conn.query('DELETE FROM task_attachments WHERE id > 0');
      await conn.query('DELETE FROM task_comments WHERE id > 0');
      await conn.query('DELETE FROM task_subtasks WHERE id > 0');
      await conn.query('DELETE FROM task_assignments WHERE task_id > 0');
      await conn.query('DELETE FROM store_daily_checkpoints WHERE id > 0');
      await conn.query('DELETE FROM employee_daily_performance WHERE id > 0');
      await conn.query('UPDATE tickets SET related_task_id = NULL WHERE related_task_id IS NOT NULL');
      try {
        await conn.query('UPDATE internal_module_activity SET related_task_id = NULL WHERE related_task_id IS NOT NULL');
      } catch {
        // Table internal_module_activity might be absent in some database environments
      }
      await conn.query('UPDATE tasks SET parent_task_id = NULL WHERE parent_task_id IS NOT NULL');
      await conn.query('DELETE FROM tasks WHERE id > 0');
    });

    await recordAudit({
      actorId: actor.id,
      action: 'task.purge_all',
      entityType: 'tasks',
      entityId: 0,
      after: { actorEmail: actor.email, actorRole: actor.roleSlug },
      ip: context.ip, userAgent: context.userAgent,
    });

    const { broadcastEvent } = await import('../realtime/io.js');
    broadcastEvent('tasks:purged', { purgedBy: actor.id, at: new Date().toISOString() });

    return { success: true, message: 'All task data has been removed from the database.' };
  }
}

