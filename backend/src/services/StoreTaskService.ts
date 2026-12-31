import { assertNoSuperAdmin, withoutSuperAdmin } from '../lib/superAdmin.js';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { execute, nextSequence, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { needsBillPhoto, notABillerTask } from '../lib/billing.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import {
  allowedLocationIds,
  assertCanAllocateTo,
  assertDepartmentAccess,
  assertLocationAccess,
  assertSectionAccess,
  locationEmployeeIds,
  structuralScope,
} from '../lib/scope.js';
import { NotificationService } from './NotificationService.js';
import type { AuthUser } from './AuthService.js';

export type TaskTargetType =
  | 'employee'
  | 'department'
  | 'section_supervisors'
  | 'department_heads'
  | 'floor_supervisors'
  | 'operational_managers'
  | 'designation';

/** One task is created per group; everyone in the group shares it. */
interface RecipientGroup { departmentId: number | null; employeeIds: number[] }

interface TargetInput {
  targetType: TaskTargetType;
  assigneeIds?: number[];
  locationId: number;
  departmentId?: number | null;
  /** Several departments at once: their heads, all their staff, or people with a designation. */
  departmentIds?: number[];
  designation?: string | null;
  sectionId?: number | null;
  floorId?: number | null;
}

export type StoreTaskStatus =
  | 'assigned'
  | 'acknowledged'
  | 'in_progress'
  | 'pending'
  | 'completed'
  | 'overdue'
  | 'cancelled';

export interface StoreTaskFilters {
  locationId?: number;
  departmentId?: number;
  designation?: string;
  /** Part of an assignee's name or employee code. */
  person?: string;
  status?: string;
  date?: string;
}

/** Finished, stopped or waiting for the manager: a passed due date no longer makes these overdue. */
const CLOSED = ['completed', 'cancelled', 'verified', 'approved', 'rejected', 'pending_approval'];
const OVERDUE = `t.status NOT IN (${CLOSED.map((status) => `'${status}'`).join(',')}) AND t.due_date < ?`;

function assertTaskAssigner(user: AuthUser): void {
  const perms = user.permissions ?? [];
  if (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('tasks.assign') ||
    perms.includes('tasks.create') ||
    (user.roleLevel ?? 0) >= 30
  ) {
    return;
  }
  throw ApiError.forbidden('You do not have permission to assign tasks.');
}

function isManagerRole(user: AuthUser): boolean {
  const perms = user.permissions ?? [];
  return (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('tasks.view.all') ||
    perms.includes('tasks.approve') ||
    (user.roleLevel ?? 0) >= 35
  );
}

export class StoreTaskService {
  private static async resolveGroups(actor: AuthUser, input: TargetInput): Promise<RecipientGroup[]> {
    if (input.targetType === 'employee') await assertNoSuperAdmin(input.assigneeIds ?? []);
    const groups = await this.everyoneIn(actor, input);
    for (const group of groups) {
      group.employeeIds = await withoutSuperAdmin(group.employeeIds);
      if (group.employeeIds.length === 0) throw ApiError.badRequest('Only the Super Admin was found for this choice, and they get no tasks. Choose someone else.');
    }
    return groups;
  }

  private static async everyoneIn(actor: AuthUser, input: TargetInput): Promise<RecipientGroup[]> {
    const departmentIds = [...new Set(input.departmentIds ?? [])];
    if (input.targetType === 'designation') {
      const title = input.designation?.trim();
      if (!title) throw ApiError.badRequest('Choose a designation.');
      await assertLocationAccess(actor, input.locationId);
      for (const id of departmentIds) await assertDepartmentAccess(actor, id);
      const rows = await query<{ id: number }>(
        `SELECT e.id FROM employees e JOIN designations d ON d.id = e.designation_id
         WHERE e.location_id = ? AND e.status = 'active' AND d.title = ? ${departmentIds.length ? 'AND e.department_id IN (?)' : ''} ORDER BY e.full_name`,
        departmentIds.length ? [input.locationId, title, departmentIds] : [input.locationId, title],
      );
      // A head who may only see one department cannot reach the rest of the store this way.
      const visible = await locationEmployeeIds(actor);
      const employeeIds = rows.map((r) => Number(r.id)).filter((id) => visible === null || visible.includes(id));
      if (employeeIds.length === 0) throw ApiError.badRequest(`Nobody with the designation ${title} was found for this choice.`);
      return [{ departmentId: departmentIds.length === 1 ? departmentIds[0] : null, employeeIds }];
    }
    if (departmentIds.length > 0 && (input.targetType === 'department' || input.targetType === 'department_heads')) {
      const groups: RecipientGroup[] = [];
      for (const departmentId of departmentIds) {
        try {
          groups.push({ departmentId, employeeIds: await this.resolveTargetEmployees(actor, { ...input, departmentId, sectionId: null }) });
        } catch (err) {
          if (!(err instanceof ApiError) || err.status !== 400) throw err;
          const dept = await queryOne<{ name: string }>('SELECT name FROM departments WHERE id = ?', [departmentId]);
          throw ApiError.badRequest(input.targetType === 'department_heads'
            ? `${dept?.name ?? 'A department'} has no head. Set a head first, or leave this department out.`
            : `Nobody works in ${dept?.name ?? 'one of the departments'}. Leave this department out.`);
        }
      }
      return groups;
    }
    return [{ departmentId: input.departmentId ?? null, employeeIds: await this.resolveTargetEmployees(actor, input) }];
  }

