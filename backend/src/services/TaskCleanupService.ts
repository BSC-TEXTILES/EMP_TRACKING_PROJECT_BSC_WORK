import { query, transaction, txQuery } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { localDate, parseUtc } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { rawAllowedLocationIds } from '../lib/scope.js';
import type { AuthUser } from './AuthService.js';
import { DAILY_TASK_CATEGORY, DUE_TIMES, MASTER_SOP_TEMPLATES } from './DailyTaskService.js';
import { isFullAdmin, TaskRuleService } from './TaskRuleService.js';

export type CleanupKind = 'wrong' | 'misdated';

interface Candidate {
  id: number;
  taskNo: string;
  title: string;
  startDate: string;
  createdDate: string;
  status: string;
  employeeId: number;
  name: string;
  code: string;
  designation: string | null;
  storeName: string | null;
}

/** Nobody has worked on it: no progress, start, hand-in, proof, number, sub-task, time, extension or real comment. */
const UNTOUCHED = `t.archived_at IS NULL AND t.progress = 0 AND t.status IN ('assigned','not_started','delayed','overdue')
  AND t.submitted_at IS NULL AND t.completed_at IS NULL AND t.approved_at IS NULL AND t.acknowledged_at IS NULL AND t.rejection_reason IS NULL
  AND t.evidence_file_id IS NULL AND t.photo_evidence_url IS NULL AND t.metric_value IS NULL
  AND NOT EXISTS (SELECT 1 FROM task_assignments x WHERE x.task_id = t.id AND (x.status <> 'assigned' OR x.accepted_at IS NOT NULL OR x.started_at IS NOT NULL
    OR x.completed_at IS NOT NULL OR x.completion_note IS NOT NULL OR x.time_spent_minutes > 0))
  AND NOT EXISTS (SELECT 1 FROM task_comments x WHERE x.task_id = t.id AND x.body NOT LIKE 'Task carried forward to %. Original due date: %')
  AND NOT EXISTS (SELECT 1 FROM task_attachments x WHERE x.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM task_time_logs x WHERE x.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM task_subtasks x WHERE x.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM task_deadline_extensions x WHERE x.task_id = t.id)`;

/**
 * Made by the daily job, not by hand. New ones carry generated_key. Older ones are recognised by everything the old job
 * wrote and a hand-made task does not have: no audit or history entry of its own, one person, same start and due day,
 * one of the job's fixed due times (the slot itself was not always saved), and no field only the form fills in. The title must also be one of the daily tasks (below).
 */
const GENERATED = `t.category = '${DAILY_TASK_CATEGORY}' AND (t.generated_key IS NOT NULL OR (
    t.start_date = t.due_date AND t.recurrence = 'none' AND t.parent_task_id IS NULL AND t.project_id IS NULL
    AND t.instructions IS NULL AND t.estimated_minutes IS NULL
    AND t.due_time IN (${[...Object.values(DUE_TIMES), '21:00:00'].map((time) => `'${time}'`).join(',')})))
  AND (SELECT COUNT(*) FROM task_assignments x WHERE x.task_id = t.id) = 1
  AND NOT EXISTS (SELECT 1 FROM task_history x WHERE x.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM audit_logs x WHERE x.entity_type = 'task' AND x.entity_id = t.id)`;

const key = (title: string) => title.trim().toLowerCase();

/** Lists and archives daily tasks that went to the wrong people. Only ever runs when an administrator confirms it. */
export class TaskCleanupService {
  private static async find(user: AuthUser): Promise<Record<CleanupKind, Candidate[]>> {
    if (!isFullAdmin(user)) throw ApiError.forbidden('Only an administrator can clean up tasks.');
    const allowed = await rawAllowedLocationIds(user);
    const rows = allowed !== null && allowed.length === 0 ? [] : await query<Record<string, unknown>>(
      `SELECT t.id, t.task_no, t.title, t.start_date, t.created_at, t.status, t.generated_key, e.id AS employee_id, e.full_name, e.employee_code,
              dg.title AS designation, l.name AS store_name
       FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id JOIN employees e ON e.id = ta.employee_id
       LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN locations l ON l.id = e.location_id
       WHERE ${GENERATED} AND ${UNTOUCHED} ${allowed ? 'AND e.location_id IN (?)' : ''}
       ORDER BY e.full_name, e.id, t.start_date, t.id`,
      allowed ? [allowed] : [],
    );

    const known = new Set(MASTER_SOP_TEMPLATES.map((t) => key(t.title)));
    for (const row of await query<{ title: string }>('SELECT title FROM task_templates')) known.add(key(row.title));

    // Every task of a person's sets counts as right for them, also one that was renamed or switched off since.
    const right = new Map<number, Set<string>>();
    for (const storeId of await TaskRuleService.storeIds()) {
      const plan = await TaskRuleService.plan(storeId);
      for (const person of plan.people.values()) {
        const sets = new Set(person.taskSets.map(key));
        const titles = right.get(person.employeeId) ?? new Set<string>();
        for (const t of plan.setTasks) if (sets.has(key(t.taskSet))) titles.add(key(t.title));
        for (const t of MASTER_SOP_TEMPLATES) if (sets.has(key(t.designationTitle))) titles.add(key(t.title));
        right.set(person.employeeId, titles);
      }
    }

    const found: Record<CleanupKind, Candidate[]> = { wrong: [], misdated: [] };
    for (const row of rows) {
      const title = String(row.title);
      if (!row.generated_key && !known.has(key(title))) continue;
      const item: Candidate = {
        id: Number(row.id), taskNo: String(row.task_no), title, startDate: String(row.start_date).slice(0, 10),
        createdDate: localDate(parseUtc(String(row.created_at))!), status: String(row.status), employeeId: Number(row.employee_id),
        name: String(row.full_name), code: String(row.employee_code), designation: row.designation ? String(row.designation) : null,
        storeName: row.store_name ? String(row.store_name) : null,
      };
      if (!right.get(item.employeeId)?.has(key(title))) found.wrong.push(item);
      else if (item.startDate < item.createdDate) found.misdated.push(item);
    }
    return found;
  }

