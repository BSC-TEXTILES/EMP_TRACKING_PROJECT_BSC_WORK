import { query } from '../db/index.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { readAnswer } from '../lib/checklistAnswers.js';
import { dayBounds, toIso, today } from '../lib/dates.js';
import { followsHeads } from '../lib/headAccess.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds } from '../lib/scope.js';
import { sopAppliesSql } from '../lib/sopAudience.js';
import type { AuthUser } from './AuthService.js';

/**
 * What the heads and the Junior Admin Managers did on a day. Everything shown was written down by their
 * own work: attendance, checklist, SOPs, tasks, the end-of-day report and the change history.
 * A department head sees the section heads of the own departments; managers see those of their stores.
 */

type Row = Record<string, unknown>;
interface Unit { scope: 'department' | 'section'; name: string; locationId: number; departmentId: number | null; sectionId: number | null }
interface Person { id: number; name: string; code: string; photoUrl: string | null; role: string; store: string | null; canSignIn: boolean; kind: 'department' | 'section' | 'junior_admin'; units: Unit[] }

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const TASK_DONE = "('completed','verified','approved','pending_approval')";

/** Actions in plain words. What is not listed is shown by its own name, so nothing is left out silently. */
const WORDS: Record<string, string> = {
  'attendance.check_in': 'Checked in', 'attendance.check_out': 'Checked out', 'department_attendance.submitted': 'Submitted the attendance',
  'section_checklist.added': 'Added to the checklist', 'section_checklist.changed': 'Changed the checklist', 'section_checklist.submitted': 'Submitted the checklist',
  'section_checklist.reopened': 'Opened the checklist again', 'section_checklist.exported': 'Downloaded the checklist', 'role_sop.executed': 'Answered an SOP',
  'department_eod.draft_generated': 'Prepared the end-of-day report', 'department_eod.submitted': 'Sent the end-of-day report', 'employee_request.created': 'Sent a request for an employee',
  'employee_request.resignation': 'Reported that somebody is leaving', 'employee_request.leaving_recorded': 'Recorded that somebody is leaving', 'employee_master.created': 'Added an employee',
  'employee_master.updated': 'Changed employee information', 'employee.contact_updated': 'Changed the address or emergency contact', 'employee_exit.updated': 'Updated People Leaving',
  'store_org.supervisor.assigned': 'Assigned a head', 'store_org.supervisor.removed': 'Removed a head', 'task.finished_for_staff': 'Finished a task for staff', 'task.created': 'Created a task',
  'store_org.section.created': 'Added a section', 'store_org.section.updated': 'Renamed a section', 'employee_document.added': 'Added a document', 'employee_document.opened': 'Opened a document',
  'support_request.created': 'Sent a support request', 'attendance.report_exported': 'Downloaded an attendance report', 'daily_report.submitted': 'Sent the daily report', 'attendance.correction_requested': 'Asked for an attendance correction',
};
const wordsFor = (action: string) => WORDS[action] ?? (action.replace(/[._]/g, ' ').replace(/^./, (c) => c.toUpperCase()));

