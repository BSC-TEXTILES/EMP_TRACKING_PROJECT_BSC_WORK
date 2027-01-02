import { query } from '../db/index.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { readAnswer } from '../lib/checklistAnswers.js';
import { dayBounds, localTime, toIso, today } from '../lib/dates.js';
import { followsHeads } from '../lib/headAccess.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds } from '../lib/scope.js';
import { sopAppliesSql } from '../lib/sopAudience.js';
import type { AuthUser } from './AuthService.js';
import { photoIds, TASK_PHOTOS } from './HeadTaskService.js';
import { HEAD_ROLE_SLUGS } from './SectionHeadService.js';

/**
 * What the heads and the Junior Admin Managers did on a day. Everything shown was written down by their
 * own work: attendance, checklist, SOPs, tasks, the end-of-day report and the change history.
 * Two or three heads can share a unit: what one of them sent counts for all, with the name of who sent it.
 * A department head sees the section heads of the own departments; managers see those of their stores.
 */

type Row = Record<string, unknown>;
type Kind = 'department' | 'section' | 'junior_admin' | 'supervisor';
interface Unit { scope: 'department' | 'section'; name: string; department: string | null; locationId: number; departmentId: number | null; sectionId: number | null }
interface Person { id: number; name: string; code: string; photoUrl: string | null; role: string; store: string | null; canSignIn: boolean; kind: Kind; units: Unit[] }

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const TASK_DONE = "('completed','verified','approved','pending_approval')";
const DONE = ['completed', 'verified', 'approved', 'pending_approval'];
/** A task of the day: it starts, runs or ends then, or it was finished then although it was for another day. */
const TASK_OF_DAY = '(t.start_date = ? OR t.due_date = ? OR (t.start_date < ? AND t.due_date > ?) OR (ta.completed_at >= ? AND ta.completed_at < ?) OR (t.completed_at >= ? AND t.completed_at < ?))';
const taskOfDay = (date: string) => { const { start, end } = dayBounds(date); return [date, date, date, date, start, end, start, end]; };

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
  'support_request.created': 'Sent a support request', 'carry_bags.saved': 'Updated the carry bags', 'carry_bags.size_added': 'Added a carry bag size', 'attendance.report_exported': 'Downloaded an attendance report', 'daily_report.submitted': 'Sent the daily report', 'attendance.correction_requested': 'Asked for an attendance correction',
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
    // A department head may hold any supervisor role, so among heads the unit decides and not the role.
    const level = manager ? Math.max(user.roleLevel ?? 0, 45) : 40;
    const below = "e.status = 'active' AND e.id <> ? AND (r.level < ? OR r.slug = 'department_head')";
    const fields = 'e.id, e.full_name, e.employee_code, e.photo_url, e.app_access, r.name AS role_name, l.name AS store';
    const rows = await query<Row>(
      `SELECT ${fields}, sa.scope_type, sa.location_id, COALESCE(sa.department_id, s.department_id) AS department_id, sa.section_id, COALESCE(s.name, d.name) AS unit_name, COALESCE(d.name, sd.name) AS department_name
       FROM supervisor_assignments sa JOIN employees e ON e.id = sa.employee_id JOIN roles r ON r.id = e.role_id JOIN locations l ON l.id = sa.location_id
       LEFT JOIN mall_sections s ON s.id = sa.section_id LEFT JOIN departments d ON d.id = sa.department_id LEFT JOIN departments sd ON sd.id = s.department_id
       WHERE sa.is_active = 1 AND sa.scope_type IN ('department','section') AND ${below} ${manager ? '' : `AND (${mine})`} ${stores === null ? '' : 'AND sa.location_id IN (?)'}
       ORDER BY sa.scope_type, unit_name, sa.id`,
      [user.id, level, ...(manager ? [] : own.flatMap((o) => [o.location_id, o.department_id])), ...(stores === null ? [] : [stores])]);
    const helpers = !manager ? [] : await query<Row>(
      // Supervisors nobody gave a section or department yet work all the same, so they are followed too.
      `SELECT ${fields}, r.slug FROM employees e JOIN roles r ON r.id = e.role_id AND r.slug IN (?) LEFT JOIN locations l ON l.id = e.location_id
       WHERE ${below} AND (r.slug = 'junior_admin_manager' OR NOT EXISTS (SELECT 1 FROM supervisor_assignments x WHERE x.employee_id = e.id AND x.is_active = 1 AND x.scope_type IN ('department','section')))
         ${stores === null ? '' : 'AND e.location_id IN (?)'}`, [HEAD_ROLE_SLUGS, user.id, level, ...(stores === null ? [] : [stores])]);
    const found = new Map<number, Person>();
    for (const r of [...helpers, ...rows]) {
      const id = Number(r.id);
      const p = found.get(id) ?? {
        id, name: String(r.full_name), code: String(r.employee_code), photoUrl: r.photo_url ? String(r.photo_url) : null, role: String(r.role_name), store: r.store ? String(r.store) : null,
        canSignIn: Number(r.app_access) === 1, kind: r.scope_type ? (String(r.scope_type) as Kind) : r.slug === 'junior_admin_manager' ? 'junior_admin' : 'supervisor', units: [],
      };
      if (r.scope_type) {
        p.units.push({ scope: String(r.scope_type) as Unit['scope'], name: r.unit_name ? String(r.unit_name) : '', department: r.department_name ? String(r.department_name) : null, locationId: Number(r.location_id), departmentId: num(r.department_id), sectionId: num(r.section_id) });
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
      query<Row>(`SELECT x.location_id, x.department_id, x.section_id, x.submitted_by AS by_id, e.full_name, x.submitted_at AS at FROM attendance_submissions x JOIN employees e ON e.id = x.submitted_by
                  WHERE x.work_date = ? AND (x.submitted_by IN (?) OR x.location_id IN (?))`, [date, ids, locations]),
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
         WHERE ta.employee_id IN (?) AND t.archived_at IS NULL AND t.status <> 'cancelled' AND ${TASK_OF_DAY} GROUP BY ta.employee_id`, [ids, ...taskOfDay(date)]),
      query<Row>(`SELECT x.location_id, x.department_id, x.section_id, x.supervisor_id AS by_id, e.full_name, x.submitted_at AS at FROM department_eod_reports x JOIN employees e ON e.id = x.supervisor_id
                  WHERE x.business_date = ? AND x.status NOT IN ('draft','revision_requested') AND (x.supervisor_id IN (?) OR x.location_id IN (?))`, [date, ids, locations]),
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
      // Their own, else the one the other head of the same unit sent.
      const sentOf = (rows: Row[]) => {
        const exact = (r: Row) => p.units.some((u) => (u.scope === 'section' ? num(r.section_id) === u.sectionId : Number(r.location_id) === u.locationId && num(r.department_id) === u.departmentId && r.section_id === null));
        const own = rows.filter((r) => Number(r.by_id) === p.id);
        const last = [...(own.length > 0 ? own : rows.filter(exact))].sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1);
        return { at: iso(last?.at), by: last && own.length === 0 ? String(last.full_name) : null };
      };
      const [attendance, eod] = [sentOf(submissions), sentOf(reports)];
      const times = [of(marks, 'changed_by', p.id)?.at, of(last, 'actor_id', p.id)?.at].map(iso).filter((v): v is string => v !== null).sort();
      return {
        id: p.id, name: p.name, employeeCode: p.code, photoUrl: p.photoUrl, role: p.role, store: p.store, canSignIn: p.canSignIn, kind: p.kind, units: p.units.map((u) => ({ scope: u.scope, name: u.name, department: u.department })),
        checkInAt: iso(at?.check_in_at), checkOutAt: iso(at?.check_out_at), dayStatus: at?.status ? String(at.status) : null,
        team: p.units.length === 0 ? null : { all: sum(team, 'n'), marked: sum(team, 'marked'), present: sum(team, 'present'), submittedAt: attendance.at, submittedBy: attendance.by },
        marked: Number(of(marks, 'changed_by', p.id)?.n ?? 0),
        checklist: p.units.length === 0 ? null : { done: sum(list, 'answered'), all: sum(list, 'n'), submittedAt: iso(sent.map((d) => String(d.submitted_at)).sort().pop()) },
        sops: count(of(sops, 'id', p.id)), tasks: count(of(tasks, 'employee_id', p.id)),
        eodAt: eod.at, eodBy: eod.by, lastAt: times.pop() ?? null,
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

  /**
   * Everything the heads had to do on a day in one list: tasks, daily SOPs and checklist questions, with
   * who did it, when, and the photo. Work that two heads share is there once.
   */
  static async work(user: AuthUser, date: string) {
    HeadWorkService.checkDate(date);
    const people = await HeadWorkService.people(user);
    const answer = { date, isToday: date === today(), people: people.map((p) => ({ id: p.id, name: p.name, photoUrl: p.photoUrl, kind: p.kind, role: p.role, store: p.store, units: p.units.map((u) => ({ scope: u.scope, name: u.name, department: u.department })) })) };
    if (people.length === 0) return { ...answer, items: [] };
    const ids = people.map((p) => p.id);
    const day = dayBounds(date);
    const sections = [0, ...people.flatMap((p) => p.units.filter((u) => u.scope === 'section').map((u) => u.sectionId))];
    const departments = [0, ...people.flatMap((p) => p.units.filter((u) => u.scope === 'department').map((u) => u.departmentId))];
    const [tasks, sops, checks] = await Promise.all([
      query<Row>(
        `SELECT t.id, t.title, t.status, t.due_date, t.due_time, t.evidence_file_id, t.metric_value, t.metric_label, t.metric_unit, t.submitted_at, t.completed_at, t.rejection_reason, a.full_name AS approver, ${TASK_PHOTOS} AS photo_ids,
                f.mime_type, ta.employee_id, ta.status AS own_status, ta.completed_at AS own_at, ta.completion_note
         FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id LEFT JOIN employees a ON a.id = t.approved_by LEFT JOIN files f ON f.id = t.evidence_file_id
         WHERE ta.employee_id IN (?) AND t.archived_at IS NULL AND t.status <> 'cancelled' AND ${TASK_OF_DAY} ORDER BY t.id LIMIT 5000`, [ids, ...taskOfDay(date)]),
      query<Row>(
        `SELECT t.id, t.title, e.id AS employee_id, x.status, x.remarks, x.completed_at FROM employees e JOIN role_sop_templates t ON t.is_active = 1 AND t.created_at < ?
         LEFT JOIN role_sop_submissions x ON x.template_id = t.id AND x.employee_id = e.id AND x.sop_date = ? WHERE e.id IN (?) AND ${sopAppliesSql()} LIMIT 5000`, [day.end, date, ids]),
      query<Row>(
        `SELECT i.id, i.title, i.answer_type, i.location_id, i.department_id, i.section_id, m.done, m.answer, m.note, m.marked_at, m.marked_by
         FROM section_checklist_items i LEFT JOIN section_checklist_marks m ON m.item_id = i.id AND m.work_date = ?
         WHERE (i.section_id IN (?) OR (i.section_id IS NULL AND i.department_id IN (?))) AND (i.is_active = 1 OR m.done = 1 OR m.answer IS NOT NULL) LIMIT 5000`, [date, sections, departments]),
    ]);
    const text = (v: unknown) => (v ? String(v) : null);
    const now = localTime().slice(0, 5);
    type State = 'done' | 'wip' | 'not_done' | 'na' | 'open';
    interface Item { kind: 'task' | 'sop' | 'checklist'; id: number; title: string; people: number[]; state: State; at: string | null; late: boolean; due: string | null; value: string | null; note: string | null; photoId: number | null; photoIsImage: boolean; photoIds: number[]; checkedBy: string | null; toCheck: boolean }
    const none = { late: false, due: null, value: null, note: null, photoId: null, photoIsImage: false, photoIds: [], checkedBy: null, toCheck: false };
    const items: Item[] = [];
    const byTask = new Map<number, Row[]>();
    for (const t of tasks) byTask.set(Number(t.id), [...(byTask.get(Number(t.id)) ?? []), t]);
    for (const [id, rows] of byTask) {
      const t = rows[0];
      const done = DONE.includes(String(t.status));
      // Of a shared task, the one who finished it; as long as it is open it belongs to all of them.
      const finisher = done ? rows.filter((r) => r.own_at && DONE.includes(String(r.own_status))) : [];
      const dueDay = t.due_date ? String(t.due_date).slice(0, 10) : null;
      const due = t.due_time ? String(t.due_time).slice(0, 5) : null;
      items.push({
        ...none, kind: 'task', id, title: String(t.title), people: (finisher.length > 0 ? finisher : rows).map((r) => Number(r.employee_id)), state: done ? 'done' : 'open',
        at: done ? toIso((finisher[0]?.own_at ?? t.submitted_at ?? t.completed_at) as string | null) : null,
        late: !done && dueDay !== null && (dueDay < today() || (dueDay === today() && due !== null && due < now)), due: dueDay === date ? due : null,
        value: t.metric_value === null ? null : [t.metric_label, Number(t.metric_value).toLocaleString('en-IN'), t.metric_unit].filter(Boolean).join(' '),
        note: text(finisher[0]?.completion_note ?? (t.status === 'rejected' ? t.rejection_reason : null)), photoId: num(t.evidence_file_id), photoIsImage: String(t.mime_type ?? '').startsWith('image/'), photoIds: photoIds(t.photo_ids),
        checkedBy: text(t.approver), toCheck: t.status === 'pending_approval',
      });
    }
    for (const s of sops) {
      const state: State = s.status === 'completed' ? 'done' : s.status === 'not_completed' ? 'not_done' : s.status === 'not_applicable' ? 'na' : 'open';
      items.push({ ...none, kind: 'sop', id: Number(s.id), title: String(s.title), people: [Number(s.employee_id)], state, at: state === 'open' ? null : toIso(s.completed_at as string | null), note: text(s.remarks) });
    }
    for (const c of checks) {
      const heads = people.filter((p) => p.units.some((u) => (u.scope === 'section' ? num(c.section_id) === u.sectionId : c.section_id === null && Number(c.location_id) === u.locationId && num(c.department_id) === u.departmentId)));
      if (heads.length === 0) continue;
      const read = readAnswer(String(c.answer_type), Number(c.done ?? 0) === 1, text(c.answer));
      const by = heads.find((p) => p.id === Number(c.marked_by));
      items.push({ ...none, kind: 'checklist', id: Number(c.id), title: String(c.title), people: read.result !== 'open' && by ? [by.id] : heads.map((p) => p.id), state: read.result, at: read.result === 'open' ? null : toIso(c.marked_at as string | null), value: read.result === 'open' ? null : read.label, note: text(c.note) });
    }
    // The newest first; what is still open at the end, late things first.
    return { ...answer, items: items.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')) || Number(b.late) - Number(a.late) || a.title.localeCompare(b.title)) };
  }

  /** Used by FileService: whoever follows a head may open the photo of that head's task. */
  static async mayReadProof(user: AuthUser, fileId: number): Promise<boolean> {
    const doers = (await query<{ employee_id: number }>(
      `SELECT ta.employee_id FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id
       WHERE t.evidence_file_id = ? OR EXISTS (SELECT 1 FROM task_attachments x WHERE x.task_id = t.id AND x.file_id = ?)`, [fileId, fileId])).map((r) => Number(r.employee_id));
    if (doers.length === 0) return false;
    return (await HeadWorkService.people(user).catch(() => [])).some((p) => doers.includes(p.id));
  }

  static async one(user: AuthUser, employeeId: number, date: string) {
    HeadWorkService.checkDate(date);
    const person = (await HeadWorkService.people(user)).find((p) => p.id === employeeId);
    if (!person) throw ApiError.forbidden('You cannot see the work of this person.');
    const day = dayBounds(date);
    const lists = person.units.map((u) => (u.scope === 'section' ? { sql: 'i.section_id = ?', params: [u.sectionId] } : { sql: '(i.location_id = ? AND i.department_id = ? AND i.section_id IS NULL)', params: [u.locationId, u.departmentId] }));
    const keys = person.units.map((u) => (u.scope === 'section' ? `section:${u.sectionId}` : `department:${u.locationId}:${u.departmentId}`));
    const [[figures], checks, sops, tasks, actions, marked, sent] = await Promise.all([
      HeadWorkService.figures([person], date),
      lists.length === 0 ? [] : query<Row>(
        `SELECT i.id, i.title, i.answer_type, m.done, m.answer, m.note, m.marked_at FROM section_checklist_items i LEFT JOIN section_checklist_marks m ON m.item_id = i.id AND m.work_date = ?
         WHERE (${lists.map((l) => l.sql).join(' OR ')}) AND (i.is_active = 1 OR m.done = 1 OR m.answer IS NOT NULL) ORDER BY i.id`, [date, ...lists.flatMap((l) => l.params)]),
      query<Row>(
        `SELECT t.id, t.title, x.status, x.remarks, x.completed_at FROM employees e JOIN role_sop_templates t ON t.is_active = 1 AND t.created_at < ?
         LEFT JOIN role_sop_submissions x ON x.template_id = t.id AND x.employee_id = e.id AND x.sop_date = ? WHERE e.id = ? AND ${sopAppliesSql()} ORDER BY t.sort_order, t.id`, [day.end, date, employeeId]),
      query<Row>(
        `SELECT DISTINCT t.id, t.title, t.status, t.completed_at FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id
         WHERE ta.employee_id = ? AND t.archived_at IS NULL AND t.status <> 'cancelled' AND ${TASK_OF_DAY} ORDER BY t.id LIMIT 200`, [employeeId, ...taskOfDay(date)]),
      query<Row>(
        `SELECT a.action, a.created_at, IF(a.action = 'section_checklist.added', JSON_UNQUOTE(JSON_EXTRACT(a.after_data, '$.titles[0]')), NULL) AS question, e.full_name AS employee, k.title AS task, p.title AS sop, s.name AS section FROM audit_logs a
         LEFT JOIN employees e ON a.entity_type = 'employee' AND e.id = a.entity_id AND e.id <> a.actor_id LEFT JOIN tasks k ON a.entity_type = 'task' AND k.id = a.entity_id
         LEFT JOIN role_sop_templates p ON a.action = 'role_sop.executed' AND p.id = a.entity_id LEFT JOIN mall_sections s ON a.entity_type = 'mall_section' AND s.id = a.entity_id
         WHERE a.actor_id = ? AND a.created_at >= ? AND a.created_at < ? ORDER BY a.id DESC LIMIT 200`, [employeeId, day.start, day.end]),
      query<Row>(
        `SELECT DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS minute, MAX(created_at) AS at, COUNT(DISTINCT employee_id) AS n FROM attendance_change_log
         WHERE changed_by = ? AND employee_id <> changed_by AND created_at >= ? AND created_at < ? GROUP BY minute ORDER BY minute DESC LIMIT 100`, [employeeId, day.start, day.end]),
      keys.length === 0 ? [] : query<Row>(
        `SELECT d.remarks, d.submitted_at, e.full_name FROM section_checklist_days d LEFT JOIN employees e ON e.id = d.submitted_by
         WHERE d.unit_key IN (?) AND d.work_date = ? AND d.submitted_at IS NOT NULL ORDER BY d.submitted_at`, [keys, date]),
    ]);
    const text = (v: unknown) => (v ? String(v) : null);
    const steps = [
      ...actions.map((a) => ({ at: toIso(a.created_at as string) ?? '', what: wordsFor(String(a.action)), about: text(a.question ?? a.employee ?? a.task ?? a.sop ?? a.section) })),
      ...marked.map((m) => ({ at: toIso(m.at as string) ?? '', what: 'Marked attendance', about: `${Number(m.n)} ${Number(m.n) === 1 ? 'person' : 'people'}` })),
    ].sort((a, b) => b.at.localeCompare(a.at));
    return {
      date, isToday: date === today(), person: figures,
      submissions: sent.map((s) => ({ at: toIso(s.submitted_at as string), by: text(s.full_name), remarks: text(s.remarks) })),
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
