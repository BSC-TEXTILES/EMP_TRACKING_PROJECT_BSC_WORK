import ExcelJS from 'exceljs';
import { query } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { dayBounds, daysBetween, endOfMonth, formatDateDDMMYYYY, localDate, parseUtc, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { pdfReport, type Tone } from '../lib/pdfReport.js';
import { allowedLocationIds, reportScope } from '../lib/scope.js';
import { columnOf, people } from './AttendanceReportService.js';
import type { AuthUser } from './AuthService.js';

/**
 * How well a store, floor, department or section is doing. Everything comes from what is written
 * down anyway: attendance, daily SOPs, tasks, the heads' checklists and the store audits. The
 * health is the plain average of those that have figures; open issues and repairs are only named.
 */

export const HEALTH_GROUPS = ['store', 'floor', 'department', 'section'] as const;
export type HealthGroup = (typeof HEALTH_GROUPS)[number];
export interface HealthFilters { groupBy?: HealthGroup; month?: string; date?: string }

const MEASURES = [['attendance', 'Attendance'], ['sops', 'SOPs'], ['tasks', 'Tasks'], ['checklist', 'Checklist'], ['audit', 'Store audit']] as const;
type Measure = (typeof MEASURES)[number][0];
interface Count { done: number; all: number }
interface Group { name: string; people: Set<number>; notMarked: number; counts: Record<Measure, Count>; issues: number; repairs: number }
interface Place { store: number | null; floor: number | null; department: number | null; section: number | null }

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const group = (name: string): Group => ({
  name, people: new Set(), notMarked: 0, issues: 0, repairs: 0,
  counts: { attendance: { done: 0, all: 0 }, sops: { done: 0, all: 0 }, tasks: { done: 0, all: 0 }, checklist: { done: 0, all: 0 }, audit: { done: 0, all: 0 } },
});
/** 100 only when nothing at all is missing. */
export const percent = ({ done, all }: Count) => (all > 0 ? Math.min(done < all ? 99 : 100, Math.round((done / all) * 100)) : null);
export const levelOf = (score: number | null) => (score === null ? 'No figures yet' : score >= 80 ? 'Good' : score >= 50 ? 'Needs attention' : 'Poor');
const toneOf = (score: number | null): Tone => (score === null ? 'quiet' : score >= 80 ? 'good' : score >= 50 ? 'warn' : 'bad');

function finish(g: Group) {
  const measures = Object.fromEntries(MEASURES.map(([key]) => [key, percent(g.counts[key])])) as Record<Measure, number | null>;
  const known = MEASURES.flatMap(([key]) => measures[key] ?? []);
  const score = known.length > 0 ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
  return { name: g.name, employees: g.people.size, score, level: levelOf(score), ...measures, counts: g.counts, notMarked: g.notMarked, issues: g.issues, repairs: g.repairs };
}

/** Somebody who looks after a part of the store gets no figures for the whole of it. */
async function groupsFor(user: AuthUser) {
  if (!['*', 'attendance.view.team', 'attendance.view.all', 'attendance.manage'].some((p) => user.permissions.includes(p))) throw ApiError.forbidden('This report is for heads and managers.');
  const scope = await reportScope(user);
  const groups: HealthGroup[] = scope.sectionIds && !scope.departmentIds && !scope.floorIds ? ['section'] : scope.departmentIds ? ['department', 'section'] : scope.floorIds ? ['floor', 'department', 'section'] : [...HEALTH_GROUPS];
  return { scope, groups };
}

export class HealthReportService {
  static async report(user: AuthUser, f: HealthFilters) {
    const { scope, groups: allowed } = await groupsFor(user);
    const groupBy = f.groupBy ?? allowed[0];
    if (!allowed.includes(groupBy)) throw ApiError.forbidden('You can see this report for your own part of the store only.');
    const now = today();
    if (f.date && (!isValidIsoDate(f.date) || f.date > now)) throw ApiError.badRequest('Choose today or a day before.');
    const month = f.date ? f.date.slice(0, 7) : f.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(f.month) ? f.month : now.slice(0, 7);
    if (month > now.slice(0, 7)) throw ApiError.badRequest('Choose this month or a month before.');
    const from = f.date ?? `${month}-01`;
    const to = f.date ?? (month === now.slice(0, 7) ? now : endOfMonth(from));

    const stores = await allowedLocationIds(user);
    const names = async (sql: string) => new Map((await query<{ id: number; name: string }>(sql)).map((r) => [Number(r.id), r.name]));
    const [storeNames, floorNames, departmentNames, sectionNames, team] = await Promise.all([
      names('SELECT id, name FROM locations'), names('SELECT id, name FROM mall_floors'), names('SELECT id, name FROM departments'), names('SELECT id, name FROM mall_sections'), people(user, {}, month),
    ]);
    const labels = { store: storeNames, floor: floorNames, department: departmentNames, section: sectionNames };

    const found = new Map<string, Group & { store: number }>();
    const total = group('All together');
    /** The group of a place and the total. What belongs to no such group, as a department's checklist among sections, still counts in the total. */
    const at = (p: Place, always = false): Group[] => {
      if (!p.store) return [];
      const id = p[groupBy];
      if (!id && !always) return [total];
      const key = `${p.store}:${id ?? 0}`;
      if (!found.has(key)) found.set(key, { ...group(id ? labels[groupBy].get(id) ?? '' : `No ${groupBy}`), store: p.store });
      return [found.get(key)!, total];
    };
    const mine = (p: Place) => p.store !== null && (stores === null || stores.includes(p.store)) && ((!scope.floorIds && !scope.departmentIds && !scope.sectionIds)
      || Boolean((p.floor && scope.floorIds?.includes(p.floor)) || (p.department && scope.departmentIds?.includes(p.department)) || (p.section && scope.sectionIds?.includes(p.section))));
    const add = (groups: Group[], key: Measure, done: number, all: number) => { for (const g of groups) { g.counts[key].done += done; g.counts[key].all += all; } };
    const placeIn = (r: Record<string, unknown>): Place => ({ store: num(r.location_id), floor: num(r.floor_id), department: num(r.department_id), section: num(r.section_id) });

    // ---- what comes from the people
    const ids = [0, ...team.map((p) => p.id)];
    const days = dayBounds(from).start;
    const until = dayBounds(to).end;
    const [homes, sops, tasks, checks, audits, issues, repairs] = await Promise.all([
      query<Record<string, unknown>>('SELECT e.id, e.location_id, COALESCE(e.floor_id, s.floor_id) AS floor_id, e.department_id, e.section_id FROM employees e LEFT JOIN mall_sections s ON s.id = e.section_id WHERE e.id IN (?)', [ids]),
      query<{ employee_id: number; done: string; n: string }>(
        "SELECT employee_id, SUM(status = 'completed') AS done, COUNT(*) AS n FROM role_sop_submissions WHERE sop_date BETWEEN ? AND ? AND status <> 'not_applicable' AND employee_id IN (?) GROUP BY employee_id", [from, to, ids]),
      // As in the end-of-day report: due then, finished then, or started and still open.
      query<{ id: number; employee_id: number; done: number }>(
        `SELECT DISTINCT t.id, ta.employee_id, t.status = 'completed' AS done FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id
         WHERE t.archived_at IS NULL AND t.status <> 'cancelled' AND ta.employee_id IN (?)
           AND (t.due_date BETWEEN ? AND ? OR (COALESCE(t.start_date, t.due_date, DATE(t.created_at)) <= ? AND t.status <> 'completed') OR (t.completed_at >= ? AND t.completed_at < ?))`, [ids, from, to, to, days, until]),
      query<Record<string, unknown>>(
        `SELECT i.location_id, COALESCE(i.department_id, s.department_id) AS department_id, i.section_id, COALESCE(s.floor_id, d.floor_id) AS floor_id, i.is_active, i.created_at,
                (SELECT COUNT(*) FROM section_checklist_marks m WHERE m.item_id = i.id AND m.work_date BETWEEN ? AND ?) AS marked,
                (SELECT COUNT(*) FROM section_checklist_marks m WHERE m.item_id = i.id AND m.work_date BETWEEN ? AND ? AND m.done = 1) AS done,
                (SELECT COUNT(*) FROM section_checklist_marks m WHERE m.item_id = i.id AND m.work_date BETWEEN ? AND ? AND m.answer = 'na') AS na
         FROM section_checklist_items i LEFT JOIN mall_sections s ON s.id = i.section_id LEFT JOIN departments d ON d.id = COALESCE(i.department_id, s.department_id)`, [from, to, from, to, from, to]),
      query<Record<string, unknown>>(
        "SELECT location_id, floor_id, NULL AS department_id, NULL AS section_id, compliant_count, total_tasks - na_count AS scorable FROM floor_audit_reports WHERE status = 'submitted' AND audit_date BETWEEN ? AND ? AND total_tasks > na_count", [from, to]),
      query<Record<string, unknown>>(
        `SELECT x.location_id, x.department_id, x.section_id, COALESCE(s.floor_id, d.floor_id) AS floor_id FROM issues x LEFT JOIN mall_sections s ON s.id = x.section_id LEFT JOIN departments d ON d.id = x.department_id
         WHERE x.status NOT IN ('resolved','closed')`),
      query<Record<string, unknown>>(
        `SELECT x.location_id, x.department_id, x.section_id, COALESCE(x.floor_id, s.floor_id, d.floor_id) AS floor_id FROM support_requests x LEFT JOIN mall_sections s ON s.id = x.section_id LEFT JOIN departments d ON d.id = x.department_id
         WHERE x.kind = 'maintenance' AND x.status IN ('open','in_progress')`),
    ]);
    const home = new Map(homes.map((r) => [Number(r.id), placeIn(r)]));
    const [first, last] = [Number(from.slice(8)), Number(to.slice(8))];
    for (const p of team) {
      const place = home.get(p.id);
      if (!place) continue;
      const groups = at(place, true);
      for (const g of groups) g.people.add(p.id);
      for (const [n, cell] of Object.entries(p.days)) {
        if (cell.code === '-' || Number(n) < first || Number(n) > last) continue;
        const mark = columnOf(cell.code);
        if (mark === 'notMarked') for (const g of groups) g.notMarked += 1;
        else if (mark !== 'off') add(groups, 'attendance', mark === 'present' || mark === 'half' ? 1 : 0, 1);
      }
    }
    for (const r of sops) add(at(home.get(Number(r.employee_id))!, true), 'sops', Number(r.done), Number(r.n));
    // A task of three people is one task for their section.
    const counted = new Set<string>();
    for (const t of tasks) {
      const place = home.get(Number(t.employee_id))!;
      for (const [g, key] of at(place, true).map((x) => [x, `${t.id}:${x === total ? 'all' : `${place.store}:${place[groupBy] ?? 0}`}`] as const)) {
        if (counted.has(key)) continue;
        counted.add(key);
        add([g], 'tasks', Number(t.done), 1);
      }
    }

    // ---- what belongs to a place
    for (const r of checks) {
      const place = placeIn(r);
      if (!mine(place)) continue;
      const since = localDate(parseUtc(String(r.created_at))!);
      const expected = Number(r.is_active) ? Math.max(0, daysBetween(since > from ? since : from, to) + 1) : 0;
      add(at(place), 'checklist', Number(r.done), Math.max(0, Math.max(expected, Number(r.marked)) - Number(r.na)));
    }
    for (const r of audits) { const place = placeIn(r); if (mine(place)) add(at(place), 'audit', Number(r.compliant_count), Number(r.scorable)); }
    for (const r of issues) { const place = placeIn(r); if (mine(place)) for (const g of at(place)) g.issues += 1; }
    for (const r of repairs) { const place = placeIn(r); if (mine(place)) for (const g of at(place)) g.repairs += 1; }

    const several = new Set([...found.values()].map((g) => g.store)).size > 1 && groupBy !== 'store';
    return {
      groupBy, groups: allowed, day: f.date ?? null, month, from, to, total: finish(total),
      // The ones that need somebody come first.
      rows: [...found.values()].map((g) => ({ ...finish(g), name: several ? `${g.name}, ${storeNames.get(g.store) ?? ''}` : g.name }))
        .sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || a.name.localeCompare(b.name)),
    };
  }

  static async export(user: AuthUser, f: HealthFilters, format: 'pdf' | 'xlsx', ip?: string) {
    const r = await HealthReportService.report(user, f);
    const period = r.day ? formatDateDDMMYYYY(r.day) : `${formatDateDDMMYYYY(r.from)} to ${formatDateDDMMYYYY(r.to)}`;
    const title = `${{ store: 'Store', floor: 'Floor', department: 'Department', section: 'Section' }[r.groupBy]} health`;
    const filename = `BSC-${r.groupBy}-health-${r.day ?? r.month}.${format}`;
    await recordAudit({ actorId: user.id, action: 'health.report_exported', entityType: 'report', after: { ...f, format, rows: r.rows.length }, ip });
    const how = 'Health is the average of attendance, SOPs, tasks, checklist and store audit, as far as there are figures. Good from 80%, needs attention from 50%, poor below. Days nobody marked are not counted in the attendance; they are named on their own. Issues and repairs are those open now.';
    const share = (n: number | null) => (n === null ? '-' : `${n}%`);
    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Health');
      ws.addRow([`BSC Textiles, ${title.toLowerCase()}`]).font = { bold: true, size: 13 };
      ws.addRow([period]);
      ws.addRow([how]);
      ws.addRow([]);
      ws.addRow([title.split(' ')[0], 'Employees', 'Health %', 'Result', ...MEASURES.map(([, label]) => `${label} %`), 'Attendance not marked (days)', 'Open issues', 'Open repairs']).font = { bold: true };
      for (const g of [...r.rows, r.total]) ws.addRow([g.name, g.employees, g.score, g.level, ...MEASURES.map(([key]) => g[key]), g.notMarked, g.issues, g.repairs]);
      ws.lastRow!.font = { bold: true };
      [36, 11, 10, 17, 13, 9, 9, 12, 13, 27, 12, 13].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
      return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    }
    const t = r.total;
    const buffer = await pdfReport('landscape', (doc) => {
      doc.title(title, [`${period}   ·   ${r.rows.length} ${r.groupBy}${r.rows.length === 1 ? '' : 's'}, ${t.employees} employees`], undefined, 'HEALTH REPORT');
      const rings = [
        { label: 'Health', percent: t.score, note: t.level },
        ...MEASURES.filter(([key]) => t[key] !== null).map(([key, label]) => ({ label, percent: t[key], note: key === 'attendance' ? 'of the marked days' : `${t.counts[key].done} of ${t.counts[key].all}` })),
      ];
      const perRow = rings.length > 4 ? 3 : 4;
      for (let i = 0; i < rings.length; i += perRow) doc.rings(rings.slice(i, i + perRow));
      doc.heading(`Each ${r.groupBy}`, 'The lowest first');
      if (r.rows.length === 0) doc.text('There are no figures for this time.');
      else {
        doc.table([[title.split(' ')[0], 25], ['Staff', 6], ['Health', 7], ['Result', 14], ...MEASURES.map(([, label]) => [label, 10] as [string, number]), ['Not marked', 8], ['Open issues', 7], ['Open repairs', 8]],
          r.rows.map((g) => [g.name, String(g.employees), share(g.score), { chip: g.level, tone: toneOf(g.score) }, ...MEASURES.map(([key]) => (g[key] === null ? '-' : { chip: `${g[key]}%`, tone: toneOf(g[key]) })), String(g.notMarked), String(g.issues), String(g.repairs)]));
      }
      doc.text(how);
    });
    return { buffer, filename, contentType: 'application/pdf' };
  }
}