export class HeadWorkService {
  /** The people this user may follow, by the stores or departments they look after. */
  private static async people(user: AuthUser): Promise<Person[]> {
    const stores = await allowedLocationIds(user);
    const manager = followsHeads(user) && !user.headView;
    const own = manager ? [] : await query<Row>("SELECT location_id, department_id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 AND scope_type = 'department'", [user.id]);
    if (!manager && own.length === 0) throw ApiError.forbidden('Only department heads and managers can see what the heads do.');
    if (stores !== null && stores.length === 0) return [];
    const mine = own.map(() => "(sa.scope_type = 'section' AND sa.location_id = ? AND s.department_id = ?)").join(' OR ');
    // Managers are not followed by the people below them; the department_head role is a head whatever its level.
    const level = Math.max(user.roleLevel ?? 0, manager ? 45 : 0);
    const below = "e.status = 'active' AND e.id <> ? AND (r.level < ? OR r.slug = 'department_head')";
    const fields = 'e.id, e.full_name, e.employee_code, e.photo_url, e.app_access, r.name AS role_name, l.name AS store';
    const rows = await query<Row>(
      `SELECT ${fields}, sa.scope_type, sa.location_id, COALESCE(sa.department_id, s.department_id) AS department_id, sa.section_id, COALESCE(s.name, d.name) AS unit_name
       FROM supervisor_assignments sa JOIN employees e ON e.id = sa.employee_id JOIN roles r ON r.id = e.role_id JOIN locations l ON l.id = sa.location_id
       LEFT JOIN mall_sections s ON s.id = sa.section_id LEFT JOIN departments d ON d.id = sa.department_id
       WHERE sa.is_active = 1 AND sa.scope_type IN ('department','section') AND ${below} ${manager ? '' : `AND (${mine})`} ${stores === null ? '' : 'AND sa.location_id IN (?)'}
       ORDER BY sa.scope_type, unit_name, sa.id`,
      [user.id, level, ...(manager ? [] : own.flatMap((o) => [o.location_id, o.department_id])), ...(stores === null ? [] : [stores])]);
    const helpers = !manager ? [] : await query<Row>(
      `SELECT ${fields} FROM employees e JOIN roles r ON r.id = e.role_id AND r.slug = 'junior_admin_manager' LEFT JOIN locations l ON l.id = e.location_id
       WHERE ${below} ${stores === null ? '' : 'AND e.location_id IN (?)'}`, [user.id, level, ...(stores === null ? [] : [stores])]);
    const found = new Map<number, Person>();
    for (const r of [...helpers, ...rows]) {
      const id = Number(r.id);
      const p = found.get(id) ?? {
        id, name: String(r.full_name), code: String(r.employee_code), photoUrl: r.photo_url ? String(r.photo_url) : null, role: String(r.role_name), store: r.store ? String(r.store) : null,
        canSignIn: Number(r.app_access) === 1, kind: r.scope_type ? (String(r.scope_type) as 'department' | 'section') : 'junior_admin', units: [],
      };
      if (r.scope_type) {
        p.units.push({ scope: String(r.scope_type) as Unit['scope'], name: r.unit_name ? String(r.unit_name) : '', locationId: Number(r.location_id), departmentId: num(r.department_id), sectionId: num(r.section_id) });
      }
      found.set(id, p);
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private static async figures(people: Person[], date: string) {
    if (people.length === 0) return [];
    const ids = people.map((p) => p.id);
    const day = dayBounds(date);
    const locations = [0, ...new Set(people.flatMap((p) => p.units.map((u) => u.locationId)))];
    const [checkIns, staff, submissions, items, days, sops, tasks, reports, marks, last] = await Promise.all([
      query<Row>('SELECT employee_id, status, check_in_at, check_out_at FROM attendance WHERE work_date = ? AND employee_id IN (?)', [date, ids]),
      query<Row>(
        `SELECT e.location_id, e.department_id, e.section_id, COUNT(*) AS n, COUNT(a.id) AS marked, SUM(COALESCE(a.status IN ('present','late','half_day','on_duty'), 0)) AS present
         FROM employees e LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? WHERE e.status = 'active' AND e.location_id IN (?) GROUP BY e.location_id, e.department_id, e.section_id`, [date, locations]),
      query<Row>('SELECT submitted_by, MAX(submitted_at) AS at FROM attendance_submissions WHERE work_date = ? AND submitted_by IN (?) GROUP BY submitted_by', [date, ids]),
      query<Row>(
        `SELECT i.location_id, i.department_id, i.section_id, COUNT(*) AS n, SUM(COALESCE(m.done = 1 OR m.answer IS NOT NULL, 0)) AS answered
         FROM section_checklist_items i LEFT JOIN section_checklist_marks m ON m.item_id = i.id AND m.work_date = ?
         WHERE i.location_id IN (?) AND (i.is_active = 1 OR m.done = 1 OR m.answer IS NOT NULL) GROUP BY i.location_id, i.department_id, i.section_id`, [date, locations]),
      query<Row>('SELECT unit_key, submitted_at FROM section_checklist_days WHERE work_date = ? AND submitted_at IS NOT NULL', [date]),
      query<Row>(
        `SELECT e.id, COUNT(*) AS n, SUM(COALESCE(x.status IN ('completed','not_applicable'), 0)) AS done FROM employees e JOIN role_sop_templates t ON t.is_active = 1 AND t.created_at < ?
         LEFT JOIN role_sop_submissions x ON x.template_id = t.id AND x.employee_id = e.id AND x.sop_date = ? WHERE e.id IN (?) AND ${sopAppliesSql()} GROUP BY e.id`, [day.end, date, ids]),
      query<Row>(
        `SELECT ta.employee_id, COUNT(DISTINCT t.id) AS n, COUNT(DISTINCT IF(t.status IN ${TASK_DONE}, t.id, NULL)) AS done FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id
         WHERE ta.employee_id IN (?) AND t.archived_at IS NULL AND t.status <> 'cancelled' AND (t.start_date = ? OR t.due_date = ?) GROUP BY ta.employee_id`, [ids, date, date]),
      query<Row>("SELECT supervisor_id, MAX(submitted_at) AS at FROM department_eod_reports WHERE business_date = ? AND status <> 'draft' AND supervisor_id IN (?) GROUP BY supervisor_id", [date, ids]),
      query<Row>('SELECT changed_by, COUNT(DISTINCT employee_id) AS n, MAX(created_at) AS at FROM attendance_change_log WHERE changed_by IN (?) AND employee_id <> changed_by AND created_at >= ? AND created_at < ? GROUP BY changed_by', [ids, day.start, day.end]),
      query<Row>('SELECT actor_id, MAX(created_at) AS at FROM audit_logs WHERE actor_id IN (?) AND created_at >= ? AND created_at < ? GROUP BY actor_id', [ids, day.start, day.end]),
    ]);
    const of = (rows: Row[], key: string, id: number) => rows.find((r) => Number(r[key]) === id);
    const iso = (v: unknown) => toIso(v as string | null);
    const sum = (rows: Row[], key: string) => rows.reduce((a, r) => a + Number(r[key]), 0);
    const count = (r: Row | undefined) => ({ done: Number(r?.done ?? 0), all: Number(r?.n ?? 0) });
    return people.map((p) => {
      const inUnit = (r: Row) => p.units.some((u) => Number(r.location_id) === u.locationId && (u.scope === 'section' ? num(r.section_id) === u.sectionId : num(r.department_id) === u.departmentId));
      const ownList = (r: Row) => p.units.some((u) => (u.scope === 'section' ? num(r.section_id) === u.sectionId : Number(r.location_id) === u.locationId && num(r.department_id) === u.departmentId && r.section_id === null));
      const team = staff.filter(inUnit);
      const list = items.filter(ownList);
      const keys = p.units.map((u) => (u.scope === 'section' ? `section:${u.sectionId}` : `department:${u.locationId}:${u.departmentId}`));
      const sent = days.filter((d) => keys.includes(String(d.unit_key)));
      const at = of(checkIns, 'employee_id', p.id);
      const times = [of(marks, 'changed_by', p.id)?.at, of(last, 'actor_id', p.id)?.at].map(iso).filter((v): v is string => v !== null).sort();
      return {
        id: p.id, name: p.name, employeeCode: p.code, photoUrl: p.photoUrl, role: p.role, store: p.store, canSignIn: p.canSignIn, kind: p.kind, units: p.units.map((u) => ({ scope: u.scope, name: u.name })),
        checkInAt: iso(at?.check_in_at), checkOutAt: iso(at?.check_out_at), dayStatus: at?.status ? String(at.status) : null,
        team: p.units.length === 0 ? null : { all: sum(team, 'n'), marked: sum(team, 'marked'), present: sum(team, 'present'), submittedAt: iso(of(submissions, 'submitted_by', p.id)?.at) },
        marked: Number(of(marks, 'changed_by', p.id)?.n ?? 0),
        checklist: p.units.length === 0 ? null : { done: sum(list, 'answered'), all: sum(list, 'n'), submittedAt: iso(sent.map((d) => String(d.submitted_at)).sort().pop()) },
        sops: count(of(sops, 'id', p.id)), tasks: count(of(tasks, 'employee_id', p.id)),
        eodAt: iso(of(reports, 'supervisor_id', p.id)?.at), lastAt: times.pop() ?? null,
      };
    });
  }

  private static checkDate(date: string) {
    if (!isValidIsoDate(date) || date > today()) throw ApiError.badRequest('Choose today or a day before.');
  }

  static async list(user: AuthUser, date: string) {
    HeadWorkService.checkDate(date);
    return { date, isToday: date === today(), people: await HeadWorkService.figures(await HeadWorkService.people(user), date) };
  }

  static async one(user: AuthUser, employeeId: number, date: string) {
    HeadWorkService.checkDate(date);
    const person = (await HeadWorkService.people(user)).find((p) => p.id === employeeId);
    if (!person) throw ApiError.forbidden('You cannot see the work of this person.');
    const day = dayBounds(date);
    const lists = person.units.map((u) => (u.scope === 'section' ? { sql: 'i.section_id = ?', params: [u.sectionId] } : { sql: '(i.location_id = ? AND i.department_id = ? AND i.section_id IS NULL)', params: [u.locationId, u.departmentId] }));
    const [[figures], checks, sops, tasks, actions, marked] = await Promise.all([
      HeadWorkService.figures([person], date),
      lists.length === 0 ? [] : query<Row>(
        `SELECT i.id, i.title, i.answer_type, m.done, m.answer, m.note, m.marked_at FROM section_checklist_items i LEFT JOIN section_checklist_marks m ON m.item_id = i.id AND m.work_date = ?
         WHERE (${lists.map((l) => l.sql).join(' OR ')}) AND (i.is_active = 1 OR m.done = 1 OR m.answer IS NOT NULL) ORDER BY i.id`, [date, ...lists.flatMap((l) => l.params)]),
      query<Row>(
        `SELECT t.id, t.title, x.status, x.remarks, x.completed_at FROM employees e JOIN role_sop_templates t ON t.is_active = 1 AND t.created_at < ?
         LEFT JOIN role_sop_submissions x ON x.template_id = t.id AND x.employee_id = e.id AND x.sop_date = ? WHERE e.id = ? AND ${sopAppliesSql()} ORDER BY t.sort_order, t.id`, [day.end, date, employeeId]),
      query<Row>(
        `SELECT DISTINCT t.id, t.title, t.status, t.completed_at FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id
         WHERE ta.employee_id = ? AND t.archived_at IS NULL AND t.status <> 'cancelled' AND (t.start_date = ? OR t.due_date = ?) ORDER BY t.id LIMIT 200`, [employeeId, date, date]),
      query<Row>(
        `SELECT a.action, a.created_at, IF(a.action = 'section_checklist.added', JSON_UNQUOTE(JSON_EXTRACT(a.after_data, '$.titles[0]')), NULL) AS question, e.full_name AS employee, k.title AS task, p.title AS sop, s.name AS section FROM audit_logs a
         LEFT JOIN employees e ON a.entity_type = 'employee' AND e.id = a.entity_id AND e.id <> a.actor_id LEFT JOIN tasks k ON a.entity_type = 'task' AND k.id = a.entity_id
         LEFT JOIN role_sop_templates p ON a.action = 'role_sop.executed' AND p.id = a.entity_id LEFT JOIN mall_sections s ON a.entity_type = 'mall_section' AND s.id = a.entity_id
         WHERE a.actor_id = ? AND a.created_at >= ? AND a.created_at < ? ORDER BY a.id DESC LIMIT 200`, [employeeId, day.start, day.end]),
      query<Row>(
        `SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS minute, MAX(created_at) AS at, COUNT(DISTINCT employee_id) AS n FROM attendance_change_log
         WHERE changed_by = ? AND employee_id <> changed_by AND created_at >= ? AND created_at < ? GROUP BY minute ORDER BY minute DESC LIMIT 100`, [employeeId, day.start, day.end]),
    ]);
    const text = (v: unknown) => (v ? String(v) : null);
    const steps = [
      ...actions.map((a) => ({ at: toIso(a.created_at as string) ?? '', what: wordsFor(String(a.action)), about: text(a.question ?? a.employee ?? a.task ?? a.sop ?? a.section) })),
      ...marked.map((m) => ({ at: toIso(m.at as string) ?? '', what: 'Marked attendance', about: `${Number(m.n)} ${Number(m.n) === 1 ? 'person' : 'people'}` })),
    ].sort((a, b) => b.at.localeCompare(a.at));
    return {
      date, isToday: date === today(), person: figures,
      checklist: checks.map((c) => {
        const read = readAnswer(String(c.answer_type), Number(c.done ?? 0) === 1, text(c.answer));
        return { id: Number(c.id), title: String(c.title), label: read.label, result: read.result, note: text(c.note), at: read.result === 'open' ? null : toIso(c.marked_at as string | null) };
      }),
      sops: sops.map((s) => ({ id: Number(s.id), title: String(s.title), status: s.status ? String(s.status) : 'pending', remarks: text(s.remarks), at: toIso(s.completed_at as string | null) })),
      tasks: tasks.map((t) => ({ id: Number(t.id), title: String(t.title), status: String(t.status), at: toIso(t.completed_at as string | null) })),
      steps,
    };
  }
}
