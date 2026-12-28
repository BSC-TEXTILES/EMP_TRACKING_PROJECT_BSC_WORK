import { execute, query, queryOne } from '../db/index.js';
import { BILLER_ROLE } from '../lib/billing.js';
import { parseUtc, today } from '../lib/dates.js';
import { decidesNoLeave } from '../lib/headAccess.js';
import { storeManagerIds } from '../lib/scope.js';
import { NotificationService } from './NotificationService.js';

/**
 * What nobody has to remember any more:
 * in the evening every head hears what is still open in their department, a while later the
 * store's managers hear which departments did not finish, and a request that waited a day
 * without an answer goes to the next role.
 */

interface HeadUnit { headId: number; locationId: number; storeName: string; name: string; headName: string; departmentId: number | null; sectionId: number | null }
interface Open { notMarked: number; notChecked: number; report: boolean }

const AWAY = new Set(['absent', 'on_leave', 'leave', 'weekly_off', 'holiday']);
const HOUR = 3_600_000;
const STEP_HOURS = 24;
/** Older requests stay on the Approvals page; nobody is called about them again. */
const MAX_AGE_DAYS = 30;

const ids = (rows: { id: number }[]) => rows.map((r) => Number(r.id));
const superAdminIds = async () => ids(await query<{ id: number }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active'"));

/** Who chose Kannada, so that the messages written here reach them in their language. */
async function readsKannada(employeeIds: number[]): Promise<Set<number>> {
  if (employeeIds.length === 0) return new Set();
  const rows = await query<{ employee_id: number; preferences: unknown }>('SELECT employee_id, preferences FROM employee_preferences WHERE employee_id IN (?)', [employeeIds]);
  return new Set(rows.filter((r) => {
    try { return (typeof r.preferences === 'string' ? JSON.parse(r.preferences) : r.preferences as { language?: string } | null)?.language === 'kn'; } catch { return false; }
  }).map((r) => Number(r.employee_id)));
}

/** A job that runs twice must not ring twice. */
async function notifyOnce(input: Parameters<typeof NotificationService.notify>[0] & { dedupeKey: string }): Promise<boolean> {
  if (input.employeeIds.length === 0 || await queryOne('SELECT id FROM notifications WHERE dedupe_key = ?', [input.dedupeKey])) return false;
  await NotificationService.notify(input);
  return true;
}

export class FollowUpService {
  /** Every section and department with a head, and what is still open there. Nothing is open where nobody works that day. */
  static async openWork(date: string): Promise<(HeadUnit & Open)[]> {
    const units = await query<Record<string, unknown>>(
      `SELECT sa.employee_id, h.full_name, sa.location_id, l.name AS store, sa.scope_type, sa.department_id, sa.section_id, COALESCE(s.name, d.name) AS name
       FROM supervisor_assignments sa JOIN employees h ON h.id = sa.employee_id AND h.status = 'active' JOIN locations l ON l.id = sa.location_id
       LEFT JOIN mall_sections s ON s.id = sa.section_id LEFT JOIN departments d ON d.id = sa.department_id
       WHERE sa.is_active = 1 AND sa.scope_type IN ('department','section')`);
    if (units.length === 0) return [];
    const people = await query<{ id: number; location_id: number; department_id: number | null; section_id: number | null; weekly_off_day: number | null; status: string | null; checked: number; holiday: number }>(
      `SELECT e.id, e.location_id, e.department_id, e.section_id, e.weekly_off_day, a.status,
              EXISTS(SELECT 1 FROM employee_grooming_checklists g WHERE g.employee_id = e.id AND g.work_date = ?) AS checked,
              EXISTS(SELECT 1 FROM holidays h WHERE h.holiday_date = ? AND (h.location_id IS NULL OR h.location_id = e.location_id)) AS holiday
       FROM employees e LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE e.status = 'active' AND (e.joining_date IS NULL OR e.joining_date <= ?) AND e.location_id IN (?)`,
      [date, date, date, date, [...new Set(units.map((u) => Number(u.location_id)))]]);
    const reports = await query<{ department_id: number; section_id: number | null; supervisor_id: number }>(
      "SELECT department_id, section_id, supervisor_id FROM department_eod_reports WHERE business_date = ? AND status NOT IN ('draft','revision_requested')", [date]);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();

    return units.map((u) => {
      const unit: HeadUnit = {
        headId: Number(u.employee_id), headName: String(u.full_name), locationId: Number(u.location_id), storeName: String(u.store), name: String(u.name ?? ''),
        departmentId: u.department_id ? Number(u.department_id) : null, sectionId: u.scope_type === 'section' && u.section_id ? Number(u.section_id) : null,
      };
      const team = people.filter((p) => Number(p.location_id) === unit.locationId
        && (unit.sectionId ? Number(p.section_id) === unit.sectionId : Number(p.department_id) === unit.departmentId));
      const atWork = team.filter((p) => p.status && !AWAY.has(p.status));
      const notMarked = team.filter((p) => !p.status && !p.holiday && Number(p.weekly_off_day ?? 0) !== weekday).length;
      const reported = reports.some((r) => Number(r.supervisor_id) === unit.headId
        || (unit.sectionId ? Number(r.section_id) === unit.sectionId : Number(r.department_id) === unit.departmentId && r.section_id === null));
      return { ...unit, notMarked, notChecked: atWork.filter((p) => !p.checked).length, report: atWork.length + notMarked > 0 && !reported };
    }).filter((u) => u.notMarked > 0 || u.notChecked > 0 || u.report);
  }

  /** In the morning every head hears what waits for them today, in one message. Nothing is sent when nothing waits. */
  static async morning(date = today()): Promise<number> {
    const heads = await query<{ id: number; tasks: number; parcels: number; issues: number }>(
      `SELECT h.id,
              (SELECT COUNT(DISTINCT t.id) FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id WHERE ta.employee_id = h.id AND t.archived_at IS NULL
                 AND t.status NOT IN ('completed','verified','approved','pending_approval','cancelled') AND ((t.start_date <= ? AND t.due_date IS NOT NULL) OR (t.start_date = ? AND t.generated_key IS NOT NULL))) AS tasks,
              (SELECT COUNT(DISTINCT p.id) FROM department_stock_transfers p JOIN supervisor_assignments sa ON sa.employee_id = h.id AND sa.is_active = 1 AND sa.location_id = p.to_location_id
                 LEFT JOIN mall_sections s ON s.id = sa.section_id
                 WHERE p.status = 'in_transit' AND h.role <> '${BILLER_ROLE}' AND ((sa.scope_type = 'department' AND sa.department_id = p.to_department_id)
                    OR (sa.scope_type = 'section' AND (p.to_section_id = sa.section_id OR (p.to_section_id IS NULL AND p.to_department_id = s.department_id))))) AS parcels,
              ((SELECT COUNT(*) FROM issues i WHERE i.assigned_to = h.id AND i.status NOT IN ('resolved','closed'))
                + (SELECT COUNT(*) FROM department_queries q WHERE q.assigned_to = h.id AND q.status = 'open')) AS issues
       FROM (SELECT DISTINCT e.id, er.slug AS role FROM supervisor_assignments sa JOIN employees e ON e.id = sa.employee_id AND e.status = 'active' JOIN roles er ON er.id = e.role_id
             WHERE sa.is_active = 1 AND sa.scope_type IN ('department','section')) h`, [date, date]);
    const kannada = await readsKannada(ids(heads));
    let sent = 0;
    for (const h of heads) {
      const kn = kannada.has(Number(h.id));
      const [tasks, parcels, issues] = [Number(h.tasks), Number(h.parcels), Number(h.issues)];
      const parts = kn
        ? [tasks && `${tasks} ಕೆಲಸ`, parcels && `${parcels} ಪಾರ್ಸೆಲ್ ಬರಬೇಕು`, issues && `${issues} ಸಮಸ್ಯೆ ಅಥವಾ ಪ್ರಶ್ನೆಗೆ ಉತ್ತರ`]
        : [tasks && `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`, parcels && `${parcels} parcel ${parcels === 1 ? 'delivery' : 'deliveries'} on the way`, issues && `${issues} ${issues === 1 ? 'issue or question' : 'issues or questions'} to answer`];
      if (!parts.some(Boolean)) continue;
      if (await notifyOnce({
        employeeIds: [Number(h.id)], type: 'reminder', priority: 'normal', link: '/my-section', dedupeKey: `morning:${date}:${h.id}`,
        title: kn ? 'ಇಂದಿನ ಕೆಲಸ' : 'Your work today', body: `${parts.filter(Boolean).join(', ')}.`,
      })) sent += 1;
    }
    return sent;
  }

  /** One message per head, also when they look after several departments. */
  static async remindHeads(date = today()): Promise<number> {
    const byHead = new Map<number, Open>();
    for (const u of await FollowUpService.openWork(date)) {
      const open = byHead.get(u.headId) ?? { notMarked: 0, notChecked: 0, report: false };
      byHead.set(u.headId, { notMarked: open.notMarked + u.notMarked, notChecked: open.notChecked + u.notChecked, report: open.report || u.report });
    }
    const kannada = await readsKannada([...byHead.keys()]);
    let sent = 0;
    for (const [headId, open] of byHead) {
      const kn = kannada.has(headId);
      const parts = kn
        ? [open.notMarked && `${open.notMarked} ಜನರ ಹಾಜರಾತಿ`, open.notChecked && `${open.notChecked} ಜನರ ಅಚ್ಚುಕಟ್ಟು ಪರಿಶೀಲನೆ`, open.report && 'ದಿನದ ಕೊನೆಯ ವರದಿ']
        : [open.notMarked && `attendance of ${open.notMarked} ${open.notMarked === 1 ? 'person' : 'people'}`, open.notChecked && `grooming of ${open.notChecked} ${open.notChecked === 1 ? 'person' : 'people'}`, open.report && 'the end-of-day report'];
      if (await notifyOnce({
        employeeIds: [headId], type: 'reminder', priority: 'high', link: '/my-section', dedupeKey: `evening:${date}:${headId}`,
        title: kn ? 'ಮನೆಗೆ ಹೋಗುವ ಮೊದಲು' : 'Before you go home',
        body: kn ? `ಇನ್ನೂ ಬಾಕಿ: ${parts.filter(Boolean).join(', ')}.` : `Still to do: ${parts.filter(Boolean).join(', ')}.`,
      })) sent += 1;
    }
    return sent;
  }

  /** The managers of a store hear which departments are still not finished; the Super Admin where a store has no manager. */
  static async tellManagers(date = today()): Promise<number> {
    const stores = new Map<number, (HeadUnit & Open)[]>();
    for (const u of await FollowUpService.openWork(date)) stores.set(u.locationId, [...(stores.get(u.locationId) ?? []), u]);
    let sent = 0;
    for (const [locationId, units] of stores) {
      const managers = await storeManagerIds(locationId);
      const line = (u: HeadUnit & Open) => `${u.name} (${u.headName}): ${[u.notMarked && 'attendance', u.notChecked && 'grooming', u.report && 'report'].filter(Boolean).join(', ')}`;
      const shown = units.slice(0, 5).map(line).join('. ');
      if (await notifyOnce({
        employeeIds: managers.length ? managers : await superAdminIds(), type: 'reminder', priority: 'high', link: '/', dedupeKey: `evening-store:${date}:${locationId}`,
        title: `${units[0].storeName}: ${units.length} ${units.length === 1 ? 'department is' : 'departments are'} not finished today`,
        body: `${shown}${units.length > 5 ? `, and ${units.length - 5} more` : ''}.`,
      })) sent += 1;
    }
    return sent;
  }

  /** Moves every request that waited a day since it was made, or since the last step, one role up. */
  static async escalate(now = new Date()): Promise<number> {
    const open = await query<{ kind: string; id: number; since: string; holder: number | null; location_id: number | null; employee_id: number; full_name: string; what: string; steps: number; last_step: string | null }>(
      `SELECT q.*, e.full_name, (SELECT COUNT(*) FROM request_escalations x WHERE x.kind = q.kind AND x.request_id = q.id) AS steps,
              (SELECT MAX(x.created_at) FROM request_escalations x WHERE x.kind = q.kind AND x.request_id = q.id) AS last_step
       FROM (
         SELECT 'leave_manager' AS kind, id, created_at AS since, manager_id AS holder, request_location_id AS location_id, employee_id, 'Leave' AS what
           FROM leave_requests WHERE manager_status = 'pending' AND status NOT IN ('approved','rejected','cancelled')
         UNION ALL SELECT 'leave_hr', id, created_at, hr_approver_id, request_location_id, employee_id, 'Leave'
           FROM leave_requests WHERE hr_status = 'pending' AND status NOT IN ('approved','rejected','cancelled')
         UNION ALL SELECT 'shift', id, created_at, NULL, location_id, employee_id, 'Shift change' FROM shift_change_requests WHERE status = 'pending'
         UNION ALL SELECT 'employee', id, created_at, NULL, location_id, employee_id, IF(kind = 'resign', 'Resignation', 'Employee request') FROM employee_requests WHERE status = 'pending'
         UNION ALL SELECT 'correction', id, created_at, NULL, NULL, employee_id, 'Attendance correction' FROM attendance_corrections WHERE status = 'pending'
       ) q JOIN employees e ON e.id = q.employee_id AND e.status = 'active'
       WHERE q.since > DATE_SUB(?, INTERVAL ${MAX_AGE_DAYS} DAY)`,
      [now.toISOString().slice(0, 19).replace('T', ' ')]);
    const due = open.filter((r) => now.getTime() - parseUtc(r.last_step ?? r.since)!.getTime() >= STEP_HOURS * HOUR);
    if (due.length === 0) return 0;

    const people = new Map((await query<{ id: number; manager_id: number | null; location_id: number | null; status: string; role: string; role_name: string }>(
      'SELECT e.id, e.manager_id, e.location_id, e.status, r.slug AS role, r.name AS role_name FROM employees e JOIN roles r ON r.id = e.role_id')).map((p) => [Number(p.id), p]));
    const admins = await superAdminIds();
    const managersOf = new Map<number, number[]>();
    const messages = new Map<number, string[]>();
    let moved = 0;
    for (const r of due) {
      const rungs: number[][] = [];
      if (r.kind === 'leave_manager') {
        // Up the reporting line from the person who should have answered.
        const seen = new Set<number>();
        for (let id = r.holder ? Number(r.holder) : null; id && !seen.has(id);) {
          seen.add(id);
          const next: number | null = people.get(id)?.manager_id ? Number(people.get(id)!.manager_id) : null;
          if (next && people.get(next)?.status === 'active' && people.get(next)?.role !== 'super_admin' && !decidesNoLeave(people.get(next)!.role)) rungs.push([next]);
          id = next;
        }
      } else if (r.kind !== 'leave_hr') {
        const store = Number(r.location_id ?? people.get(Number(r.employee_id))?.location_id ?? 0);
        if (store && !managersOf.has(store)) managersOf.set(store, (await storeManagerIds(store)).filter((id) => people.get(id)?.role === 'store_manager'));
        rungs.push(managersOf.get(store) ?? []);
      }
      rungs.push(admins);
      const ladder = rungs.map((rung) => rung.filter((id) => id !== Number(r.employee_id) && id !== Number(r.holder))).filter((rung) => rung.length > 0);
      const to = ladder[Number(r.steps)];
      if (!to) continue;
      const taken = await execute('INSERT IGNORE INTO request_escalations (kind, request_id, step, sent_to, created_at) VALUES (?, ?, ?, ?, ?)',
        [r.kind, r.id, Number(r.steps) + 1, people.get(to[0])?.role_name ?? '', now.toISOString().slice(0, 23).replace('T', ' ')]);
      if (taken.affectedRows === 0) continue;
      moved += 1;
      const days = Math.floor((now.getTime() - parseUtc(r.since)!.getTime()) / (24 * HOUR));
      const line = `${r.what} of ${r.full_name}, ${days} ${days === 1 ? 'day' : 'days'}`;
      for (const id of to) messages.set(id, [...(messages.get(id) ?? []).filter((m) => m !== line), line]);
    }
    for (const [id, lines] of messages) {
      await NotificationService.notify({
        employeeIds: [id], type: 'approval', priority: 'high', link: '/approvals',
        title: lines.length === 1 ? 'A request waits for you: nobody answered it' : `${lines.length} requests wait for you: nobody answered them`,
        body: `${lines.slice(0, 5).join('. ')}${lines.length > 5 ? `, and ${lines.length - 5} more` : ''}.`,
      });
    }
    return moved;
  }
}