  /** Who would receive a task, by name, before it is saved. */
  static async previewRecipients(actor: AuthUser, input: TargetInput) {
    assertTaskAssigner(actor);
    const groups = await this.resolveGroups(actor, input);
    const ids = [...new Set(groups.flatMap((g) => g.employeeIds))];
    const rows = await query<{ id: number; full_name: string; employee_code: string; designation: string | null; department: string | null }>(
      `SELECT e.id, e.full_name, e.employee_code, dg.title AS designation, d.name AS department FROM employees e
       LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id WHERE e.id IN (?) ORDER BY e.full_name`, [ids]);
    return {
      total: ids.length,
      tasks: groups.length,
      people: rows.map((r) => ({ id: Number(r.id), name: String(r.full_name), code: String(r.employee_code), designation: r.designation, department: r.department })),
    };
  }

  private static async resolveTargetEmployees(
    actor: AuthUser,
    input: {
      targetType: TaskTargetType;
      assigneeIds?: number[];
      locationId: number;
      departmentId?: number | null;
      sectionId?: number | null;
      floorId?: number | null;
    },
  ): Promise<number[]> {
    await assertLocationAccess(actor, input.locationId);
    if (input.departmentId) await assertDepartmentAccess(actor, input.departmentId);
    if (input.sectionId) await assertSectionAccess(actor, input.sectionId);

    if (input.targetType === 'employee') {
      const ids = [...new Set(input.assigneeIds ?? [])];
      if (ids.length === 0) throw ApiError.badRequest('Select at least one employee.');
      for (const id of ids) {
        const emp = await queryOne<{ id: number; status: string }>(
          'SELECT id, status FROM employees WHERE id = ?',
          [id],
        );
        if (!emp || emp.status !== 'active') throw ApiError.badRequest('Selected employee is invalid or inactive.');
        await assertCanAllocateTo(actor, id);
      }
      return ids;
    }

    if (input.targetType === 'department') {
      if (!input.departmentId) throw ApiError.badRequest('departmentId is required for department-wide task assignment.');
      const rows = await query<{ id: number }>(
        "SELECT id FROM employees WHERE location_id = ? AND department_id = ? AND status = 'active'",
        [input.locationId, input.departmentId],
      );
      if (rows.length === 0) throw ApiError.badRequest('No active employees found in the selected department.');
      return rows.map((r) => Number(r.id));
    }

    if (input.targetType === 'section_supervisors') {
      const rows = await query<{ employee_id: number }>(
        `SELECT DISTINCT sa.employee_id
         FROM supervisor_assignments sa
         JOIN employees e ON e.id = sa.employee_id AND e.status = 'active'
         WHERE sa.location_id = ? AND sa.scope_type = 'section' AND sa.is_active = 1
           AND (? IS NULL OR sa.section_id = ?)`,
        [input.locationId, input.sectionId ?? null, input.sectionId ?? null],
      );
      if (rows.length === 0) throw ApiError.badRequest('No active section supervisors found for the selected scope.');
      return rows.map((r) => Number(r.employee_id));
    }

    if (input.targetType === 'department_heads') {
      const rows = await query<{ employee_id: number }>(
        `SELECT DISTINCT sa.employee_id
         FROM supervisor_assignments sa
         JOIN employees e ON e.id = sa.employee_id AND e.status = 'active'
         WHERE sa.location_id = ? AND sa.scope_type = 'department' AND sa.is_active = 1
           AND (? IS NULL OR sa.department_id = ?)`,
        [input.locationId, input.departmentId ?? null, input.departmentId ?? null],
      );
      if (rows.length === 0) throw ApiError.badRequest('No active department heads found for the selected scope.');
      return rows.map((r) => Number(r.employee_id));
    }

    if (input.targetType === 'floor_supervisors') {
      const rows = await query<{ employee_id: number }>(
        `SELECT DISTINCT sa.employee_id
         FROM supervisor_assignments sa
         JOIN employees e ON e.id = sa.employee_id AND e.status = 'active'
         WHERE sa.location_id = ? AND sa.scope_type = 'floor' AND sa.is_active = 1
           AND (? IS NULL OR sa.floor_id = ?)`,
        [input.locationId, input.floorId ?? null, input.floorId ?? null],
      );
      if (rows.length === 0) throw ApiError.badRequest('No active floor supervisors found for the selected scope.');
      return rows.map((r) => Number(r.employee_id));
    }

    // operational_managers
    const rows = await query<{ id: number }>(
      `SELECT e.id
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       WHERE e.location_id = ? AND e.status = 'active'
         AND r.slug IN ('store_manager', 'assistant_store_manager', 'floor_operations_manager')`,
      [input.locationId],
    );
    if (rows.length === 0) throw ApiError.badRequest('No active operational managers found in this store.');
    return rows.map((r) => Number(r.id));
  }

