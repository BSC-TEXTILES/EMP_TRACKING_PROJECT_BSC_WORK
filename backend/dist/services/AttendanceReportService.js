import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { recordAudit } from '../lib/audit.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { query, queryOne } from '../db/index.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { DepartmentIssueQueryService } from './DepartmentIssueQueryService.js';
import { SupportRequestService } from './SupportRequestService.js';
import { AttendanceRegisterService, statusLabel } from './AttendanceRegisterService.js';
/**
 * Attendance of one day or of the month up to today, grouped by section, floor or department, and
 * the people whose absences somebody should talk about. The numbers come from the register's own
 * calculation, and everybody sees only the people they see in the register.
 */
export const GROUPS = ['section', 'floor', 'department'];
const COLUMNS = [
    { key: 'present', label: 'Present' }, { key: 'half', label: 'Half day' }, { key: 'absent', label: 'Absent' },
    { key: 'leave', label: 'Leave' }, { key: 'off', label: 'Off / holiday' }, { key: 'notMarked', label: 'Not marked' },
];
const none = () => ({ present: 0, half: 0, absent: 0, leave: 0, off: 0, notMarked: 0 });
export const columnOf = (code) => code === 'P' || code === 'HP' || code === 'OD' ? 'present' : code === 'MH' || code === 'AH' ? 'half' : code === 'A' ? 'absent' : code === 'L' ? 'leave' : code === 'WO' || code === 'GH' || code === 'CH' ? 'off' : 'notMarked';
const STATUS = {
    P: ['present'], HP: ['holiday_present'], OD: ['on_duty'], MH: ['half_day', 'morning'], AH: ['half_day', 'afternoon'], A: ['absent'], L: ['on_leave'], WO: ['weekly_off'], GH: ['holiday'], CH: ['holiday'],
};
const shown = (iso) => iso.split('-').reverse().join('-');
const back = (iso, days) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };
const ABSENT_DAYS = 4;
const LONG_DAYS = 7;
const aboutAbsence = (name, code) => `Long absence: ${name} (${code})`.slice(0, 200);
/** The people of a month as this person sees them in the register, with the mark of every day. */
export async function people(user, f, month) {
    const { rows } = await AttendanceRegisterService.monthlyEmployees(user, { ...f, month }, false);
    const computed = new Map((await AttendanceRegisterService.computeMonth(rows.map((r) => ({ id: Number(r.id), location_id: r.location_id, weekly_off_day: r.weekly_off_day, joining_date: r.joining_date })), month, { untilToday: true })).map((c) => [c.employeeId, c]));
    return rows.map((r) => ({
        id: Number(r.id), code: r.employee_code, name: r.full_name, store: r.location_code ?? '', floor: r.floor_name ?? 'No floor', section: r.section_name ?? 'No section',
        department: r.department_name ?? 'No department', designation: r.designation_title ?? '', days: computed.get(Number(r.id)).days, totals: none(),
    }));
}
export class AttendanceReportService {
    static async report(user, f) {
        const now = today();
        const day = f.date ?? null;
        if (day && (!isValidIsoDate(day) || day > now))
            throw ApiError.badRequest('Choose today or a day before.');
        const month = day ? day.slice(0, 7) : f.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(f.month) ? f.month : now.slice(0, 7);
        if (month > now.slice(0, 7))
            throw ApiError.badRequest('Choose this month or a month before.');
        const list = await people(user, { locationId: f.locationId, floorId: f.floorId, sectionId: f.sectionId, departmentId: f.departmentId }, month);
        const until = day ? Number(day.slice(8)) : month === now.slice(0, 7) ? Number(now.slice(8)) : 31;
        const total = none();
        const groups = new Map();
        const stores = new Set(list.map((p) => p.store));
        for (const p of list) {
            for (const [n, cell] of Object.entries(p.days)) {
                if (cell.code === '-' || Number(n) > until || (day && Number(n) !== until))
                    continue;
                p.totals[columnOf(cell.code)] += 1;
            }
            const name = stores.size > 1 ? `${p.store}, ${p[f.groupBy]}` : p[f.groupBy];
            const g = groups.get(name) ?? { name, totals: none(), people: [] };
            groups.set(name, g);
            g.people.push(p);
            for (const { key } of COLUMNS) {
                g.totals[key] += p.totals[key];
                total[key] += p.totals[key];
            }
        }
        return {
            groupBy: f.groupBy, day, month, from: day ?? `${month}-01`, to: day ?? (month === now.slice(0, 7) ? now : `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate())}`),
            total, employees: list.length,
            groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)).map((g) => ({
                name: g.name, totals: g.totals,
                people: g.people.map((p) => {
                    const status = day ? STATUS[p.days[until]?.code ?? ''] : null;
                    return { id: p.id, code: p.code, name: p.name, designation: p.designation, totals: p.totals, status: day ? (status ? statusLabel(status[0], status[1]) : 'Not marked') : null };
                }),
            })),
        };
    }
    static async export(user, f, format, ip) {
        const r = await AttendanceReportService.report(user, f);
        const title = `BSC Textiles, attendance by ${r.groupBy}`;
        const period = r.day ? shown(r.day) : `${shown(r.from)} to ${shown(r.to)}`;
        const filename = `BSC-attendance-${r.groupBy}-${r.day ?? r.month}.${format}`;
        await recordAudit({ actorId: user.id, action: 'attendance.report_exported', entityType: 'attendance', after: { ...f, format, employees: r.employees }, ip });
        const heads = ['No.', 'Emp ID', 'Name', 'Designation', ...(r.day ? ['Status'] : COLUMNS.map((c) => c.label))];
        const cells = (p, i) => [String(i + 1), p.code, p.name, p.designation, ...(r.day ? [p.status ?? ''] : COLUMNS.map((c) => String(p.totals[c.key])))];
        const sum = (t) => COLUMNS.map((c) => `${c.label} ${t[c.key]}`).join(', ');
        if (format === 'xlsx') {
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet('Attendance');
            ws.addRow([title]).font = { bold: true, size: 13 };
            ws.addRow([`${period}. ${r.employees} employees. ${sum(r.total)}`]);
            for (const g of r.groups) {
                ws.addRow([]);
                ws.addRow([`${g.name}: ${g.people.length} employees`]).font = { bold: true };
                const head = ws.addRow(heads);
                head.font = { bold: true };
                head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
                g.people.forEach((p, i) => { ws.addRow(r.day ? cells(p, i) : [i + 1, p.code, p.name, p.designation, ...COLUMNS.map((c) => p.totals[c.key])]); });
                if (!r.day)
                    ws.addRow(['', '', 'Total', '', ...COLUMNS.map((c) => g.totals[c.key])]).font = { bold: true };
            }
            [6, 15, 30, 26, 13, 10, 10, 10, 14, 12].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
            return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
        }
        const doc = new PDFDocument({ size: 'A4', margin: 32, bufferPages: true });
        const chunks = [];
        doc.on('data', (c) => chunks.push(c));
        const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
        const left = 32;
        const width = doc.page.width - 64;
        const widths = r.day ? [28, 80, 170, 143, 110] : [26, 72, 128, 92, 36, 30, 36, 30, 32, 49];
        const small = r.day ? heads : ['No.', 'Emp ID', 'Name', 'Designation', 'Present', 'Half', 'Absent', 'Leave', 'Off', 'Unmarked'];
        const bottom = doc.page.height - 44;
        let y = left;
        const line = (values, bold = false) => {
            let x = left;
            doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor('#111827');
            values.forEach((v, i) => { doc.text(v, x + 2, y, { width: widths[i] - 4, height: 10, ellipsis: true, lineBreak: false, align: i > 3 && !r.day ? 'right' : 'left' }); x += widths[i]; });
            y += 14;
        };
        const header = () => { doc.rect(left, y - 3, width, 14).fill('#e5efe9'); line(small, true); };
        doc.font('Helvetica-Bold').fontSize(14).fillColor('#103d2d').text(title, left, y);
        y += 20;
        doc.font('Helvetica').fontSize(9).fillColor('#374151').text(`${period}. ${r.employees} employees. ${sum(r.total)}.`, left, y, { width });
        y = doc.y + 10;
        for (const g of r.groups) {
            // A heading never stands alone at the foot of a page.
            if (y > bottom - 60) {
                doc.addPage();
                y = left;
            }
            doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#103d2d').text(`${g.name} (${g.people.length})`, left, y, { width, height: 13, ellipsis: true, lineBreak: false });
            y += 14;
            doc.font('Helvetica').fontSize(8).fillColor('#374151').text(sum(g.totals), left, y, { width, lineBreak: false });
            y += 15;
            header();
            g.people.forEach((p, i) => {
                if (y > bottom) {
                    doc.addPage();
                    y = left;
                    header();
                }
                line(cells(p, i));
            });
            y += 10;
        }
        if (r.groups.length === 0)
            doc.font('Helvetica').fontSize(10).text('No employees in this selection.', left, y);
        const pages = doc.bufferedPageRange();
        for (let i = 0; i < pages.count; i += 1) {
            doc.switchToPage(i);
            doc.page.margins.bottom = 0;
            doc.font('Helvetica').fontSize(7.5).fillColor('#6b7280').text(`Page ${i + 1} of ${pages.count}. Made on ${shown(today())} by ${user.fullName}.`, left, doc.page.height - 26, { width, align: 'center', lineBreak: false });
        }
        doc.end();
        return { buffer: await done, filename, contentType: 'application/pdf' };
    }
    /** "Did they leave, or is there a reason?" A head asks HR; HR and managers ask the head of that person. */
    static async askAbout(user, employeeId, note, ip) {
        const person = (await AttendanceReportService.alerts(user)).long.find((p) => p.id === employeeId);
        if (!person)
            throw ApiError.notFound('This person is not absent for a week, or is not in your team.');
        if (person.asked)
            throw ApiError.conflict('Somebody already asked about this person. The answer is still open.');
        const subject = aboutAbsence(person.name, person.code);
        const text = `${person.name} (${person.code}) is absent for ${person.days} days, since ${shown(person.since)}. Did they leave the company, or is there a reason?${note ? `\n${note}` : ''}`;
        const e = await queryOne('SELECT location_id, department_id, section_id FROM employees WHERE id = ?', [employeeId]);
        if (user.headView) {
            const unit = await queryOne(`SELECT id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 AND location_id = ? AND ((scope_type = 'department' AND department_id = ?) OR (scope_type = 'section' AND section_id = ?)) LIMIT 1`, [user.id, e.location_id, e.department_id, e.section_id]);
            await SupportRequestService.create(user, { kind: 'hr', unitId: unit ? Number(unit.id) : null, subject, details: text }, ip);
            return { sentTo: 'HR' };
        }
        await DepartmentIssueQueryService.createQuery(user, { locationId: Number(e.location_id), departmentId: e.department_id ? Number(e.department_id) : null, targetRole: 'department_head', subject, question: text }, ip);
        return { sentTo: 'the department head' };
    }
    /** The names that appear by themselves when a head or a manager opens the first page. */
    static async alerts(user) {
        const now = today();
        const month = now.slice(0, 7);
        const before = back(`${month}-01`, 1).slice(0, 7);
        const [current, last] = [await people(user, {}, month), new Map((await people(user, {}, before)).map((p) => [p.id, p]))];
        const card = (p) => ({ id: p.id, code: p.code, name: p.name, place: p.section !== 'No section' ? p.section : p.department, store: p.store });
        const cellOn = (p, date) => (date.startsWith(month) ? p.days[Number(date.slice(8))] : last.get(p.id)?.days[Number(date.slice(8))]);
        const often = [];
        const away = [];
        const long = [];
        const weekend = [];
        // Saturday and Sunday of this week.
        const weekday = new Date(`${now}T00:00:00Z`).getUTCDay();
        const saturday = back(now, weekday === 0 ? 1 : weekday - 6);
        const weekendDays = [saturday, back(saturday, -1)];
        for (const p of current) {
            if (p.id === user.id)
                continue;
            const absent = Object.entries(p.days).filter(([n, c]) => c.code === 'A' && Number(n) <= Number(now.slice(8))).length;
            if (absent > ABSENT_DAYS)
                often.push({ ...card(p), days: absent });
            // Back from today: days off and days nobody marked are passed over, a worked day ends it.
            let count = 0;
            let since = '';
            let onlyAbsent = true;
            let kind = null;
            let empty = 0;
            let latest = '';
            for (let i = 0; i < 59 && empty < 4; i += 1) {
                const date = back(now, i);
                const cell = cellOn(p, date);
                if (!cell || cell.code === '-')
                    break;
                if (cell.code === '') {
                    empty += 1;
                    continue;
                }
                if (cell.code === 'WO' || cell.code === 'GH' || cell.code === 'CH')
                    continue;
                if (cell.code !== 'A' && cell.code !== 'L')
                    break;
                empty = 0;
                kind ??= cell.code === 'A' ? 'absent' : 'leave';
                latest ||= date;
                if (cell.code === 'L')
                    onlyAbsent = false;
                count += 1;
                since = date;
            }
            // Still away as far as anybody marked; in the morning today is often not marked yet.
            if (kind && count > 1)
                away.push({ ...card(p), days: count, since, kind });
            if (kind && onlyAbsent) {
                const span = Math.round((Date.parse(latest === now ? now : latest) - Date.parse(since)) / 86_400_000) + 1;
                if (span >= LONG_DAYS)
                    long.push({ ...card(p), days: span, since });
            }
            // Only what somebody entered: Sunday is the usual weekly off of everybody nobody set.
            const dates = weekendDays.flatMap((date) => {
                const c = date.startsWith(month) || date < now ? cellOn(p, date) : undefined;
                const what = c?.code === 'WO' && !c.auto ? 'off' : c?.code === 'A' ? 'absent' : c?.code === 'L' ? 'leave' : null;
                return what ? [{ date, what }] : [];
            });
            if (dates.length > 0)
                weekend.push({ ...card(p), dates });
        }
        const subjects = long.map((p) => aboutAbsence(p.name, p.code));
        const asked = new Set(subjects.length === 0 ? [] : (await query(`SELECT subject FROM support_requests WHERE status IN ('open','in_progress') AND subject IN (?)
       UNION SELECT subject FROM department_queries WHERE status = 'open' AND subject IN (?)`, [subjects, subjects])).map((r) => r.subject));
        const most = (list) => list.sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
        return { date: now, weekend: weekendDays, moreThan: ABSENT_DAYS, often: most(often), away: most(away), long: most(long).map((p) => ({ ...p, asked: asked.has(aboutAbsence(p.name, p.code)) })), weekendOff: weekend.sort((a, b) => a.name.localeCompare(b.name)) };
    }
}
//# sourceMappingURL=AttendanceReportService.js.map