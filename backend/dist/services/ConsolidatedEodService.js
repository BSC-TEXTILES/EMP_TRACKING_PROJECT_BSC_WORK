import PDFDocument from 'pdfkit';
import { query, queryOne } from '../db/index.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertLocationAccess, assertReportAccess, rawAllowedLocationIds, reportScope } from '../lib/scope.js';
import { tasksOfDayParams, tasksOfDaySql } from './DepartmentEodService.js';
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
        // Attendance grouped by department (canonical employee grain -> zero double counting)
        const attRows = await query(`SELECT e.department_id,
              COUNT(e.id) AS total,
              SUM(CASE WHEN a.status IN ('present','late','remote','half_day','on_duty') THEN 1 ELSE 0 END) AS present_cnt,
              SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_cnt,
              SUM(CASE WHEN a.status IN ('leave','on_leave') THEN 1 ELSE 0 END) AS leave_cnt,
              SUM(CASE WHEN a.status IS NULL THEN 1 ELSE 0 END) AS not_marked_cnt
       FROM employees e
       JOIN locations l ON l.id = e.location_id
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE e.status = 'active' AND e.department_id IS NOT NULL AND ${locFilter}
       GROUP BY e.department_id`, [businessDate, ...locParams]);
        const attByDept = new Map(attRows.map((r) => [Number(r.department_id), r]));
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
       WHERE ${tasksOfDaySql('t.')} AND t.department_id IS NOT NULL AND ${locFilter}
       GROUP BY t.department_id`, [businessDate, ...tasksOfDayParams(businessDate), ...locParams]);
        const taskByDept = new Map(taskRows.map((r) => [Number(r.department_id), r]));
        // Issues grouped by department
        const issueRows = await query(`SELECT i.department_id,
              SUM(CASE WHEN i.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS open_cnt,
              SUM(CASE WHEN i.priority = 'critical' AND i.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS critical_cnt
       FROM issues i
       JOIN locations l ON l.id = i.location_id
       WHERE i.department_id IS NOT NULL AND ${locFilter}
       GROUP BY i.department_id`, locParams);
        const issueByDept = new Map(issueRows.map((r) => [Number(r.department_id), r]));
        // Unresolved Queries grouped by department
        const qryRows = await query(`SELECT q.department_id, COUNT(*) AS pending_cnt
       FROM department_queries q
       JOIN locations l ON l.id = q.location_id
       WHERE q.status <> 'closed' AND ${locFilter}
       GROUP BY q.department_id`, locParams);
        const qryByDept = new Map(qryRows.map((r) => [Number(r.department_id ?? 0), Number(r.pending_cnt ?? 0)]));
        // Submitted/Draft EOD reports
        const eodRows = await query(`SELECT e.id, e.eod_no, e.department_id, e.status, e.submitted_at, sup.full_name AS supervisor_name
       FROM department_eod_reports e
       JOIN locations l ON l.id = e.location_id
       JOIN employees sup ON sup.id = e.supervisor_id
       WHERE e.business_date = ? AND ${locFilter}`, [businessDate, ...locParams]);
        const eodByDept = new Map(eodRows.map((r) => [Number(r.department_id), r]));
        const storeSummary = {
            totalDepartments: deptRows.length,
            totalSections: Number(secCountRow?.cnt ?? 0),
            totalAssignedEmployees: 0,
            totalPresent: 0,
            totalAbsent: 0,
            totalLeave: 0,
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
            const att = attByDept.get(deptId);
            const stk = stockByDept.get(deptId);
            const sop = sopByDept.get(deptId);
            const tsk = taskByDept.get(deptId);
            const iss = issueByDept.get(deptId);
            const eod = eodByDept.get(deptId);
            const totalStaff = Number(att?.total ?? 0);
            const present = Number(att?.present_cnt ?? 0);
            const absent = Number(att?.absent_cnt ?? 0);
            const leave = Number(att?.leave_cnt ?? 0);
            const notMarked = Number(att?.not_marked_cnt ?? 0);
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
            storeSummary.totalAssignedEmployees += totalStaff;
            storeSummary.totalPresent += present;
            storeSummary.totalAbsent += absent;
            storeSummary.totalLeave += leave;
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
                absent,
                notMarked,
                hasStockEntry,
                inward,
                cartonsOpened,
                hasSopSubmissions: sopTotal > 0,
                sopPercent,
                tasksPending,
                openIssues,
                criticalIssues,
                pendingQueries,
                eodId: eod ? Number(eod.id) : null,
                eodNo: eod ? String(eod.eod_no) : null,
                eodStatus: eod ? String(eod.status) : 'not_submitted',
                supervisorName: eod ? String(eod.supervisor_name) : null,
                submittedAt: eod?.submitted_at ? String(eod.submitted_at) : null,
            };
        });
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
        return {
            date: businessDate,
            authorizedLocations: authorizedLocations.map((l) => ({ id: Number(l.id), name: l.name, code: l.code })),
            storeSummary,
            departments,
            missingReports,
            storeComparison: [...storeComparisonMap.values()],
        };
    }
    static async getDepartmentDrilldown(user, departmentId, date) {
        assertConsolidatedAccess(user);
        await assertReportAccess(user, { departmentId });
        const businessDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today();
        const eod = await queryOne(`SELECT e.*, DATE_FORMAT(e.business_date, '%Y-%m-%d') AS bdate, sup.full_name AS supervisor_name
       FROM department_eod_reports e
       JOIN employees sup ON sup.id = e.supervisor_id
       WHERE e.department_id = ? AND e.business_date = ?
       ORDER BY e.updated_at DESC LIMIT 1`, [departmentId, businessDate]);
        const revisions = eod
            ? await query(`SELECT r.id, r.revision_no, r.action, r.supervisor_remarks, r.reason, r.created_at, emp.full_name AS actor_name
           FROM department_eod_revisions r
           JOIN employees emp ON emp.id = r.actor_id
           WHERE r.eod_id = ?
           ORDER BY r.created_at DESC`, [eod.id])
            : [];
        return {
            eod: eod
                ? {
                    id: Number(eod.id),
                    eodNo: String(eod.eod_no),
                    businessDate: String(eod.bdate),
                    status: String(eod.status),
                    supervisorName: String(eod.supervisor_name),
                    supervisorRemarks: eod.supervisor_remarks ? String(eod.supervisor_remarks) : null,
                    snapshot: JSON.parse(String(eod.snapshot_json)),
                }
                : null,
            revisions: revisions.map((r) => ({
                id: Number(r.id),
                revisionNo: Number(r.revision_no),
                action: String(r.action),
                actorName: String(r.actor_name),
                reason: r.reason ? String(r.reason) : null,
                createdAt: String(r.created_at),
            })),
        };
    }
    static async exportConsolidatedPdf(user, filters = {}) {
        const dash = await this.getDashboard(user, filters);
        const s = dash.storeSummary;
        return new Promise((resolve, reject) => {
            const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
            const chunks = [];
            doc.on('data', (c) => chunks.push(c));
            doc.on('end', () => resolve(Buffer.concat(chunks)));
            doc.on('error', reject);
            doc.fontSize(15).text('BSC TEXTILES - CONSOLIDATED STORE EOD MANAGEMENT REPORT', { align: 'center' });
            doc.fontSize(9).text(`Business Date: ${dash.date}   |   Departments: ${s.totalDepartments}   |   Sections: ${s.totalSections}`, { align: 'center' });
            doc.moveDown(0.75);
            doc.fontSize(10).text('Store Summary', { underline: true });
            doc.fontSize(8.5).text(`Staff: ${s.totalAssignedEmployees} (Present: ${s.totalPresent}, Absent: ${s.totalAbsent}, Leave: ${s.totalLeave}) | Stock Inward: ${s.totalStockInward} (Ctns Recv: ${s.totalCartonsReceived}, Opened: ${s.totalCartonsOpened}, Outward: ${s.totalOutwardStock}, Damaged: ${s.totalDamagedStock})`);
            doc.text(`Avg SOP Completion: ${s.averageSopCompletion}% | Tasks: ${s.totalTasks} (Pending: ${s.pendingTasks}, Overdue: ${s.overdueTasks}) | Open Issues: ${s.totalOpenIssues} | Unresolved Queries: ${s.totalUnresolvedQueries}`);
            doc.moveDown(0.75);
            doc.fontSize(10).text('Department-Wise Breakdown', { underline: true });
            for (const d of dash.departments) {
                doc
                    .fontSize(8)
                    .text(`${d.locationCode} | ${d.departmentName} | Staff: ${d.totalStaff} (P:${d.present} A:${d.absent}) | Inward: ${d.inward} | Opened: ${d.cartonsOpened} | SOP: ${d.hasSopSubmissions ? `${d.sopPercent}%` : 'N/A'} | Tasks Pending: ${d.tasksPending} | Issues: ${d.openIssues} | EOD: ${d.eodStatus.toUpperCase()}`);
            }
            doc.end();
        });
    }
}
//# sourceMappingURL=ConsolidatedEodService.js.map