  // ------------------------------------------------------------------ Assign Task
  static async assignTask(
    actor: AuthUser,
    input: TargetInput & {
      title: string;
      description?: string | null;
      priority?: 'low' | 'medium' | 'high' | 'critical';
      assignedDate?: string;
      startDate?: string;
      dueDate: string;
      dueTime?: string | null;
      remarks?: string | null;
      photoEvidenceUrl?: string | null;
    },
    ip?: string,
  ) {
    assertTaskAssigner(actor);
    const startDate = input.startDate ?? today();
    const assignedDate = input.assignedDate ?? today();
    if (input.dueDate < startDate) {
      throw ApiError.badRequest('Deadline date cannot be before start date.');
    }

    const groups = await this.resolveGroups(actor, input);
    const recipients = [...new Set(groups.flatMap((g) => g.employeeIds))];

    const created = await transaction(async (conn) => {
      const tasks: { id: number; taskNo: string }[] = [];
      for (const group of groups) {
        const seq = await nextSequence(conn, 'task_no_seq');
        const taskNo = `TSK-${String(seq).padStart(5, '0')}`;
        const [res] = await conn.execute<ResultSetHeader>(
          `INSERT INTO tasks
           (task_no, title, description, location_id, department_id, section_id, priority, status,
            created_by, manager_id, assigned_date, start_date, due_date, due_time, remarks, photo_evidence_url, progress)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'assigned', ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          [
            taskNo,
            input.title.trim(),
            input.description?.trim() || null,
            input.locationId,
            group.departmentId,
            input.sectionId ?? null,
            input.priority ?? 'medium',
            actor.id,
            actor.id,
            assignedDate,
            startDate,
            input.dueDate,
            input.dueTime ?? null,
            input.remarks ?? null,
            input.photoEvidenceUrl ?? null,
          ],
        );
        const taskId = Number(res.insertId);

        for (const empId of group.employeeIds) {
          await conn.execute(
            "INSERT INTO task_assignments (task_id, employee_id, assigned_by, status) VALUES (?, ?, ?, 'assigned')",
            [taskId, empId, actor.id],
          );
        }

        await conn.execute(
          `INSERT INTO task_history (task_id, actor_id, event_type, to_status, new_due_date, progress, notes)
           VALUES (?, ?, 'assigned', 'assigned', ?, 0, ?)`,
          [taskId, actor.id, input.dueDate, `Assigned to ${group.employeeIds.length} recipient(s) (${input.targetType})`],
        );

        tasks.push({ id: taskId, taskNo });
      }
      return tasks;
    });

    await NotificationService.notify({
      employeeIds: recipients.filter((id) => id !== actor.id),
      type: 'task_assigned',
      title: `New Task Assigned: ${input.title.trim()}`,
      body: `Due ${input.dueDate}${input.dueTime ? ` at ${input.dueTime}` : ''} · Priority: ${(input.priority ?? 'medium').toUpperCase()}`,
      link: '/store-tasks',
      priority: input.priority === 'critical' || input.priority === 'high' ? 'high' : 'normal',
      actorId: actor.id,
    });

    await recordAudit({
      actorId: actor.id,
      action: 'store_task.assigned',
      entityType: 'task',
      entityId: created[0].id,
      after: { ...input, taskNo: created[0].taskNo, taskIds: created.map((t) => t.id), recipients },
      ip,
    });

    return { ...created[0], taskCount: created.length, recipientCount: recipients.length };
  }

  static async designations(): Promise<string[]> {
    const rows = await query<{ title: string }>(
      "SELECT DISTINCT d.title FROM designations d JOIN employees e ON e.designation_id = d.id WHERE e.status = 'active' ORDER BY d.title");
    return rows.map((row) => String(row.title));
  }

  // ------------------------------------------------------------------ List Tasks
  /**
   * WHERE clause for the tasks this person may see, plus the chosen filters. Older tasks were saved without a
   * store or department; those are placed by the people they are assigned to.
   */
  private static async listScope(user: AuthUser, filters: StoreTaskFilters): Promise<{ where: string; params: unknown[] }> {
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    if (filters.departmentId) await assertDepartmentAccess(user, filters.departmentId);

    const allowedLocs = await allowedLocationIds(user);
    const struct = await structuralScope(user);

    const clauses: string[] = ['t.archived_at IS NULL'];
    const params: unknown[] = [];
    const mine = 'EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = t.id AND ta.employee_id = ?)';
    const placedIn = (column: 'location_id' | 'department_id') =>
      `(t.${column} IN (?) OR (t.${column} IS NULL AND EXISTS (SELECT 1 FROM task_assignments ta JOIN employees pe ON pe.id = ta.employee_id
         WHERE ta.task_id = t.id AND pe.${column} IN (?))))`;
    const assignee = (condition: string) =>
      `EXISTS (SELECT 1 FROM task_assignments ta JOIN employees fe ON fe.id = ta.employee_id LEFT JOIN designations fd ON fd.id = fe.designation_id
         WHERE ta.task_id = t.id AND ${condition})`;

    if (!isManagerRole(user)) {
      clauses.push(mine);
      params.push(user.id);
    } else {
      if (allowedLocs !== null) {
        if (allowedLocs.length === 0) clauses.push('1 = 0');
        else {
          clauses.push(`(${placedIn('location_id')} OR t.created_by = ? OR ${mine})`);
          params.push(allowedLocs, allowedLocs, user.id, user.id);
        }
      }
      if (struct.departmentIds) {
        clauses.push(`(${placedIn('department_id')} OR t.created_by = ? OR ${mine})`);
        params.push(struct.departmentIds, struct.departmentIds, user.id, user.id);
      }
    }

    if (filters.locationId) { clauses.push(placedIn('location_id')); params.push([filters.locationId], [filters.locationId]); }
    if (filters.departmentId) { clauses.push(placedIn('department_id')); params.push([filters.departmentId], [filters.departmentId]); }
    if (filters.designation) { clauses.push(assignee('fd.title = ?')); params.push(filters.designation); }
    if (filters.person) {
      const like = `%${filters.person.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      clauses.push(assignee('(fe.full_name LIKE ? OR fe.employee_code LIKE ?)'));
      params.push(like, like);
    }
    // "Overdue" is worked out from the due date, so a task is never listed under two statuses.
    if (filters.status === 'overdue') { clauses.push(OVERDUE); params.push(today()); }
    else if (filters.status) { clauses.push(`t.status = ? AND NOT (${OVERDUE})`); params.push(filters.status, today()); }
    if (filters.date) { clauses.push('(t.assigned_date = ? OR t.start_date = ? OR t.due_date = ?)'); params.push(filters.date, filters.date, filters.date); }
    return { where: clauses.join(' AND '), params };
  }

  static async listTasks(user: AuthUser, filters: StoreTaskFilters & { page?: number; pageSize?: number } = {}) {
    const pageSize = Math.min(100, Math.max(1, Math.trunc(filters.pageSize || 25)));
    const page = Math.max(1, Math.trunc(filters.page || 1));
    const { where, params } = await this.listScope(user, filters);
    const totalRow = await queryOne<{ total: number }>(`SELECT COUNT(*) AS total FROM tasks t WHERE ${where}`, params);

    const rows = await query<Record<string, unknown>>(
      `SELECT t.id, t.task_no, t.title, t.description, t.priority, t.status, t.progress,
              t.location_id, t.department_id,
              COALESCE(l.name, (SELECT GROUP_CONCAT(DISTINCT pl.name SEPARATOR ', ') FROM task_assignments ta JOIN employees pe ON pe.id = ta.employee_id
                 JOIN locations pl ON pl.id = pe.location_id WHERE ta.task_id = t.id)) AS location_name,
              COALESCE(d.name, (SELECT GROUP_CONCAT(DISTINCT pd.name SEPARATOR ', ') FROM task_assignments ta JOIN employees pe ON pe.id = ta.employee_id
                 JOIN departments pd ON pd.id = pe.department_id WHERE ta.task_id = t.id)) AS department_name,
              t.section_id, s.name AS section_name,
              t.created_by, cb.full_name AS assigned_by_name,
              DATE_FORMAT(t.assigned_date, '%Y-%m-%d') AS assigned_date,
              DATE_FORMAT(t.start_date, '%Y-%m-%d') AS start_date,
              DATE_FORMAT(t.due_date, '%Y-%m-%d') AS due_date,
              t.due_time, t.remarks, t.photo_evidence_url, t.acknowledged_at, t.completed_at, t.approved_at,
              (SELECT GROUP_CONCAT(e.full_name SEPARATOR ', ')
               FROM task_assignments ta JOIN employees e ON e.id = ta.employee_id
               WHERE ta.task_id = t.id) AS assignees_text,
              (SELECT COUNT(*) FROM task_assignments ta WHERE ta.task_id = t.id AND ta.employee_id = ?) AS is_assigned_to_me
       FROM tasks t
       LEFT JOIN locations l ON l.id = t.location_id
       LEFT JOIN departments d ON d.id = t.department_id
       LEFT JOIN mall_sections s ON s.id = t.section_id
       JOIN employees cb ON cb.id = t.created_by
       WHERE ${where}
       ORDER BY COALESCE(t.start_date, t.assigned_date, DATE(t.created_at)) DESC, t.id DESC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      [user.id, ...params],
    );

    const todayStr = today();
    const tasks = rows.map((r) => {
      const dueDate = r.due_date ? String(r.due_date) : null;
      const status = String(r.status);
      const isOverdue = !CLOSED.includes(status) && dueDate !== null && dueDate < todayStr;
      return {
        id: Number(r.id),
        taskNo: String(r.task_no),
        title: String(r.title),
        description: r.description ? String(r.description) : null,
        priority: String(r.priority),
        status: isOverdue && status !== 'overdue' ? 'overdue' : status,
        progress: Number(r.progress ?? 0),
        locationId: r.location_id ? Number(r.location_id) : null,
        locationName: r.location_name ? String(r.location_name) : null,
        departmentId: r.department_id ? Number(r.department_id) : null,
        departmentName: r.department_name ? String(r.department_name) : null,
        sectionId: r.section_id ? Number(r.section_id) : null,
        sectionName: r.section_name ? String(r.section_name) : null,
        assignedById: Number(r.created_by),
        assignedByName: String(r.assigned_by_name),
        assignedDate: r.assigned_date ? String(r.assigned_date) : null,
        startDate: r.start_date ? String(r.start_date) : null,
        dueDate,
        dueTime: r.due_time ? String(r.due_time) : null,
        remarks: r.remarks ? String(r.remarks) : null,
        photoEvidenceUrl: r.photo_evidence_url ? String(r.photo_evidence_url) : null,
        assigneesText: r.assignees_text ? String(r.assignees_text) : 'Unassigned',
        isAssignedToMe: Number(r.is_assigned_to_me ?? 0) > 0,
      };
    });
    return { tasks, total: Number(totalRow?.total ?? 0), page, pageSize };
  }

  // ------------------------------------------------------------------ Employee Task Updates
  static async updateMyTask(
    user: AuthUser,
    taskId: number,
    input: {
      status?: 'acknowledged' | 'in_progress' | 'pending' | 'completed';
      progress?: number;
      remarks?: string | null;
      photoEvidenceUrl?: string | null;
    },
    ip?: string,
  ) {
    const task = await queryOne<{ id: number; title: string; status: string; created_by: number; progress: number; requires_evidence: number; evidence_type: string | null; evidence_file_id: number | null; requires_metric: number; metric_value: string | null }>(
      'SELECT id, title, status, created_by, progress, requires_evidence, evidence_type, evidence_file_id, requires_metric, metric_value FROM tasks WHERE id = ? AND archived_at IS NULL',
      [taskId],
    );
    if (!task) throw ApiError.notFound('Task not found.');

    const assignment = await queryOne<{ id: number }>(
      'SELECT id FROM task_assignments WHERE task_id = ? AND employee_id = ?',
      [taskId, user.id],
    );
    if (!assignment) {
      throw ApiError.forbidden('You cannot update a task that is not assigned to you.');
    }
    if (task.status === 'cancelled') {
      throw ApiError.badRequest('Cancelled tasks cannot be updated.');
    }
    if (task.status === 'completed') {
      throw ApiError.badRequest('Completed tasks cannot be modified by an employee. A manager must reopen the task first.');
    }

    // This form cannot take the photo or the number, so it must not be a way around them. Heads need a photo only of bills.
    if (input.status === 'completed' && ((Number(task.requires_evidence) === 1 && !task.evidence_file_id && (!user.isSectionHead || needsBillPhoto(task))) || (Number(task.requires_metric) === 1 && task.metric_value === null))) {
      throw ApiError.badRequest('This task needs a photo or a number. Open it under Tasks and press Done there.');
    }

    const nextStatus = input.status ?? (task.status === 'assigned' ? 'in_progress' : task.status);
    const nextProgress =
      nextStatus === 'completed' ? 100 : input.progress !== undefined ? input.progress : Number(task.progress);

    await transaction(async (conn) => {
      const sets: string[] = ['status = ?', 'progress = ?'];
      const params: (string | number | null)[] = [nextStatus, nextProgress];
      if (nextStatus === 'acknowledged') sets.push('acknowledged_at = COALESCE(acknowledged_at, NOW(3))');
      if (nextStatus === 'completed') sets.push('completed_at = NOW(3), submitted_at = NOW(3)');
      if (input.remarks !== undefined) { sets.push('remarks = ?'); params.push(input.remarks); }
      if (input.photoEvidenceUrl !== undefined) { sets.push('photo_evidence_url = ?'); params.push(input.photoEvidenceUrl); }
      params.push(taskId);
      await conn.execute(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`, params);

      await conn.execute(
        'UPDATE task_assignments SET status = ?, accepted_at = COALESCE(accepted_at, NOW(3)) WHERE task_id = ? AND employee_id = ?',
        [nextStatus, taskId, user.id],
      );

      await conn.execute(
        `INSERT INTO task_history (task_id, actor_id, event_type, from_status, to_status, progress, notes)
         VALUES (?, ?, 'status_update', ?, ?, ?, ?)`,
        [taskId, user.id, task.status, nextStatus, nextProgress, input.remarks ?? null],
      );
    });

    if (nextStatus === 'completed' && Number(task.created_by) !== user.id) {
      await NotificationService.notify({
        employeeIds: [Number(task.created_by)],
        type: 'task_completed',
        title: `Task Completed: ${task.title}`,
        body: `${user.fullName} marked the task as completed.`,
        link: '/store-tasks',
        actorId: user.id,
      });
    }

    await recordAudit({
      actorId: user.id,
      action: 'store_task.updated',
      entityType: 'task',
      entityId: taskId,
      before: { status: task.status, progress: task.progress },
      after: { status: nextStatus, progress: nextProgress },
      ip,
    });
    return { ok: true, status: nextStatus, progress: nextProgress };
  }

  // ------------------------------------------------------------------ Deadline Extensions
  static async requestExtension(
    user: AuthUser,
    taskId: number,
    input: { requestedDueDate: string; requestedDueTime?: string | null; reason: string },
    ip?: string,
  ) {
    const task = await queryOne<{ id: number; title: string; due_date: string | null; due_time: string | null; created_by: number }>(
      "SELECT id, title, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date, due_time, created_by FROM tasks WHERE id = ?",
      [taskId],
    );
    if (!task) throw ApiError.notFound('Task not found.');

    const assignment = await queryOne<{ id: number }>(
      'SELECT id FROM task_assignments WHERE task_id = ? AND employee_id = ?',
      [taskId, user.id],
    );
    if (!assignment) {
      throw ApiError.forbidden('You can only request deadline extensions for your own assigned tasks.');
    }

    const res = await execute(
      `INSERT INTO task_deadline_extensions
       (task_id, requested_by, current_due_date, current_due_time, requested_due_date, requested_due_time, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [taskId, user.id, task.due_date, task.due_time, input.requestedDueDate, input.requestedDueTime ?? null, input.reason.trim()],
    );

    await execute(
      `INSERT INTO task_history (task_id, actor_id, event_type, previous_due_date, new_due_date, notes)
       VALUES (?, ?, 'extension_requested', ?, ?, ?)`,
      [taskId, user.id, task.due_date, input.requestedDueDate, input.reason.trim()],
    );

    if (Number(task.created_by) !== user.id) {
      await NotificationService.notify({
        employeeIds: [Number(task.created_by)],
        type: 'task_extension_requested',
        title: `Deadline Extension Requested: ${task.title}`,
        body: `${user.fullName} requested extension to ${input.requestedDueDate}`,
        link: '/store-tasks',
        actorId: user.id,
      });
    }

    await recordAudit({
      actorId: user.id,
      action: 'store_task.extension_requested',
      entityType: 'task_deadline_extension',
      entityId: res.insertId,
      after: input,
      ip,
    });
    return { id: res.insertId };
  }

  static async reviewExtension(
    user: AuthUser,
    extensionId: number,
    input: { approve: boolean; note?: string | null },
    ip?: string,
  ) {
    assertTaskAssigner(user);
    const ext = await queryOne<{
      id: number;
      task_id: number;
      location_id: number | null;
      department_id: number | null;
      requested_by: number;
      current_due_date: string | null;
      requested_due_date: string;
      requested_due_time: string | null;
      status: string;
    }>(
      "SELECT x.id, x.task_id, t.location_id, t.department_id, x.requested_by, DATE_FORMAT(x.current_due_date, '%Y-%m-%d') AS current_due_date, DATE_FORMAT(x.requested_due_date, '%Y-%m-%d') AS requested_due_date, x.requested_due_time, x.status FROM task_deadline_extensions x JOIN tasks t ON t.id = x.task_id WHERE x.id = ?",
      [extensionId],
    );
    if (!ext) throw ApiError.notFound('Extension request not found.');
    if (ext.location_id) await assertLocationAccess(user, Number(ext.location_id));
    if (ext.department_id) await assertDepartmentAccess(user, Number(ext.department_id));
    if (ext.status !== 'pending') throw ApiError.conflict('Extension request already reviewed.');

    const nextStatus = input.approve ? 'approved' : 'rejected';
    await transaction(async (conn) => {
      await conn.execute(
        'UPDATE task_deadline_extensions SET status = ?, reviewed_by = ?, reviewed_at = NOW(3), review_note = ? WHERE id = ?',
        [nextStatus, user.id, input.note ?? null, extensionId],
      );
      if (input.approve) {
        await conn.execute(
          "UPDATE tasks SET due_date = ?, due_time = COALESCE(?, due_time), status = IF(status = 'overdue', 'in_progress', status) WHERE id = ?",
          [ext.requested_due_date, ext.requested_due_time, ext.task_id],
        );
      }
      await conn.execute(
        `INSERT INTO task_history (task_id, actor_id, event_type, previous_due_date, new_due_date, notes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          ext.task_id,
          user.id,
          input.approve ? 'extension_approved' : 'extension_rejected',
          ext.current_due_date,
          input.approve ? ext.requested_due_date : ext.current_due_date,
          input.note ?? null,
        ],
      );
    });

    await NotificationService.notify({
      employeeIds: [Number(ext.requested_by)],
      type: input.approve ? 'task_extension_approved' : 'task_extension_rejected',
      title: `Deadline Extension ${input.approve ? 'Approved' : 'Rejected'}`,
      body: input.approve ? `New deadline: ${ext.requested_due_date}` : (input.note ?? 'Extension request was declined.'),
      link: '/store-tasks',
      actorId: user.id,
    });

    await recordAudit({
      actorId: user.id,
      action: `store_task.extension_${nextStatus}`,
      entityType: 'task_deadline_extension',
      entityId: extensionId,
      after: input,
      ip,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ Manager Verify / Reject / Cancel
  static async verifyOrCancelTask(
    user: AuthUser,
    taskId: number,
    input: { action: 'verify' | 'reopen' | 'cancel'; note?: string | null },
    ip?: string,
  ) {
    assertTaskAssigner(user);
    const task = await queryOne<{ id: number; title: string; status: string; location_id: number | null; department_id: number | null }>(
      'SELECT id, title, status, location_id, department_id FROM tasks WHERE id = ?',
      [taskId],
    );
    if (!task) throw ApiError.notFound('Task not found.');
    if (task.location_id) await assertLocationAccess(user, Number(task.location_id));
    if (task.department_id) await assertDepartmentAccess(user, Number(task.department_id));

    const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [taskId]);
    const recipientIds = assignees.map((a) => Number(a.employee_id)).filter((id) => id !== user.id);

    if (input.action === 'verify') {
      await execute('UPDATE tasks SET approved_at = NOW(3), approved_by = ? WHERE id = ?', [user.id, taskId]);
    } else if (input.action === 'reopen') {
      await execute("UPDATE tasks SET status = 'pending', rejection_reason = ?, approved_at = NULL WHERE id = ?", [
        input.note ?? 'Reopened by manager',
        taskId,
      ]);
      await NotificationService.notify({
        employeeIds: recipientIds,
        type: 'task_reopened',
        title: `Task Reopened: ${task.title}`,
        body: input.note ?? 'Please review and complete the task.',
        link: '/store-tasks',
        actorId: user.id,
      });
    } else if (input.action === 'cancel') {
      await execute("UPDATE tasks SET status = 'cancelled' WHERE id = ?", [taskId]);
    }

    await execute(
      `INSERT INTO task_history (task_id, actor_id, event_type, from_status, to_status, notes)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [taskId, user.id, input.action, task.status, input.action === 'reopen' ? 'pending' : input.action === 'cancel' ? 'cancelled' : task.status, input.note ?? null],
    );

    await recordAudit({
      actorId: user.id,
      action: `store_task.${input.action}`,
      entityType: 'task',
      entityId: taskId,
      after: input,
      ip,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ History & EOD Summary
  static async getHistory(user: AuthUser, taskId: number) {
    const task = await queryOne<{ id: number; location_id: number | null; department_id: number | null }>(
      'SELECT id, location_id, department_id FROM tasks WHERE id = ?',
      [taskId],
    );
    if (!task) throw ApiError.notFound('Task not found.');
    if (!isManagerRole(user)) {
      const assigned = await queryOne<{ id: number }>('SELECT id FROM task_assignments WHERE task_id = ? AND employee_id = ?', [taskId, user.id]);
      if (!assigned) throw ApiError.forbidden('You do not have access to this task.');
    } else {
      if (task.location_id) await assertLocationAccess(user, Number(task.location_id));
      if (task.department_id) await assertDepartmentAccess(user, Number(task.department_id));
    }

    const [history, extensions] = await Promise.all([
      query<Record<string, unknown>>(
        `SELECT h.*, e.full_name AS actor_name,
                DATE_FORMAT(h.previous_due_date, '%Y-%m-%d') AS prev_due,
                DATE_FORMAT(h.new_due_date, '%Y-%m-%d') AS next_due
         FROM task_history h
         JOIN employees e ON e.id = h.actor_id
         WHERE h.task_id = ?
         ORDER BY h.created_at DESC`,
        [taskId],
      ),
      query<Record<string, unknown>>(
        `SELECT x.*, e.full_name AS requested_by_name,
                DATE_FORMAT(x.requested_due_date, '%Y-%m-%d') AS req_due
         FROM task_deadline_extensions x
         JOIN employees e ON e.id = x.requested_by
         WHERE x.task_id = ?
         ORDER BY x.created_at DESC`,
        [taskId],
      ),
    ]);

    return {
      history: history.map((h) => ({
        id: Number(h.id),
        eventType: String(h.event_type),
        fromStatus: h.from_status ? String(h.from_status) : null,
        toStatus: h.to_status ? String(h.to_status) : null,
        previousDueDate: h.prev_due ? String(h.prev_due) : null,
        newDueDate: h.next_due ? String(h.next_due) : null,
        progress: h.progress !== null ? Number(h.progress) : null,
        notes: h.notes ? String(h.notes) : null,
        actorName: String(h.actor_name),
        createdAt: String(h.created_at),
      })),
      extensions: extensions.map((x) => ({
        id: Number(x.id),
        requestedByName: String(x.requested_by_name),
        requestedDueDate: String(x.req_due),
        reason: String(x.reason),
        status: String(x.status),
      })),
    };
  }

  static async getEodSummary(
    user: AuthUser,
    filters: { date?: string; locationId?: number; departmentId?: number } = {},
  ) {
    const eodDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
    const { where, params } = await this.listScope(user, { locationId: filters.locationId, departmentId: filters.departmentId });
    const row = await queryOne<Record<string, number | null>>(
      `SELECT COUNT(*) AS total,
              SUM(t.status IN ('completed','verified','approved')) AS completed,
              SUM(t.status NOT IN ('completed','verified','approved','cancelled')) AS pending,
              SUM(${OVERDUE}) AS overdue,
              SUM(t.status NOT IN ('completed','verified','approved','cancelled') AND t.start_date < ?) AS carried
       FROM tasks t WHERE ${where}`,
      [today(), eodDate, ...params],
    );
    return {
      date: eodDate,
      totalTasks: Number(row?.total ?? 0),
      completedTasks: Number(row?.completed ?? 0),
      pendingTasks: Number(row?.pending ?? 0),
      overdueTasks: Number(row?.overdue ?? 0),
      carriedForwardTasks: Number(row?.carried ?? 0),
    };
  }

  static async checkDeadlinesAndNotify(user: AuthUser) {
    assertTaskAssigner(user);
    const todayStr = today();

    const overdueRows = await query<{ id: number; title: string }>(
      `SELECT id, title FROM tasks WHERE archived_at IS NULL AND status NOT IN ('completed','pending_approval','cancelled','overdue') AND due_date < ? AND ${notABillerTask('tasks')}`,
      [todayStr],
    );
    for (const row of overdueRows) {
      await execute("UPDATE tasks SET status = 'overdue' WHERE id = ?", [row.id]);
      const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [row.id]);
      await NotificationService.notify({
        employeeIds: assignees.map((a) => Number(a.employee_id)),
        type: 'task_overdue',
        title: `Task Overdue: ${row.title}`,
        body: 'Deadline has passed. Please update or request an extension.',
        link: '/store-tasks',
        priority: 'high',
        dedupeKey: `task-overdue-${row.id}-${todayStr}`,
      });
    }

    const approachingRows = await query<{ id: number; title: string; due_date: string }>(
      "SELECT id, title, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date FROM tasks WHERE archived_at IS NULL AND status NOT IN ('completed','pending_approval','cancelled','overdue') AND due_date = ?",
      [todayStr],
    );
    for (const row of approachingRows) {
      const assignees = await query<{ employee_id: number }>('SELECT employee_id FROM task_assignments WHERE task_id = ?', [row.id]);
      await NotificationService.notify({
        employeeIds: assignees.map((a) => Number(a.employee_id)),
        type: 'task_due_soon',
        title: `Deadline Today: ${row.title}`,
        body: `Task is due today (${row.due_date}).`,
        link: '/store-tasks',
        dedupeKey: `task-due-${row.id}-${todayStr}`,
      });
    }

    return { overdueMarked: overdueRows.length, approachingNotified: approachingRows.length };
  }
}