  static async preview(user: AuthUser) {
    const found = await TaskCleanupService.find(user);
    const summary = (items: Candidate[]) => {
      const people = new Map<number, { employeeId: number; name: string; code: string; designation: string | null; storeName: string | null; count: number; firstDate: string; lastDate: string }>();
      for (const item of items) {
        const p = people.get(item.employeeId) ?? {
          employeeId: item.employeeId, name: item.name, code: item.code, designation: item.designation, storeName: item.storeName, count: 0, firstDate: item.startDate, lastDate: item.startDate,
        };
        p.count += 1;
        if (item.startDate < p.firstDate) p.firstDate = item.startDate;
        if (item.startDate > p.lastDate) p.lastDate = item.startDate;
        people.set(item.employeeId, p);
      }
      return { total: items.length, people: [...people.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) };
    };
    return { wrong: summary(found.wrong), misdated: summary(found.misdated) };
  }

  static async csv(user: AuthUser, kind: CleanupKind): Promise<string> {
    const items = (await TaskCleanupService.find(user))[kind];
    // A leading = + - @ would be run as a formula by Excel.
    const cell = (value: string | number | null) => {
      const text = String(value ?? '');
      return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
    };
    const lines = items.map((i) => [i.taskNo, i.title, i.name, i.code, i.designation, i.storeName, i.startDate, i.createdDate, i.status].map(cell).join(','));
    return `\uFEFF${['Task No', 'Task', 'Person', 'Employee code', 'Designation', 'Store', 'Task date', 'Created on', 'Status'].map(cell).join(',')}\r\n${lines.join('\r\n')}\r\n`;
  }

  /** Archives what the administrator was shown. Checks every task again first, so one started meanwhile is left alone. */
  static async archive(user: AuthUser, input: { kind: CleanupKind; expected: number; employeeIds?: number[] }, ip?: string) {
    let items = (await TaskCleanupService.find(user))[input.kind];
    if (input.employeeIds) items = items.filter((i) => input.employeeIds!.includes(i.employeeId));
    if (items.length > input.expected) throw ApiError.conflict('The list has changed since you opened it. Please look at it again.');
    const note = input.kind === 'wrong' ? 'Cleaned up: this daily task was given to the wrong person' : "Cleaned up: this daily task was created with the day before's date";
    const archivedIds: number[] = [];
    for (let i = 0; i < items.length; i += 500) {
      const ids = items.slice(i, i + 500).map((item) => item.id);
      await transaction(async (conn) => {
        const rows = await txQuery<{ id: number; status: string }>(conn, `SELECT t.id, t.status FROM tasks t WHERE t.id IN (?) AND ${UNTOUCHED} FOR UPDATE`, [ids]);
        if (rows.length === 0) return;
        await conn.query('UPDATE tasks SET archived_at = NOW(3) WHERE id IN (?)', [rows.map((r) => r.id)]);
        await conn.query('INSERT INTO task_history (task_id, actor_id, event_type, from_status, to_status, notes) VALUES ?', [
          rows.map((r) => [r.id, user.id, 'archived', r.status, r.status, note]),
        ]);
        archivedIds.push(...rows.map((r) => Number(r.id)));
      }, { retryDeadlocks: true });
    }
    await recordAudit({ actorId: user.id, action: 'daily_tasks.cleaned_up', entityType: 'task_cleanup', after: { kind: input.kind, archived: archivedIds.length, taskIds: archivedIds }, ip });
    return { archived: archivedIds.length, skipped: items.length - archivedIds.length };
  }
}
