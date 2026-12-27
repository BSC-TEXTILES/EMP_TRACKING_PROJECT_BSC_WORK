import PDFDocument from 'pdfkit';
import { query, queryOne } from '../db/index.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertLocationAccess, assertReportAccess, rawAllowedLocationIds, reportScope } from '../lib/scope.js';
import { DepartmentEodService, tasksOfDayParams, tasksOfDaySql } from './DepartmentEodService.js';
/** Managers and everyone who reviews reports. */
export function canSeeConsolidated(user) {
    const perms = user.permissions ?? [];
    return (user.roleSlug === 'super_admin' ||
        perms.includes('*') ||
        perms.includes('admin.dashboard') ||
        perms.includes('reports.review') ||
        ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager', 'company_owner', 'executive', 'location_manager'].includes(user.roleSlug) ||
        (user.roleLevel ?? 0) >= 45);
}
function assertConsolidatedAccess(user) {
    if (canSeeConsolidated(user))
        return;
    throw ApiError.forbidden('You do not have permission to access the Consolidated Store EOD Dashboard.');
}
const noAttendance = () => ({ totalStaff: 0, present: 0, half: 0, absent: 0, leave: 0, off: 0, notMarked: 0 });
const MARKS = { absent: 'absent', half_day: 'half', leave: 'leave', on_leave: 'leave', weekly_off: 'off', holiday: 'off' };
const markOf = (status) => (status ? MARKS[status] ?? 'present' : 'notMarked');
const AWAY = [['absent', 'Absent'], ['leave', 'Leave'], ['half', 'Half day'], ['off', 'Weekly off or holiday']];
export class ConsolidatedEodService {
    static async getDashboard(user, filters = {}) {
        assertConsolidatedAccess(user);
        const businessDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const [rawLocs, activeLocs, struct] = await Promise.all([
            rawAllowedLocationIds(user),
            allowedLocationIds(user),
            reportScope(user),
        ]);
        const effectiveLocs = filters.locationId ? [filters.locationId] : activeLocs;
        const locFilter = effectiveLocs === null
            ? '1 = 1'
            : effectiveLocs.length > 0
                ? `l.id IN (${effectiveLocs.map(() => '?').join(',')})`
                : '1 = 0';
        const locParams = effectiveLocs ?? [];
        // Authorized stores for dropdown & comparison
        const rawLocFilter = rawLocs === null
            ? 'l.is_active = 1'
            : rawLocs.length > 0
                ? `l.is_active = 1 AND l.id IN (${rawLocs.map(() => '?').join(',')})`
                : '1 = 0';
        const authorizedLocations = await query(`SELECT l.id, l.name, l.code FROM locations l WHERE ${rawLocFilter} ORDER BY l.name ASC`, rawLocs ?? []);
        // Departments in scope
        const deptClauses = ['d.is_active = 1', 'd.location_id IS NOT NULL'];
        const deptParams = [];
        if (effectiveLocs !== null) {
            if (effectiveLocs.length === 0)
                deptClauses.push('1 = 0');
            else {
                deptClauses.push(`d.location_id IN (${effectiveLocs.map(() => '?').join(',')})`);
                deptParams.push(...effectiveLocs);
            }
        }
        if (struct.floorIds) {
            deptClauses.push(`(d.floor_id IS NULL OR d.floor_id IN (${struct.floorIds.map(() => '?').join(',')}))`);
            deptParams.push(...struct.floorIds);
        }
        if (struct.departmentIds) {
            deptClauses.push(`d.id IN (${struct.departmentIds.map(() => '?').join(',')})`);
            deptParams.push(...struct.departmentIds);
        }
        const deptRows = await query(`SELECT d.id, d.name, d.location_id, l.name AS location_name, l.code AS location_code
       FROM departments d
       JOIN locations l ON l.id = d.location_id
       WHERE ${deptClauses.join(' AND ')}
       ORDER BY l.name ASC, d.name ASC`, deptParams);
        const secCountRow = await queryOne(`SELECT COUNT(*) AS cnt FROM mall_sections s
       LEFT JOIN mall_floors f ON f.id = s.floor_id
       JOIN locations l ON l.id = COALESCE(s.location_id, f.location_id)
       WHERE s.is_active = 1 AND ${locFilter}`, locParams);
        // Everybody of these stores with what was marked that day, so the report can name people and not only count them.
        const staffRows = await query(`SELECT e.id, e.employee_code, e.full_name, e.location_id, l.name AS location_name, l.code AS location_code, e.department_id, d.name AS department_name,
              dg.title AS designation, a.status, EXISTS(SELECT 1 FROM employee_grooming_checklists g WHERE g.employee_id = e.id AND g.work_date = ?) AS checked
       FROM employees e
       JOIN locations l ON l.id = e.location_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE e.status = 'active' AND ${locFilter}
       ORDER BY e.full_name`, [businessDate, businessDate, ...locParams]);
        const listedDepts = new Map(deptRows.map((d) => [Number(d.id), Number(d.location_id)]));
        const wholeStore = !struct.floorIds && !struct.departmentIds && !struct.sectionIds;
        const teams = new Map();
        const others = new Map();
        for (const r of staffRows) {
            const inDept = r.department_id !== null && listedDepts.get(Number(r.department_id)) === Number(r.location_id);
            // People without a department of their store still belong in the store's numbers.
            if (!inDept && !wholeStore)
                continue;
            const departmentName = r.department_name ? String(r.department_name) : 'No department';
            const key = inDept ? `d${Number(r.department_id)}` : `o${Number(r.location_id)}:${departmentName}`;
            if (!inDept)
                others.set(key, { locationId: Number(r.location_id), locationName: String(r.location_name), locationCode: String(r.location_code), departmentName });
            const team = teams.get(key) ?? { ...noAttendance(), groomingChecked: 0, people: [] };
            teams.set(key, team);
            const mark = markOf(r.status ? String(r.status) : null);
            team[mark] += 1;
            team.totalStaff += 1;
            team.groomingChecked += Number(r.checked);
            team.people.push({ id: Number(r.id), code: String(r.employee_code), name: String(r.full_name), designation: r.designation ? String(r.designation) : null, mark });
        }
        // Stock grouped by department
        const stockRows = await query(`SELECT s.department_id,
              COUNT(*) AS row_count,
              SUM(s.inward_qty) AS inward,
              SUM(s.cartons_received) AS cartons_received,
              SUM(s.cartons_opened) AS cartons_opened,
              SUM(s.outward_qty) AS outward,
              SUM(s.damaged_qty) AS damaged
       FROM department_stock_daily s
       JOIN locations l ON l.id = s.location_id
       WHERE s.stock_date = ? AND ${locFilter}
       GROUP BY s.department_id`, [businessDate, ...locParams]);
        const stockByDept = new Map(stockRows.map((r) => [Number(r.department_id), r]));
        // SOP grouped by department
        const sopRows = await query(`SELECT s.department_id,
              COUNT(*) AS total,
              SUM(CASE WHEN s.status = 'completed' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN s.status = 'not_applicable' THEN 1 ELSE 0 END) AS na_cnt
       FROM role_sop_submissions s
       JOIN locations l ON l.id = s.location_id
       WHERE s.sop_date = ? AND s.department_id IS NOT NULL AND ${locFilter}
       GROUP BY s.department_id`, [businessDate, ...locParams]);
        const sopByDept = new Map(sopRows.map((r) => [Number(r.department_id), r]));
        // Tasks grouped by department
        const taskRows = await query(`SELECT t.department_id,
              COUNT(*) AS total,
              SUM(CASE WHEN t.status IN ('assigned','accepted','acknowledged','in_progress','on_hold','pending','pending_approval') THEN 1 ELSE 0 END) AS pending_cnt,
              SUM(CASE WHEN t.status = 'overdue' OR (t.status NOT IN ('completed','cancelled') AND t.due_date < ?) THEN 1 ELSE 0 END) AS overdue_cnt
       FROM tasks t
       JOIN locations l ON l.id = t.location_id
       WHERE ${tasksOfDaySql('t.')} AND ${locFilter}
       GROUP BY t.department_id`, [businessDate, ...tasksOfDayParams(businessDate), ...locParams]);
        const taskByDept = new Map(taskRows.map((r) => [Number(r.department_id ?? 0), r]));
        // Issues grouped by department
        const issueRows = await query(`SELECT i.department_id,
              SUM(CASE WHEN i.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS open_cnt,
              SUM(CASE WHEN i.priority = 'critical' AND i.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS critical_cnt
       FROM issues i
       JOIN locations l ON l.id = i.location_id
       WHERE ${locFilter}
       GROUP BY i.department_id`, locParams);
        const issueByDept = new Map(issueRows.map((r) => [Number(r.department_id ?? 0), r]));
        // Unresolved Queries grouped by department
        const qryRows = await query(`SELECT q.department_id, COUNT(*) AS pending_cnt
       FROM department_queries q
       JOIN locations l ON l.id = q.location_id
       WHERE q.status <> 'closed' AND ${locFilter}
       GROUP BY q.department_id`, locParams);
        const qryByDept = new Map(qryRows.map((r) => [Number(r.department_id ?? 0), Number(r.pending_cnt ?? 0)]));
        // Submitted/Draft EOD reports
        const eodRows = await query(`SELECT e.id, e.eod_no, e.department_id, e.status, e.submitted_at, e.supervisor_remarks, sup.full_name AS supervisor_name, sec.name AS section_name
       FROM department_eod_reports e
       LEFT JOIN mall_sections sec ON sec.id = e.section_id
       JOIN locations l ON l.id = e.location_id
       JOIN employees sup ON sup.id = e.supervisor_id
       WHERE e.business_date = ? AND ${locFilter}
       ORDER BY e.section_id IS NOT NULL, e.updated_at DESC`, [businessDate, ...locParams]);
        // The report of the whole department comes first; its sections may have sent their own.
        const eodByDept = new Map();
        for (const r of eodRows)
            eodByDept.set(Number(r.department_id), [...(eodByDept.get(Number(r.department_id)) ?? []), r]);
        const storeSummary = {
            totalDepartments: deptRows.length,
            totalSections: Number(secCountRow?.cnt ?? 0),
            totalAssignedEmployees: 0,
            totalPresent: 0,
            totalHalf: 0,
            totalAbsent: 0,
            totalLeave: 0,
            totalOff: 0,
            totalNotMarked: 0,
            groomingChecked: 0,
            totalStockInward: 0,
            totalCartonsReceived: 0,
            totalCartonsOpened: 0,
            totalOutwardStock: 0,
            totalDamagedStock: 0,
            averageSopCompletion: 0,
            totalTasks: 0,
            pendingTasks: 0,
            overdueTasks: 0,
            totalOpenIssues: 0,
            totalUnresolvedQueries: 0,
        };
        let sopPctSum = 0;
        let sopDeptCount = 0;
        const departments = deptRows.map((d) => {
            const deptId = Number(d.id);
            const { people, totalStaff, present, half, absent, leave, off, notMarked, groomingChecked } = teams.get(`d${deptId}`) ?? { ...noAttendance(), groomingChecked: 0, people: [] };
            const stk = stockByDept.get(deptId);
            const sop = sopByDept.get(deptId);
            const tsk = taskByDept.get(deptId);
            const iss = issueByDept.get(deptId);
            const reports = eodByDept.get(deptId) ?? [];
            const eod = reports[0];
            const hasStockEntry = Number(stk?.row_count ?? 0) > 0;
            const inward = Number(stk?.inward ?? 0);
            const cartonsReceived = Number(stk?.cartons_received ?? 0);
            const cartonsOpened = Number(stk?.cartons_opened ?? 0);
            const outward = Number(stk?.outward ?? 0);
            const damaged = Number(stk?.damaged ?? 0);
            const sopTotal = Number(sop?.total ?? 0);
            const sopCompleted = Number(sop?.completed ?? 0);
            const sopNa = Number(sop?.na_cnt ?? 0);
            const sopApp = sopTotal - sopNa;
            const sopPercent = sopApp > 0 ? Math.round((sopCompleted / sopApp) * 1000) / 10 : sopTotal > 0 ? 100 : 0;
            const tasksTotal = Number(tsk?.total ?? 0);
            const tasksPending = Number(tsk?.pending_cnt ?? 0);
            const tasksOverdue = Number(tsk?.overdue_cnt ?? 0);
            const openIssues = Number(iss?.open_cnt ?? 0);
            const criticalIssues = Number(iss?.critical_cnt ?? 0);
            const pendingQueries = qryByDept.get(deptId) ?? 0;
            storeSummary.totalStockInward += inward;
            storeSummary.totalCartonsReceived += cartonsReceived;
            storeSummary.totalCartonsOpened += cartonsOpened;
            storeSummary.totalOutwardStock += outward;
            storeSummary.totalDamagedStock += damaged;
            storeSummary.totalTasks += tasksTotal;
            storeSummary.pendingTasks += tasksPending;
            storeSummary.overdueTasks += tasksOverdue;
            storeSummary.totalOpenIssues += openIssues;
            storeSummary.totalUnresolvedQueries += pendingQueries;
            if (sopTotal > 0) {
                sopPctSum += sopPercent;
                sopDeptCount++;
            }
            return {
                departmentId: deptId,
                departmentName: String(d.name),
                locationId: Number(d.location_id),
                locationName: String(d.location_name),
                locationCode: String(d.location_code),
                totalStaff,
                present,
                half,
                absent,
                leave,
                off,
                notMarked,
                groomingChecked,
                people,
                hasStockEntry,
                inward,
                cartonsReceived,
                cartonsOpened,
                outward,
                damaged,
                hasSopSubmissions: sopTotal > 0,
                sopPercent,
                tasksTotal,
                tasksPending,
                tasksOverdue,
                openIssues,
                criticalIssues,
                pendingQueries,
                reports: reports.map((r) => ({
                    id: Number(r.id), no: String(r.eod_no), status: String(r.status), section: r.section_name ? String(r.section_name) : null,
                    by: String(r.supervisor_name), remarks: r.supervisor_remarks ? String(r.supervisor_remarks) : null,
                })),
                eodId: eod ? Number(eod.id) : null,
                eodNo: eod ? String(eod.eod_no) : null,
                eodStatus: eod ? String(eod.status) : 'not_submitted',
                supervisorName: eod ? String(eod.supervisor_name) : null,
                submittedAt: eod?.submitted_at ? String(eod.submitted_at) : null,
            };
        });
        const otherStaff = [...others].map(([key, place]) => ({ ...place, ...teams.get(key) })).sort((a, b) => a.locationName.localeCompare(b.locationName) || a.departmentName.localeCompare(b.departmentName));
        for (const team of teams.values()) {
            storeSummary.totalAssignedEmployees += team.totalStaff;
            storeSummary.totalPresent += team.present;
            storeSummary.totalHalf += team.half;
            storeSummary.totalAbsent += team.absent;
            storeSummary.totalLeave += team.leave;
            storeSummary.totalOff += team.off;
            storeSummary.totalNotMarked += team.notMarked;
            storeSummary.groomingChecked += team.groomingChecked;
        }
        // Tasks and issues of a whole store belong to no department, but the store still has them.
        if (wholeStore) {
            storeSummary.totalTasks += Number(taskByDept.get(0)?.total ?? 0);
            storeSummary.pendingTasks += Number(taskByDept.get(0)?.pending_cnt ?? 0);
            storeSummary.overdueTasks += Number(taskByDept.get(0)?.overdue_cnt ?? 0);
            storeSummary.totalOpenIssues += Number(issueByDept.get(0)?.open_cnt ?? 0);
        }
        storeSummary.totalUnresolvedQueries += qryByDept.get(0) ?? 0;
        storeSummary.averageSopCompletion = sopDeptCount > 0 ? Math.round((sopPctSum / sopDeptCount) * 10) / 10 : 0;
        const missingReports = {
            notSubmitted: departments.filter((d) => d.eodStatus === 'not_submitted' || d.eodStatus === 'draft'),
            incompleteAttendance: departments.filter((d) => d.totalStaff > 0 && d.notMarked > 0),
            pendingSops: departments.filter((d) => !d.hasSopSubmissions || d.sopPercent < 100),
            missingStock: departments.filter((d) => !d.hasStockEntry),
            criticalIssues: departments.filter((d) => d.criticalIssues > 0),
        };
        const storeComparisonMap = new Map();
        for (const d of departments) {
            const s = storeComparisonMap.get(d.locationId) ?? {
                locationId: d.locationId,
                locationName: d.locationName,
                locationCode: d.locationCode,
                totalDepartments: 0,
                submittedCount: 0,
                totalStaff: 0,
                present: 0,
                inward: 0,
                openIssues: 0,
            };
            s.totalDepartments++;
            if (d.eodStatus !== 'not_submitted' && d.eodStatus !== 'draft')
                s.submittedCount++;
            s.totalStaff += d.totalStaff;
            s.present += d.present;
            s.inward += d.inward;
            s.openIssues += d.openIssues;
            storeComparisonMap.set(d.locationId, s);
        }
        for (const o of otherStaff) {
            const s = storeComparisonMap.get(o.locationId) ?? {
                locationId: o.locationId, locationName: o.locationName, locationCode: o.locationCode, totalDepartments: 0, submittedCount: 0, totalStaff: 0, present: 0, inward: 0, openIssues: 0,
            };
            s.totalStaff += o.totalStaff;
            s.present += o.present;
            storeComparisonMap.set(o.locationId, s);
        }
        return {
            date: businessDate,
            authorizedLocations: authorizedLocations.map((l) => ({ id: Number(l.id), name: l.name, code: l.code })),
            storeSummary,
            departments,
            otherStaff,
            missingReports,
            storeComparison: [...storeComparisonMap.values()],
        };
    }
    /** Everything of one department for the day: live figures with the names behind them, its reports and their history. */
    static async getDepartmentDrilldown(user, departmentId, date) {
        assertConsolidatedAccess(user);
        await assertReportAccess(user, { departmentId });
        const businessDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today();
        const dept = await queryOne('SELECT location_id FROM departments WHERE id = ?', [departmentId]);
        const locationId = dept?.location_id ? Number(dept.location_id) : null;
        const [reports, revisions, live, tasks, sops] = await Promise.all([
            query(`SELECT e.id, e.eod_no, e.status, e.supervisor_remarks, e.review_note, e.submitted_at, DATE_FORMAT(e.business_date, '%Y-%m-%d') AS bdate,
                e.snapshot_json, sup.full_name AS supervisor_name, sec.name AS section_name
         FROM department_eod_reports e
         JOIN employees sup ON sup.id = e.supervisor_id
         LEFT JOIN mall_sections sec ON sec.id = e.section_id
         WHERE e.department_id = ? AND e.business_date = ?
         ORDER BY e.section_id IS NOT NULL, e.updated_at DESC`, [departmentId, businessDate]),
            query(`SELECT r.id, r.revision_no, r.action, r.reason, r.created_at, e.eod_no, emp.full_name AS actor_name
         FROM department_eod_revisions r
         JOIN department_eod_reports e ON e.id = r.eod_id
         JOIN employees emp ON emp.id = r.actor_id
         WHERE e.department_id = ? AND e.business_date = ?
         ORDER BY r.created_at DESC`, [departmentId, businessDate]),
            locationId ? DepartmentEodService.collectData(user, { businessDate, locationId, departmentId }) : null,
            query(`SELECT t.id, t.task_no, t.title, t.status, DATE_FORMAT(t.due_date, '%Y-%m-%d') AS due,
                (SELECT GROUP_CONCAT(a.full_name ORDER BY a.full_name SEPARATOR ', ') FROM task_assignments ta JOIN employees a ON a.id = ta.employee_id WHERE ta.task_id = t.id) AS people
         FROM tasks t
         WHERE ${tasksOfDaySql('t.')} AND t.department_id = ? AND t.location_id = ?
         ORDER BY t.status = 'completed', t.due_date LIMIT 50`, [...tasksOfDayParams(businessDate), departmentId, locationId]),
            query(`SELECT s.id, t.title, s.status, e.full_name AS person
         FROM role_sop_submissions s
         JOIN role_sop_templates t ON t.id = s.template_id
         JOIN employees e ON e.id = s.employee_id
         WHERE s.sop_date = ? AND s.department_id = ? AND s.location_id = ? AND s.status IN ('pending','not_completed')
         ORDER BY e.full_name, t.title LIMIT 50`, [businessDate, departmentId, locationId]),
        ]);
        const text = (v) => (v ? String(v) : null);
        const report = (r) => ({
            id: Number(r.id),
            eodNo: String(r.eod_no),
            businessDate: String(r.bdate),
            status: String(r.status),
            section: text(r.section_name),
            supervisorName: String(r.supervisor_name),
            supervisorRemarks: text(r.supervisor_remarks),
            reviewNote: text(r.review_note),
        });
        return {
            eod: reports[0] ? { ...report(reports[0]), snapshot: JSON.parse(String(reports[0].snapshot_json)) } : null,
            reports: reports.map(report),
            live,
            tasks: tasks.map((t) => ({ id: Number(t.id), no: String(t.task_no), title: String(t.title), status: String(t.status), due: text(t.due), people: text(t.people) })),
            openSops: sops.map((x) => ({ id: Number(x.id), title: String(x.title), status: String(x.status), person: String(x.person) })),
            revisions: revisions.map((r) => ({
                id: Number(r.id),
                eodNo: String(r.eod_no),
                revisionNo: Number(r.revision_no),
                action: String(r.action),
                actorName: String(r.actor_name),
                reason: text(r.reason),
                createdAt: String(r.created_at),
            })),
        };
    }
    static async exportConsolidatedPdf(user, filters = {}) {
        const dash = await this.getDashboard(user, filters);
        const s = dash.storeSummary;
        const store = filters.locationId ? dash.authorizedLocations.find((l) => l.id === filters.locationId)?.name ?? 'Store' : 'All stores';
        const [y, m, d] = dash.date.split('-');
        return new Promise((resolve, reject) => {
            const doc = new PDFDocument({ margin: 30, size: 'A4', layout: 'landscape' });
            const chunks = [];
            doc.on('data', (c) => chunks.push(c));
            doc.on('end', () => resolve(Buffer.concat(chunks)));
            doc.on('error', reject);
            const left = 30;
            const width = doc.page.width - 60;
            const bottom = doc.page.height - 34;
            const heading = (title) => {
                if (doc.y + 50 > bottom)
                    doc.addPage();
                doc.moveDown(0.8);
                doc.font('Helvetica-Bold').fontSize(11).fillColor('#1f2f2e').text(title, left, doc.y, { width });
                doc.moveDown(0.3);
            };
            /** Rows grow with their text and the heading row comes back on every page. */
            const table = (columns, rows) => {
                const unit = width / columns.reduce((sum, c) => sum + c[1], 0);
                const row = (cells, look) => {
                    doc.font(look === 'head' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
                    const height = Math.max(...cells.map((cell, i) => doc.heightOfString(cell || ' ', { width: columns[i][1] * unit - 8 }))) + 8;
                    if (look !== 'head' && doc.y + height > bottom) {
                        doc.addPage();
                        row(columns.map((c) => c[0]), 'head');
                        doc.font('Helvetica').fontSize(8);
                    }
                    const top = doc.y;
                    if (look !== 'plain')
                        doc.rect(left, top, width, height).fill(look === 'head' ? '#435b59' : '#f3f6f5');
                    doc.fillColor(look === 'head' ? '#ffffff' : '#1f2f2e');
                    let x = left;
                    cells.forEach((cell, i) => {
                        doc.text(cell, x + 4, top + 4, { width: columns[i][1] * unit - 8 });
                        x += columns[i][1] * unit;
                    });
                    doc.x = left;
                    doc.y = top + height;
                };
                row(columns.map((c) => c[0]), 'head');
                rows.forEach((cells, i) => row(cells, i % 2 ? 'striped' : 'plain'));
            };
            doc.font('Helvetica-Bold').fontSize(16).fillColor('#1f2f2e').text('BSC Textiles: End of Day Report', left, 30, { width });
            doc.font('Helvetica').fontSize(10).text(`${store}   |   ${d}/${m}/${y}   |   Reports sent: ${dash.departments.length - dash.missingReports.notSubmitted.length} of ${s.totalDepartments}`, { width });
            heading('Totals');
            table([['Attendance', 1], ['Stock', 1], ['Work', 1]], [[
                    `Employees ${s.totalAssignedEmployees}\nPresent ${s.totalPresent}\nHalf day ${s.totalHalf}\nAbsent ${s.totalAbsent}\nLeave ${s.totalLeave}\nWeekly off or holiday ${s.totalOff}\nNot marked ${s.totalNotMarked}\nGrooming checked ${s.groomingChecked}`,
                    `Inward ${s.totalStockInward}\nCartons received ${s.totalCartonsReceived}\nCartons opened ${s.totalCartonsOpened}\nOutward ${s.totalOutwardStock}\nDamaged ${s.totalDamagedStock}`,
                    `SOP done ${s.averageSopCompletion}%\nTasks ${s.totalTasks}, pending ${s.pendingTasks}, late ${s.overdueTasks}\nOpen issues ${s.totalOpenIssues}\nOpen queries ${s.totalUnresolvedQueries}`,
                ]]);
            const attendance = (t) => [t.totalStaff, t.present, t.half, t.absent, t.leave, t.off, t.notMarked].map(String);
            const oneStore = new Set([...dash.departments, ...dash.otherStaff].map((t) => t.locationId)).size === 1;
            const label = (t) => (oneStore ? t.departmentName : `${t.departmentName} (${t.locationCode})`);
            heading('Departments');
            table([['Department', 3], ['Staff', 0.9], ['Present', 1.1], ['Half', 0.8], ['Absent', 1.1], ['Leave', 0.95], ['Off', 0.75], ['Not marked', 1.1], ['Stock in / out / damaged', 1.9], ['SOP', 1], ['Tasks pending', 1.2], ['Issues / queries', 1.2], ['Report', 1.7]], [
                ...dash.departments.map((t) => [
                    label(t), ...attendance(t),
                    t.hasStockEntry ? `${t.inward} / ${t.outward} / ${t.damaged}` : 'No entry',
                    t.hasSopSubmissions ? `${t.sopPercent}%` : 'None',
                    `${t.tasksPending} of ${t.tasksTotal}`, `${t.openIssues} / ${t.pendingQueries}`,
                    t.eodStatus.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
                ]),
                ...dash.otherStaff.map((t) => [label(t), ...attendance(t), '-', '-', '-', '-', '-']),
            ]);
            const away = [...dash.departments, ...dash.otherStaff]
                .map((t) => ({ t, cells: AWAY.map(([mark]) => t.people.filter((p) => p.mark === mark).map((p) => p.name).join(', ')) }))
                .filter((r) => r.cells.some(Boolean));
            if (away.length > 0) {
                heading('Who was away');
                table([['Department', 1.4], ...AWAY.map(([, name]) => [name, 2])], away.map((r) => [label(r.t), ...r.cells]));
            }
            const remarks = dash.departments.flatMap((t) => t.reports.filter((r) => r.remarks).map((r) => [r.section ? `${label(t)}, ${r.section}` : label(t), r.by, r.remarks]));
            if (remarks.length > 0) {
                heading('Remarks');
                table([['Department', 1.4], ['From', 1.2], ['Remarks', 5]], remarks);
            }
            doc.end();
        });
    }
}
//# sourceMappingURL=ConsolidatedEodService.js.map