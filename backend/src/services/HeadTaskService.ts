import { query, transaction, txQuery, txQueryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { needsBillPhoto } from '../lib/billing.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { assertLocationAccess, headUnitEmployeeIds } from '../lib/scope.js';
import type { AuthUser } from './AuthService.js';
import { generatedTaskKey } from './DailyTaskService.js';
import { broadcastEvent } from '../realtime/io.js';
import { NotificationService } from './NotificationService.js';
import { correctable } from './TaskService.js';
import { TaskRuleService } from './TaskRuleService.js';

/** The pictures added to task t, in the order they were added. */
export const TASK_PHOTOS = "(SELECT GROUP_CONCAT(x.file_id ORDER BY x.id) FROM task_attachments x JOIN files xf ON xf.id = x.file_id AND xf.mime_type LIKE 'image/%' WHERE x.task_id = t.id)";
export const photoIds = (list: unknown): number[] => (list ? String(list).split(',').map(Number) : []);

/** Nothing more to do for the person who has the task. */
const FINISHED = "('completed','verified','approved','cancelled','pending_approval')";
/** Not finished and not yet handed in: may still move to another person. */
const MOVABLE = "('assigned','not_started','accepted','in_progress','on_hold','delayed','overdue')";

function assertHeadAdmin(user: AuthUser): void {
  if (user.roleSlug === 'super_admin' || ['*', 'org.manage', 'employees.manage', 'hierarchy.manage'].some((p) => (user.permissions ?? []).includes(p))) return;
  throw ApiError.forbidden('You do not have permission to move the tasks of a department head.');
}

/** The Tasks step of My Section, and moving today's tasks when a head changes. */
export class HeadTaskService {
  /** The head's tasks of one day. Today also lists what is still open from before. */
  static async myDay(user: AuthUser, day?: string) {
    const now = today();
    const date = day ?? now;
    if (date > now) throw ApiError.badRequest('Choose today or an earlier day.');
    const rows = await query<Record<string, unknown>>(
      `SELECT t.id, t.title, t.description, t.status, t.priority, t.time_slot, t.start_date, t.due_date, t.due_time, t.requires_evidence, t.evidence_type, t.evidence_file_id, ${TASK_PHOTOS} AS photo_ids,
              t.requires_metric, t.metric_label, t.metric_unit, t.metric_value, t.rejection_reason, ta.completion_note, d.name AS department_name
       FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id LEFT JOIN departments d ON d.id = t.department_id
       WHERE ta.employee_id = ? AND t.archived_at IS NULL AND t.status <> 'cancelled'
         AND (t.start_date = ? OR t.due_date = ? OR (t.start_date < ? AND t.due_date > ?) OR (? = ? AND (t.due_date < ? OR (t.due_date IS NULL AND t.generated_key IS NULL AND t.start_date < ?)) AND t.status NOT IN ${FINISHED}))
       ORDER BY t.due_date DESC, FIELD(t.time_slot, 'morning','operations','evening','closing'), t.due_time, t.id LIMIT 300`,
      [user.id, date, date, date, date, date, now, date, date],
    );
    return {
      date,
      tasks: rows.map((r) => {
        const status = String(r.status);
        const done = ['completed', 'verified', 'approved', 'pending_approval'].includes(status);
        return {
          id: Number(r.id),
          title: String(r.title),
          description: r.description ? String(r.description) : null,
          status,
          done,
          // A biller may finish at any time, so nothing of theirs is late.
          overdue: !user.biller && !done && r.due_date !== null && String(r.due_date).slice(0, 10) < now,
          priority: String(r.priority),
          timeSlot: r.time_slot ? String(r.time_slot) : null,
          dueDate: r.due_date ? String(r.due_date).slice(0, 10) : null,
          dueTime: r.due_time && !user.biller ? String(r.due_time).slice(0, 5) : null,
          needsPhoto: Number(r.requires_evidence) === 1 && !r.evidence_file_id,
          /** Cannot be finished without a photo, and takes more photos later on. */
          photoRequired: needsBillPhoto(r),
          photoIds: photoIds(r.photo_ids),
          needsNumber: Number(r.requires_metric) === 1,
          numberLabel: r.metric_label ? String(r.metric_label) : null,
          numberUnit: r.metric_unit ? String(r.metric_unit) : null,
          numberValue: r.metric_value === null ? null : String(r.metric_value),
          rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
          note: r.completion_note ? String(r.completion_note) : null,
          canCorrect: status === 'pending_approval' && correctable({ due_date: r.due_date as string | null, start_date: r.start_date as string | null }),
          departmentName: r.department_name ? String(r.department_name) : null,
        };
      }),
    };
  }

  /** How far the people in this head's department or section are with today's tasks. */
  static async teamProgress(user: AuthUser) {
    const date = today();
    const ids = (await headUnitEmployeeIds(user))?.filter((id) => id !== user.id);
    if (ids === undefined) throw ApiError.forbidden('Only a department or section head can see this.');
    if (ids.length === 0) return { date, people: [] };
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.full_name, e.photo_url, e.app_access, dg.title AS designation, t.id AS task_id, t.title, t.status, t.due_date, t.requires_metric, t.requires_evidence, t.evidence_type
       FROM employees e LEFT JOIN designations dg ON dg.id = e.designation_id
       JOIN task_assignments ta ON ta.employee_id = e.id JOIN tasks t ON t.id = ta.task_id
       WHERE e.id IN (?) AND t.archived_at IS NULL AND t.status <> 'cancelled'
         AND (t.start_date = ? OR t.due_date = ? OR (t.due_date < ? AND t.status NOT IN ${FINISHED}))
       ORDER BY e.full_name, t.due_date, t.due_time, t.id`,
      [ids, date, date, date],
    );
    const people = new Map<number, { id: number; name: string; photoUrl: string | null; designation: string | null; total: number; done: number; overdue: number; open: string[]; openTasks: { id: number; title: string; canFinish: boolean }[] }>();
    for (const r of rows) {
      const id = Number(r.id);
      const p = people.get(id) ?? { id, name: String(r.full_name), photoUrl: r.photo_url ? String(r.photo_url) : null, designation: r.designation ? String(r.designation) : null, total: 0, done: 0, overdue: 0, open: [], openTasks: [] };
      const done = ['completed', 'verified', 'approved', 'pending_approval'].includes(String(r.status));
      p.total += 1;
      if (done) p.done += 1;
      else {
        p.open.push(String(r.title));
        p.openTasks.push({ id: Number(r.task_id), title: String(r.title), canFinish: Number(r.app_access) !== 1 && Number(r.requires_metric) !== 1 && !needsBillPhoto(r) });
        if (r.due_date && String(r.due_date).slice(0, 10) < date) p.overdue += 1;
      }
      people.set(id, p);
    }
    return { date, people: [...people.values()] };
  }

  /** Employees have no login, so their head ticks off what they did. */
  static async finishForStaff(user: AuthUser, taskId: number, ip?: string) {
    const team = (await headUnitEmployeeIds(user))?.filter((id) => id !== user.id) ?? [];
    const rows = await query<{ employee_id: number; title: string; status: string; app_access: number; requires_metric: number; requires_evidence: number; evidence_type: string | null }>(
      `SELECT ta.employee_id, t.title, t.status, e.app_access, t.requires_metric, t.requires_evidence, t.evidence_type
       FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id JOIN employees e ON e.id = ta.employee_id WHERE t.id = ? AND t.archived_at IS NULL`, [taskId]);
    if (rows.length === 0 || !rows.every((r) => team.includes(Number(r.employee_id)))) throw ApiError.forbidden('This is not a task of your own team.');
    if (rows.some((r) => Number(r.app_access) === 1)) throw ApiError.forbidden('This person signs in and finishes the task themselves.');
    if (Number(rows[0].requires_metric) === 1) throw ApiError.badRequest('This task needs a number. Ask your store manager to close it.');
    if (needsBillPhoto(rows[0])) throw ApiError.badRequest('This task needs photos of the bills, so the person has to finish it themselves.');
    await transaction(async (conn) => {
      const task = await txQueryOne<{ status: string }>(conn, 'SELECT status FROM tasks WHERE id = ? FOR UPDATE', [taskId]);
      if (!task || ['completed', 'verified', 'approved', 'cancelled'].includes(task.status)) throw ApiError.conflict('This task is already finished.');
      await conn.query(
        `UPDATE tasks SET status = 'completed', verification_status = 'verified', progress = 100, submitted_at = COALESCE(submitted_at, NOW(3)), completed_at = NOW(3), approved_at = NOW(3), approved_by = ? WHERE id = ?`, [user.id, taskId]);
      await conn.query("UPDATE task_assignments SET status = 'completed', completed_at = COALESCE(completed_at, NOW(3)) WHERE task_id = ?", [taskId]);
      await conn.query('INSERT INTO task_history (task_id, actor_id, event_type, from_status, to_status, notes) VALUES (?, ?, ?, ?, ?, ?)', [taskId, user.id, 'approve', task.status, 'completed', 'Ticked off by the head for their staff']);
    });
    await recordAudit({ actorId: user.id, action: 'task.finished_for_staff', entityType: 'task', entityId: taskId, after: { status: 'completed' }, ip });
    broadcastEvent('task:updated', { id: taskId });
    return { ok: true };
  }

  /** Today's unfinished head's tasks of this department that sit with someone who is not its head any more. */
  static async leftWithOldHead(user: AuthUser, locationId: number, departmentId: number) {
    assertHeadAdmin(user);
    await assertLocationAccess(user, locationId);
    const plan = await TaskRuleService.plan(locationId);
    const entries = plan.entries.filter((e) => e.rule.recipient === 'head' && e.departmentId === departmentId);
    const heads = (plan.headsByDepartment.get(departmentId) ?? []).filter((h) => entries.some((e) => e.people.some((p) => p.employeeId === h.id)));
    const sets = entries.map((e) => e.rule.taskSet);
    if (sets.length === 0 || heads.length === 0) return { heads, from: [] };
    const rows = await query<{ task_id: number; employee_id: number; full_name: string }>(
      `SELECT t.id AS task_id, ta.employee_id, e.full_name
       FROM tasks t JOIN task_templates tt ON tt.id = t.template_id JOIN task_assignments ta ON ta.task_id = t.id JOIN employees e ON e.id = ta.employee_id
       WHERE t.generated_key IS NOT NULL AND t.archived_at IS NULL AND t.start_date = ? AND t.status IN ${MOVABLE}
         AND t.location_id = ? AND t.department_id = ? AND tt.designation_title IN (?) AND ta.employee_id NOT IN (?)`,
      [today(), locationId, departmentId, sets, heads.map((h) => h.id)],
    );
    const from = new Map<number, { id: number; name: string; taskIds: number[] }>();
    for (const row of rows) {
      const p = from.get(Number(row.employee_id)) ?? { id: Number(row.employee_id), name: String(row.full_name), taskIds: [] };
      p.taskIds.push(Number(row.task_id));
      from.set(p.id, p);
    }
    return { heads, from: [...from.values()] };
  }

  /** Gives the old head's unfinished tasks of today to the new head. One the new head already has is archived instead. */
  static async moveToNewHead(user: AuthUser, input: { locationId: number; departmentId: number; fromEmployeeId: number; toEmployeeId: number }, ip?: string) {
    const state = await HeadTaskService.leftWithOldHead(user, input.locationId, input.departmentId);
    const target = state.heads.find((h) => h.id === input.toEmployeeId);
    if (!target) throw ApiError.badRequest('The tasks can only move to the current head of this department.');
    const taskIds = state.from.find((p) => p.id === input.fromEmployeeId)?.taskIds ?? [];
    const date = today();
    const result = { moved: 0, alreadyThere: 0 };
    if (taskIds.length > 0) {
      await transaction(async (conn) => {
        const tasks = await txQuery<{ id: number; title: string; status: string; base_id: number }>(
          conn,
          `SELECT t.id, t.title, t.status, COALESCE(tt.base_template_id, tt.id) AS base_id FROM tasks t JOIN task_templates tt ON tt.id = t.template_id
           WHERE t.id IN (?) AND t.archived_at IS NULL AND t.status IN ${MOVABLE} ORDER BY t.id FOR UPDATE`,
          [taskIds],
        );
        for (const task of tasks) {
          const id = Number(task.id);
          const key = generatedTaskKey(date, target.id, Number(task.base_id));
          const has = await txQueryOne<{ id: number }>(
            conn,
            `SELECT t.id FROM tasks t LEFT JOIN task_assignments ta ON ta.task_id = t.id AND ta.employee_id = ?
             WHERE t.generated_key = ? OR (ta.id IS NOT NULL AND t.start_date = ? AND t.title = ? AND t.archived_at IS NULL) LIMIT 1`,
            [target.id, key, date, task.title],
          );
          if (has) {
            await conn.query('UPDATE tasks SET archived_at = NOW(3) WHERE id = ?', [id]);
            result.alreadyThere += 1;
          } else {
            await conn.query('UPDATE task_time_logs SET ended_at = NOW(3), minutes = GREATEST(0, TIMESTAMPDIFF(MINUTE, started_at, NOW(3))) WHERE task_id = ? AND ended_at IS NULL', [id]);
            await conn.query(
              `UPDATE task_assignments SET employee_id = ?, status = 'assigned', assigned_by = ?, assigned_at = NOW(3), accepted_at = NULL, started_at = NULL, time_spent_minutes = 0
               WHERE task_id = ? AND employee_id = ?`,
              [target.id, user.id, id, input.fromEmployeeId],
            );
            await conn.query(
              `UPDATE tasks SET status = 'assigned', progress = 0, generated_key = ?,
                 manager_id = IF(manager_id = ?, (SELECT m.manager_id FROM employees m WHERE m.id = ?), manager_id) WHERE id = ?`,
              [key, target.id, target.id, id],
            );
            result.moved += 1;
          }
          await conn.query(
            'INSERT INTO task_history (task_id, actor_id, event_type, from_status, to_status, notes) VALUES (?, ?, ?, ?, ?, ?)',
            [id, user.id, has ? 'archived' : 'moved', task.status, has ? task.status : 'assigned',
              has ? `The department has a new head, ${target.name}, who already has this task` : `Moved to ${target.name}, the new department head`],
          );
        }
      });
    }
    if (result.moved > 0) {
      await NotificationService.notify({
        employeeIds: [target.id], type: 'task_assigned', title: `${result.moved} task(s) moved to you`,
        body: "You are the new department head. Today's unfinished tasks are now yours.", link: '/my-section/tasks', actorId: user.id,
      });
    }
    await recordAudit({ actorId: user.id, action: 'daily_tasks.moved', entityType: 'department', entityId: input.departmentId, after: { ...input, ...result, taskIds }, ip });
    return result;
  }
}
