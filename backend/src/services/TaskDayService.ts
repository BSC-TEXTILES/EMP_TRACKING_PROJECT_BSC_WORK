import ExcelJS from 'exceljs';
import { query } from '../db/index.js';
import { addDays, toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import type { AuthUser } from './AuthService.js';
import { photoIds, TASK_PHOTOS } from './HeadTaskService.js';
import { assertTaskPerson, TASK_DAY, onDay, taskAccessClause } from './TaskService.js';

const HANDED_IN = "('completed','verified','approved','pending_approval')";
/** Longest period one page of figures covers. */
const MAX_DAYS = 370;

export interface FigureCell { taskId: number; value: number | null; status: string; at: string | null; note: string | null; photoIds: number[] }
export interface FigureRow { date: string; employeeId: number; name: string; photoUrl: string | null; store: string | null; cells: Record<string, FigureCell> }
export interface FigureSet { name: string; columns: { label: string; unit: string | null; adds: boolean }[]; rows: FigureRow[]; totals: Record<string, number> }

/** The tasks of one day seen per person, and the numbers people write in their tasks, day by day. */
export class TaskDayService {
  /** Everyone with tasks on a day: how many, how many are done, how many photos. */
  static async people(user: AuthUser, filters: { day: string; locationId?: number | null }) {
    const access = await taskAccessClause(user);
    const day = onDay(filters.day);
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.full_name, e.employee_code, e.photo_url, dg.title AS designation, d.name AS department, l.name AS store,
              COUNT(*) AS total, SUM(t.status IN ${HANDED_IN}) AS done, SUM(t.status = 'pending_approval') AS to_check, SUM(t.status = 'rejected') AS sent_back,
              SUM(t.status NOT IN ${HANDED_IN} AND t.due_date IS NOT NULL AND t.due_date < ?) AS late,
              SUM((SELECT COUNT(*) FROM task_attachments x JOIN files f ON f.id = x.file_id AND f.mime_type LIKE 'image/%' WHERE x.task_id = t.id)) AS photos,
              MAX(COALESCE(t.submitted_at, t.completed_at)) AS last_done
       FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id JOIN employees e ON e.id = ta.employee_id
       LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN locations l ON l.id = e.location_id
       WHERE t.archived_at IS NULL AND t.status <> 'cancelled' ${access.clause} AND ${day.sql} ${filters.locationId ? 'AND e.location_id = ?' : ''}
       GROUP BY e.id, e.full_name, e.employee_code, e.photo_url, dg.title, d.name, l.name ORDER BY e.full_name LIMIT 1000`,
      [today(), ...access.params, ...day.params, ...(filters.locationId ? [filters.locationId] : [])],
    );
    return {
      day: filters.day,
      people: rows.map((r) => ({
        id: Number(r.id), name: String(r.full_name), code: String(r.employee_code), photoUrl: r.photo_url ? String(r.photo_url) : null,
        designation: r.designation ? String(r.designation) : null, department: r.department ? String(r.department) : null, store: r.store ? String(r.store) : null,
        total: Number(r.total), done: Number(r.done ?? 0), toCheck: Number(r.to_check ?? 0), sentBack: Number(r.sent_back ?? 0), late: Number(r.late ?? 0), photos: Number(r.photos ?? 0),
        lastDoneAt: toIso(r.last_done as string | null),
      })),
    };
  }

  /** What was written into the tasks that ask for a number: one line per person and day, one column per number. */
  static async figures(user: AuthUser, filters: { from: string; to: string; locationId?: number | null; employeeId?: number }) {
    const { from, to } = filters;
    if (from > to) throw ApiError.badRequest('The first day must be before the last day.');
    if (addDays(from, MAX_DAYS) < to) throw ApiError.badRequest('Choose a period of one year or less.');
    if (filters.employeeId) await assertTaskPerson(user, filters.employeeId);
    const access = await taskAccessClause(user);
    const rows = await query<Record<string, unknown>>(
      `SELECT t.id, ${TASK_DAY} AS day, COALESCE(tt.designation_title, 'Other tasks') AS task_set, COALESCE(NULLIF(TRIM(t.metric_label), ''), t.title) AS label, t.metric_unit, t.metric_value, t.status,
              t.submitted_at, t.completed_at, ta.completion_note, ${TASK_PHOTOS} AS photo_ids, e.id AS employee_id, e.full_name, e.photo_url, l.name AS store, COALESCE(tt.task_order, 999) AS task_order, COALESCE(tt.base_template_id, tt.id) AS template
       FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id JOIN employees e ON e.id = ta.employee_id
       LEFT JOIN task_templates tt ON tt.id = t.template_id LEFT JOIN locations l ON l.id = e.location_id
       WHERE t.archived_at IS NULL AND t.status <> 'cancelled' AND (t.requires_metric = 1 OR t.metric_value IS NOT NULL) ${access.clause}
         AND ${TASK_DAY} BETWEEN ? AND ? ${filters.locationId ? 'AND e.location_id = ?' : ''} ${filters.employeeId ? 'AND e.id = ?' : ''}
       ORDER BY day DESC, e.full_name, e.id, t.id LIMIT 40000`,
      [...access.params, from, to, ...(filters.locationId ? [filters.locationId] : []), ...(filters.employeeId ? [filters.employeeId] : [])],
    );
    const sets = new Map<string, { order: Map<string, { unit: string | null; at: number }>; rows: Map<string, FigureRow> }>();
    const people = new Map<number, string>();
    for (const r of rows) {
      const name = String(r.task_set);
      const set = sets.get(name) ?? { order: new Map(), rows: new Map() };
      sets.set(name, set);
      const label = String(r.label);
      const place = Number(r.task_order) * 1e6 + Number(r.template ?? 0);
      const known = set.order.get(label);
      if (!known || place < known.at) set.order.set(label, { unit: r.metric_unit ? String(r.metric_unit) : null, at: place });
      const date = String(r.day).slice(0, 10);
      const employeeId = Number(r.employee_id);
      people.set(employeeId, String(r.full_name));
      const key = `${date}:${employeeId}`;
      const row = set.rows.get(key) ?? { date, employeeId, name: String(r.full_name), photoUrl: r.photo_url ? String(r.photo_url) : null, store: r.store ? String(r.store) : null, cells: {} };
      set.rows.set(key, row);
      const cell: FigureCell = {
        taskId: Number(r.id), value: r.metric_value === null ? null : Number(r.metric_value), status: String(r.status), at: toIso((r.submitted_at ?? r.completed_at) as string | null),
        note: r.completion_note && String(r.completion_note) !== 'Completed' ? String(r.completion_note) : null, photoIds: photoIds(r.photo_ids),
      };
      const other = row.cells[label];
      // The same number asked for twice on a day: the one that was answered counts.
      if (!other || (other.value === null && cell.value !== null)) row.cells[label] = cell;
    }
    const result: FigureSet[] = [...sets].map(([name, set]) => {
      const list = [...set.rows.values()];
      const columns = [...set.order].sort((a, b) => a[1].at - b[1].at).map(([label, c]) => ({ label, unit: c.unit, adds: !/pending|waiting|not collected/i.test(label) }));
      const totals = Object.fromEntries(columns.filter((c) => c.adds).map((c) => [c.label, Math.round(list.reduce((sum, row) => sum + (row.cells[c.label]?.value ?? 0), 0) * 100) / 100]));
      return { name, columns, rows: list, totals };
    }).sort((a, b) => Number(b.name === 'Billing Supervisor') - Number(a.name === 'Billing Supervisor') || Number(a.name === 'Other tasks') - Number(b.name === 'Other tasks') || a.name.localeCompare(b.name));
    return { from, to, sets: result, people: [...people].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  static async figuresExcel(user: AuthUser, filters: Parameters<typeof TaskDayService.figures>[1]) {
    const data = await TaskDayService.figures(user, filters);
    const wb = new ExcelJS.Workbook();
    const used = new Set<string>();
    for (const set of data.sets) {
      let name = set.name.replace(/[\\/?*[\]:']/g, ' ').slice(0, 28).trim() || 'Figures';
      for (let i = 2; used.has(name.toLowerCase()); i += 1) name = `${name.slice(0, 26)} ${i}`;
      used.add(name.toLowerCase());
      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = [
        { header: 'Date', width: 13 }, { header: 'Name', width: 28 }, { header: 'Store', width: 16 },
        ...set.columns.map((c) => ({ header: c.unit && !c.label.toLowerCase().includes(c.unit.toLowerCase()) ? `${c.label} (${c.unit})` : c.label, width: Math.max(14, c.label.length + 6) })), { header: 'Photos', width: 9 }, { header: 'Notes', width: 50 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const row of set.rows) {
        const cells = Object.values(row.cells);
        const line = ws.addRow([
          new Date(`${row.date}T00:00:00Z`), row.name, row.store ?? '', ...set.columns.map((c) => row.cells[c.label]?.value ?? null),
          cells.reduce((n, c) => n + c.photoIds.length, 0), cells.map((c) => c.note).filter(Boolean).join('; '),
        ]);
        line.getCell(1).numFmt = 'dd-mm-yyyy';
      }
      if (set.rows.length > 1) ws.addRow(['Total', '', '', ...set.columns.map((c) => (c.adds ? set.totals[c.label] : null))]).font = { bold: true };
    }
    if (data.sets.length === 0) wb.addWorksheet('Figures').addRow(['Nothing was entered in this period.']);
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `daily-figures-${filters.from}-to-${filters.to}.xlsx` };
  }
}
