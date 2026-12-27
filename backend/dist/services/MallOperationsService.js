import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { hashPassword } from '../lib/crypto.js';
import { addDays, daysBetween, formatDateDDMMYYYY, formatTime24, toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { AUDIT_CONDUCT, AUDIT_VERIFY } from '../lib/rbac.js';
import { allowedLocationIds, assertLocationAccess, idsFilterSql, rawAllowedLocationIds, structuralScope, visibleEmployeeIds } from '../lib/scope.js';
import { applicableItems, buildItems, computeCompliance, loadGroomingPolicies, loadSavedItems } from './GroomingService.js';
import { broadcastEvent } from '../realtime/io.js';
export function isEmployeeOnlyUser(user) {
    const perms = user.permissions ?? [];
    const adminSlugs = new Set([
        'super_admin', 'company_owner', 'executive', 'general_manager',
        'location_manager', 'store_manager', 'hr_manager', 'hr_executive',
        'department_head', 'manager', 'it_admin', 'payroll_admin',
    ]);
    if (adminSlugs.has(user.roleSlug) || (user.roleLevel ?? 0) >= 35)
        return false;
    if (perms.includes('*') ||
        perms.includes('employees.view.all') ||
        perms.includes('employees.view.team') ||
        perms.includes('employees.manage') ||
        perms.includes('admin.dashboard') ||
        perms.includes('checklist.view.all') ||
        perms.includes('stock.view') ||
        perms.includes('sales.view')) {
        return false;
    }
    return true;
}
/** Store audit results are for the people who conduct or verify audits. */
export function canSeeStoreAudits(user) {
    const perms = user.permissions ?? [];
    return user.roleSlug === 'super_admin' || perms.includes('*') || perms.includes(AUDIT_CONDUCT) || perms.includes(AUDIT_VERIFY);
}
/**
 * Section and department heads below store management. Store-wide figures are not theirs to see:
 * the stock list is narrowed to their own unit and sales stay with the people who hold a sales permission.
 */
function isUnitHead(user) {
    return Boolean(user.isSectionHead) && (user.roleLevel ?? 0) < 40;
}
function canSeeSales(user) {
    return !isUnitHead(user) || user.permissions.includes('sales.view') || user.permissions.includes('sales.manage');
}
/** Limits stock_items to a head's own unit. Empty for everyone else. */
async function headStockSql(user, alias = '') {
    if (!isUnitHead(user))
        return { clause: '', params: [] };
    const { departmentIds, sectionIds } = await structuralScope(user);
    if (sectionIds) {
        return {
            clause: ` AND (${alias}section_id IN (?) OR (${alias}section_id IS NULL AND ${alias}department_id IN (SELECT department_id FROM mall_sections WHERE id IN (?))))`,
            params: [sectionIds, sectionIds],
        };
    }
    return departmentIds ? { clause: ` AND ${alias}department_id IN (?)`, params: [departmentIds] } : { clause: ' AND 1 = 0', params: [] };
}
/** A head adds items only to the section or department they lead. */
async function assertHeadStockPlace(user, place) {
    if (!isUnitHead(user))
        return;
    const { departmentIds, sectionIds } = await structuralScope(user);
    if (sectionIds && !(place.sectionId && sectionIds.includes(place.sectionId)))
        throw ApiError.forbidden('Choose your own section for these items.');
    if (!sectionIds && !(place.departmentId && departmentIds?.includes(place.departmentId)))
        throw ApiError.forbidden('Choose your own department for these items.');
}
function locationScopeSql(allowedLocs, column) {
    if (allowedLocs === null)
        return { clause: '', params: [] };
    if (allowedLocs.length === 0)
        return { clause: ' AND 1 = 0', params: [] };
    return { clause: ` AND ${column} IN (${allowedLocs.map(() => '?').join(',')})`, params: allowedLocs };
}
function assertValidLocationAccess(allowedLocs, locationId) {
    if (allowedLocs !== null && !allowedLocs.includes(locationId)) {
        throw ApiError.forbidden('You do not have access to this location.');
    }
}
function csvCell(value) {
    const str = String(value ?? '');
    if (/[",\r\n]/.test(str))
        return `"${str.replace(/"/g, '""')}"`;
    return str;
}
export class MallOperationsService {
    // ------------------------------------------------------------------ Overview
    static async getOverview(user, requestedLocationId) {
        const opDate = today();
        const empOnly = isEmployeeOnlyUser(user);
        const allowedLocs = await allowedLocationIds(user);
        const rawAllowedLocs = await rawAllowedLocationIds(user);
        if (requestedLocationId) {
            assertValidLocationAccess(rawAllowedLocs, requestedLocationId);
        }
        const activeLocId = requestedLocationId ?? (allowedLocs && allowedLocs.length === 1 ? allowedLocs[0] : undefined);
        const effectiveLocs = activeLocId ? [activeLocId] : allowedLocs;
        let empIds = empOnly ? [user.id] : await visibleEmployeeIds(user, 'employees');
        if (!empOnly && activeLocId && empIds !== null && empIds.length > 0) {
            const locEmpRows = await query(`SELECT id FROM employees WHERE location_id = ? AND id IN (${empIds.map(() => '?').join(',')})`, [activeLocId, ...empIds]);
            empIds = locEmpRows.map((r) => Number(r.id));
        }
        else if (!empOnly && activeLocId && empIds === null) {
            const locEmpRows = await query('SELECT id FROM employees WHERE location_id = ?', [activeLocId]);
            empIds = locEmpRows.map((r) => Number(r.id));
        }
        const empScope = idsFilterSql(empIds, 'e.id');
        const locScope = locationScopeSql(effectiveLocs, 'location_id');
        const meRow = await queryOne(`SELECT e.id, e.employee_code, e.full_name, dg.title AS designation_title,
              e.location_id, l.name AS location_name, l.code AS location_code,
              mf.name AS floor_name, ms.name AS section_name, r.name AS role_name
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN mall_floors mf ON mf.id = e.floor_id
       LEFT JOIN mall_sections ms ON ms.id = e.section_id
       WHERE e.id = ?`, [user.id]);
        const activeEmpRow = await queryOne(`SELECT COUNT(*) AS cnt FROM employees e WHERE e.status = 'active' ${empScope.clause}`, empScope.params);
        const safeQueryOne = async (sqlText, params) => {
            try {
                return await queryOne(sqlText, params);
            }
            catch (err) {
                console.warn('[mall.overview] non-fatal query fallback:', err?.message);
                return null;
            }
        };
        const attScope = idsFilterSql(empIds, 'a.employee_id');
        const attRow = await safeQueryOne(`SELECT
         SUM(CASE WHEN a.status IN ('present','late','half_day','on_duty') THEN 1 ELSE 0 END) AS present_cnt,
         SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_cnt,
         SUM(CASE WHEN a.status = 'half_day' THEN 1 ELSE 0 END) AS half_cnt,
         SUM(CASE WHEN a.status = 'holiday' THEN 1 ELSE 0 END) AS holiday_cnt,
         COUNT(*) AS marked_cnt
       FROM attendance a
       JOIN employees e ON e.id = a.employee_id
       WHERE a.work_date = ? AND a.session_number = 1 AND e.status = 'active' ${attScope.clause}`, [opDate, ...attScope.params]);
        // Grooming compliance today for active employees not marked absent / on leave / off.
        const groomEmps = await query(`SELECT e.id, e.gender, e.location_id, e.department_id, e.section_id, e.designation_id
       FROM employees e
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE e.status = 'active' AND (a.status IS NULL OR a.status NOT IN ('absent','on_leave','leave','weekly_off','holiday')) ${empScope.clause}`, [opDate, ...empScope.params]).catch(() => []);
        const groomPolicies = await loadGroomingPolicies();
        const groomSaved = await loadSavedItems(groomEmps.map((g) => Number(g.id)), opDate);
        let groomCompliant = 0;
        let groomPendingItems = 0;
        let groomChecked = 0;
        let groomApplicable = 0;
        for (const g of groomEmps) {
            const c = computeCompliance(buildItems(applicableItems(groomPolicies, g), groomSaved.get(Number(g.id))));
            if (c.isCompliant)
                groomCompliant += 1;
            groomPendingItems += c.pending;
            groomChecked += c.checked;
            groomApplicable += c.applicable;
        }
        let todaySales = 0;
        let todaySalesBills = 0;
        let todayStockValue = 0;
        let lowStockCount = 0;
        if (!empOnly && canSeeSales(user)) {
            const salesRow = await safeQueryOne(`SELECT COALESCE(SUM(net_amount), 0) AS total_net, COUNT(*) AS bill_cnt
         FROM sales_entries
         WHERE sale_date = ? ${locScope.clause}`, [opDate, ...locScope.params]);
            todaySales = Number(salesRow?.total_net ?? 0);
            todaySalesBills = Number(salesRow?.bill_cnt ?? 0);
        }
        if (!empOnly) {
            const own = await headStockSql(user);
            const stockRow = await safeQueryOne(`SELECT COALESCE(SUM(current_qty * unit_price), 0) AS total_val,
                SUM(CASE WHEN current_qty <= reorder_level THEN 1 ELSE 0 END) AS low_cnt
         FROM stock_items
         WHERE is_active = 1 ${locScope.clause}${own.clause}`, [...locScope.params, ...own.params]);
            todayStockValue = Number(stockRow?.total_val ?? 0);
            lowStockCount = Number(stockRow?.low_cnt ?? 0);
        }
        const seesAudits = canSeeStoreAudits(user);
        const checklistRow = !seesAudits ? null : await safeQueryOne(`SELECT COUNT(*) AS report_cnt, AVG(compliance_score) AS avg_score,
              SUM(total_tasks) AS total_tasks_sum,
              SUM(compliant_count + need_action_count + na_count) AS answered_sum
       FROM floor_audit_reports
       WHERE audit_date = ? AND status = 'submitted' ${locScope.clause}`, [opDate, ...locScope.params]);
        const floorCountRow = await safeQueryOne('SELECT COUNT(*) AS cnt FROM mall_floors WHERE is_active = 1', []);
        const latestInspection = !seesAudits ? null : await safeQueryOne(`SELECT r.id, r.shift, r.compliance_score, r.submitted_at, f.name AS floor_name, m.full_name AS manager_name
       FROM floor_audit_reports r
       JOIN mall_floors f ON f.id = r.floor_id
       LEFT JOIN employees m ON m.id = r.manager_id
       WHERE r.status = 'submitted' ${locScope.clause.replace(/\blocation_id\b/g, 'r.location_id')}
       ORDER BY r.audit_date DESC, r.submitted_at DESC LIMIT 1`, locScope.params);
        const [byLocationRows, byDepartmentRows, attendanceTrendRows] = await Promise.all([
            query(`SELECT COALESCE(l.code, 'UNASSIGNED') AS label, COUNT(*) AS cnt
         FROM employees e
         LEFT JOIN locations l ON l.id = e.location_id
         WHERE e.status = 'active' ${empScope.clause}
         GROUP BY l.code
         ORDER BY cnt DESC`, empScope.params).catch(() => []),
            query(`SELECT COALESCE(d.name, 'General') AS label, COUNT(*) AS cnt
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         WHERE e.status = 'active' ${empScope.clause}
         GROUP BY d.name
         ORDER BY cnt DESC
         LIMIT 6`, empScope.params).catch(() => []),
            query(`SELECT DATE_FORMAT(a.work_date, '%d-%m') AS work_date,
                SUM(CASE WHEN a.status IN ('present','half_day','on_duty') THEN 1 ELSE 0 END) AS present_cnt
         FROM attendance a
         JOIN employees e ON e.id = a.employee_id
         WHERE a.work_date >= DATE_SUB(?, INTERVAL 6 DAY) AND a.work_date <= ? AND e.status = 'active' ${attScope.clause}
         GROUP BY a.work_date
         ORDER BY a.work_date ASC`, [opDate, opDate, ...attScope.params]).catch(() => []),
        ]);
        const activeEmpCount = Number(activeEmpRow?.cnt ?? 0);
        const presentToday = Number(attRow?.present_cnt ?? 0);
        const absentToday = Number(attRow?.absent_cnt ?? 0);
        const notMarkedToday = Math.max(0, activeEmpCount - Number(attRow?.marked_cnt ?? 0));
        const totalT = Number(checklistRow?.total_tasks_sum ?? 0);
        const answeredT = Number(checklistRow?.answered_sum ?? 0);
        const checklistCompletionPercent = totalT > 0 ? Math.round((answeredT / totalT) * 1000) / 10 : 0;
        const locRows = await query(rawAllowedLocs === null
            ? 'SELECT id, code, name FROM locations WHERE is_active = 1 ORDER BY name'
            : rawAllowedLocs.length > 0
                ? `SELECT id, code, name FROM locations WHERE is_active = 1 AND id IN (${rawAllowedLocs.map(() => '?').join(',')}) ORDER BY name`
                : 'SELECT id, code, name FROM locations WHERE 1 = 0', rawAllowedLocs ?? []);
        return {
            operationalDate: opDate,
            operationalDateFormatted: formatDateDDMMYYYY(opDate),
            isEmployeeOnly: empOnly,
            selectedLocationId: requestedLocationId ?? (allowedLocs && allowedLocs.length === 1 ? allowedLocs[0] : null),
            availableLocations: locRows.map((l) => ({ id: Number(l.id), code: String(l.code), name: String(l.name) })),
            userContext: {
                id: user.id,
                employeeCode: meRow?.employee_code ?? user.employeeCode,
                fullName: meRow?.full_name ?? user.fullName,
                designation: meRow?.designation_title ?? 'Staff',
                locationId: meRow?.location_id ?? user.locationId,
                locationName: meRow?.location_name ?? 'All Locations',
                locationCode: meRow?.location_code ?? 'ALL',
                floorName: meRow?.floor_name ?? null,
                sectionName: meRow?.section_name ?? null,
                roleName: meRow?.role_name ?? user.roleName,
                roleSlug: user.roleSlug,
            },
            cards: {
                activeEmployees: activeEmpCount,
                attendancePresentToday: presentToday,
                attendanceAbsentToday: absentToday,
                attendanceNotMarkedToday: notMarkedToday,
                attendanceHalfDayToday: Number(attRow?.half_cnt ?? 0),
                attendanceHolidayToday: Number(attRow?.holiday_cnt ?? 0),
                groomingEmployees: groomEmps.length,
                groomingCompliantEmployees: groomCompliant,
                groomingPendingItems: groomPendingItems,
                groomingCompliancePercent: groomApplicable > 0 ? Math.round((groomChecked / groomApplicable) * 1000) / 10 : null,
                todaySales,
                todaySalesBills,
                todayStockValue,
                lowStockCount,
                checklistReportsToday: Number(checklistRow?.report_cnt ?? 0),
                checklistCompletionPercent,
                totalFloors: Number(floorCountRow?.cnt ?? 0),
                avgComplianceToday: checklistRow?.avg_score != null ? Math.round(Number(checklistRow.avg_score) * 100) / 100 : null,
            },
            latestInspection: latestInspection
                ? {
                    id: Number(latestInspection.id),
                    floorName: String(latestInspection.floor_name),
                    shift: String(latestInspection.shift),
                    complianceScore: Number(latestInspection.compliance_score),
                    managerName: latestInspection.manager_name ? String(latestInspection.manager_name) : null,
                    submittedAt: String(latestInspection.submitted_at),
                }
                : null,
            charts: {
                byLocation: byLocationRows.map((r) => ({ label: String(r.label), value: Number(r.cnt) })),
                byDepartment: byDepartmentRows.map((r) => ({ label: String(r.label), value: Number(r.cnt) })),
                attendanceTrend: attendanceTrendRows.map((r) => ({ label: String(r.work_date), value: Number(r.present_cnt) })),
            },
        };
    }
    // --------------------------------------------------------- Floors & Sections
    static async listStructure(user) {
        const allowedLocs = await allowedLocationIds(user);
        const locFilter = allowedLocs === null
            ? ''
            : allowedLocs.length > 0
                ? `AND (f.location_id IS NULL OR f.location_id IN (${allowedLocs.map(() => '?').join(',')}))`
                : 'AND f.location_id IS NULL';
        const floors = await query(`SELECT f.id, f.location_id, l.name AS location_name, l.code AS location_code,
              f.name, f.code, f.sort_order, f.is_active
       FROM mall_floors f
       LEFT JOIN locations l ON l.id = f.location_id
       WHERE f.is_active = 1 AND (l.id IS NULL OR l.is_active = 1) ${locFilter}
       ORDER BY l.name ASC, f.sort_order ASC, f.name ASC`, allowedLocs ?? []);
        // Sections follow the same location scope as floors; without this every
        // store's sections leaked into a location-restricted user's dropdowns.
        const sectionLocFilter = allowedLocs === null
            ? ''
            : allowedLocs.length > 0
                ? `AND (COALESCE(s.location_id, f.location_id) IS NULL OR COALESCE(s.location_id, f.location_id) IN (${allowedLocs.map(() => '?').join(',')}))`
                : 'AND COALESCE(s.location_id, f.location_id) IS NULL';
        const sections = await query(`SELECT s.id, COALESCE(s.location_id, f.location_id) AS location_id, s.floor_id, f.name AS floor_name,
              s.department_id, d.name AS department_name, s.name, s.code, s.is_active
       FROM mall_sections s
       LEFT JOIN mall_floors f ON f.id = s.floor_id
       LEFT JOIN departments d ON d.id = s.department_id
       LEFT JOIN locations sl ON sl.id = COALESCE(s.location_id, f.location_id)
       WHERE s.is_active = 1 AND (f.id IS NULL OR f.is_active = 1) AND (sl.id IS NULL OR sl.is_active = 1) ${sectionLocFilter}
       ORDER BY f.sort_order ASC, s.name ASC`, allowedLocs ?? []);
        const departments = await query(`SELECT d.id, d.name, d.location_id, d.floor_id FROM departments d
       WHERE d.is_active = 1 AND (d.location_id IS NULL ${allowedLocs === null ? 'OR 1 = 1' : allowedLocs.length > 0 ? `OR d.location_id IN (${allowedLocs.map(() => '?').join(',')})` : ''}) ORDER BY d.name`, allowedLocs ?? []);
        const designations = await query('SELECT id, title, department_id, level FROM designations WHERE is_active = 1 ORDER BY level DESC, title ASC');
        const locations = await query(`SELECT id, code, name FROM locations WHERE is_active = 1 ${allowedLocs === null ? '' : allowedLocs.length > 0 ? `AND id IN (${allowedLocs.map(() => '?').join(',')})` : 'AND 1 = 0'} ORDER BY name ASC`, allowedLocs ?? []);
        return {
            floors: floors.map((r) => ({
                id: Number(r.id),
                locationId: r.location_id ? Number(r.location_id) : null,
                locationName: r.location_name ? String(r.location_name) : null,
                locationCode: r.location_code ? String(r.location_code) : null,
                name: String(r.name),
                code: String(r.code),
                sortOrder: Number(r.sort_order),
                isActive: Boolean(r.is_active),
            })),
            sections: sections.map((r) => ({
                id: Number(r.id),
                locationId: r.location_id ? Number(r.location_id) : null,
                floorId: r.floor_id ? Number(r.floor_id) : null,
                floorName: r.floor_name ? String(r.floor_name) : null,
                departmentId: r.department_id ? Number(r.department_id) : null,
                departmentName: r.department_name ? String(r.department_name) : null,
                name: String(r.name),
                code: String(r.code),
                isActive: Boolean(r.is_active),
            })),
            departments: departments.map((r) => ({
                id: Number(r.id),
                locationId: r.location_id ? Number(r.location_id) : null,
                floorId: r.floor_id ? Number(r.floor_id) : null,
                name: r.name,
            })),
            designations: designations.map((r) => ({
                id: Number(r.id),
                title: String(r.title),
                departmentId: r.department_id ? Number(r.department_id) : null,
                level: Number(r.level),
            })),
            locations: locations.map((r) => ({
                id: Number(r.id),
                code: String(r.code),
                name: String(r.name),
            })),
        };
    }
    static async createFloor(user, input, ip) {
        if (!user.permissions.includes('org.manage') && !user.permissions.includes('settings.manage') && user.roleSlug !== 'super_admin') {
            throw ApiError.forbidden('Only authorized administrators can manage floors.');
        }
        const code = input.code.trim().toUpperCase();
        if (input.locationId) {
            await assertLocationAccess(user, input.locationId);
            const loc = await queryOne('SELECT is_active FROM locations WHERE id = ?', [input.locationId]);
            if (!loc || !Number(loc.is_active))
                throw ApiError.badRequest('Selected location is invalid or inactive.');
        }
        if (await queryOne('SELECT id FROM mall_floors WHERE COALESCE(location_id, 0) = COALESCE(?, 0) AND code = ?', [input.locationId ?? null, code])) {
            throw ApiError.conflict(`Floor code "${code}" already exists in this store.`);
        }
        const res = await execute('INSERT INTO mall_floors (location_id, name, code, sort_order) VALUES (?, ?, ?, ?)', [input.locationId ?? null, input.name.trim(), code, input.sortOrder ?? 1]);
        await recordAudit({
            actorId: user.id,
            action: 'mall.floor.create',
            entityType: 'mall_floor',
            entityId: res.insertId,
            after: input,
            ip: ip,
        });
        return { id: res.insertId };
    }
    static async createSection(user, input, ip) {
        if (!user.permissions.includes('org.manage') && !user.permissions.includes('settings.manage') && user.roleSlug !== 'super_admin') {
            throw ApiError.forbidden('Only authorized administrators can manage sections.');
        }
        const code = input.code.trim().toUpperCase();
        let locationId = null;
        if (input.floorId) {
            const floor = await queryOne('SELECT location_id, is_active FROM mall_floors WHERE id = ?', [input.floorId]);
            if (!floor || !Number(floor.is_active))
                throw ApiError.badRequest('Selected floor is invalid or inactive.');
            locationId = floor.location_id ? Number(floor.location_id) : null;
            if (locationId)
                await assertLocationAccess(user, locationId);
        }
        if (await queryOne('SELECT id FROM mall_sections WHERE code = ?', [code])) {
            throw ApiError.conflict(`Section code "${code}" already exists.`);
        }
        const res = await execute('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code) VALUES (?, ?, ?, ?, ?)', [locationId, input.floorId ?? null, input.departmentId ?? null, input.name.trim(), code]);
        await recordAudit({
            actorId: user.id,
            action: 'mall.section.create',
            entityType: 'mall_section',
            entityId: res.insertId,
            after: input,
            ip: ip,
        });
        return { id: res.insertId };
    }
    // Daily Attendance Register lives in AttendanceRegisterService.
    // ------------------------------------------------ Daily Floor Audit Checklist
    static async listSopTasks(user, filters) {
        if (!canSeeStoreAudits(user) && !user.permissions.includes('checklist.manage')) {
            throw ApiError.forbidden('You do not have access to store audits.');
        }
        const clauses = ['1=1'];
        const params = [];
        if (!filters.includeInactive) {
            clauses.push('t.is_active = 1');
        }
        if (filters.shift) {
            clauses.push("(t.shift = ? OR t.shift = 'both')");
            params.push(filters.shift);
        }
        if (filters.department) {
            clauses.push('t.department = ?');
            params.push(filters.department);
        }
        if (filters.floorId) {
            clauses.push('(t.floor_id IS NULL OR t.floor_id = ?)');
            params.push(filters.floorId);
        }
        const rows = await query(`SELECT t.*, f.name AS floor_name, l.name AS location_name
       FROM sop_tasks t
       LEFT JOIN mall_floors f ON f.id = t.floor_id
       LEFT JOIN locations l ON l.id = t.location_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY t.shift ASC, t.sort_order ASC, t.id ASC`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            title: String(r.title),
            tag: r.tag ? String(r.tag) : null,
            description: r.description ? String(r.description) : '',
            department: String(r.department),
            shift: String(r.shift),
            floorId: r.floor_id ? Number(r.floor_id) : null,
            floorName: r.floor_name ? String(r.floor_name) : 'All Floors',
            locationId: r.location_id ? Number(r.location_id) : null,
            locationName: r.location_name ? String(r.location_name) : 'All Stores',
            sortOrder: Number(r.sort_order),
            isActive: Boolean(r.is_active),
            version: Number(r.version ?? 1),
        }));
    }
    static async createSopTask(user, input, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('checklist.manage') && !user.permissions.includes('*') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('Only authorized administrators or managers can add SOP tasks.');
        }
        if (input.locationId)
            assertValidLocationAccess(await allowedLocationIds(user), input.locationId);
        const res = await execute(`INSERT INTO sop_tasks (title, tag, description, department, shift, floor_id, location_id, sort_order, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            input.title.trim(),
            input.tag?.trim() || null,
            input.description?.trim() || null,
            input.department.trim(),
            input.shift,
            input.floorId ?? null,
            input.locationId ?? null,
            input.sortOrder ?? 1,
            input.isActive === false ? 0 : 1,
            user.id,
        ]);
        await recordAudit({
            actorId: user.id,
            action: 'mall.sop_task.create',
            entityType: 'sop_task',
            entityId: res.insertId,
            after: input,
            ip: ip,
        });
        broadcastEvent('mall:updated', { module: 'checklist' });
        return { id: res.insertId };
    }
    /**
     * Edits apply to new and draft audits only: submitted audits keep their own
     * snapshot of title, tag, description and department. Content changes bump
     * the task version, which every saved answer records.
     */
    static async updateSopTask(user, taskId, input, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('checklist.manage') && !user.permissions.includes('*') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('Only authorized administrators or managers can update SOP tasks.');
        }
        const existing = await queryOne('SELECT * FROM sop_tasks WHERE id = ?', [taskId]);
        if (!existing)
            throw ApiError.notFound('SOP task not found.');
        if (input.locationId)
            assertValidLocationAccess(await allowedLocationIds(user), input.locationId);
        const next = {
            title: input.title !== undefined ? input.title.trim() : String(existing.title),
            tag: input.tag !== undefined ? (input.tag?.trim() || null) : (existing.tag ?? null),
            description: input.description !== undefined ? (input.description?.trim() || null) : (existing.description ?? null),
            department: input.department !== undefined ? input.department.trim() : String(existing.department),
        };
        const contentChanged = next.title !== String(existing.title) ||
            next.tag !== (existing.tag ?? null) ||
            next.description !== (existing.description ?? null) ||
            next.department !== String(existing.department);
        await execute(`UPDATE sop_tasks
       SET title = ?, tag = ?, description = ?, department = ?, shift = ?, floor_id = ?, location_id = ?,
           sort_order = ?, is_active = ?, version = version + ?
       WHERE id = ?`, [
            next.title,
            next.tag,
            next.description,
            next.department,
            input.shift ?? existing.shift,
            input.floorId !== undefined ? input.floorId : existing.floor_id,
            input.locationId !== undefined ? input.locationId : existing.location_id,
            input.sortOrder ?? existing.sort_order,
            input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active,
            contentChanged ? 1 : 0,
            taskId,
        ]);
        await recordAudit({
            actorId: user.id,
            action: 'mall.sop_task.update',
            entityType: 'sop_task',
            entityId: taskId,
            before: existing,
            after: input,
            ip: ip,
        });
        broadcastEvent('mall:updated', { module: 'checklist' });
        return { ok: true, versionBumped: contentChanged };
    }
    static async listSavedReports(user, filters) {
        if (!canSeeStoreAudits(user))
            throw ApiError.forbidden('You do not have access to store audits.');
        const allowedLocs = await allowedLocationIds(user);
        const clauses = ["r.status = 'submitted'"];
        const params = [];
        const locScope = locationScopeSql(allowedLocs, 'r.location_id');
        if (locScope.clause) {
            clauses.push(locScope.clause.replace(/^\s*AND\s+/i, ''));
            params.push(...locScope.params);
        }
        if (filters.fromDate) {
            clauses.push('r.audit_date >= ?');
            params.push(filters.fromDate);
        }
        if (filters.toDate) {
            clauses.push('r.audit_date <= ?');
            params.push(filters.toDate);
        }
        if (filters.floorId) {
            clauses.push('r.floor_id = ?');
            params.push(filters.floorId);
        }
        if (filters.shift) {
            clauses.push('r.shift = ?');
            params.push(filters.shift);
        }
        if (filters.managerId) {
            clauses.push('r.manager_id = ?');
            params.push(filters.managerId);
        }
        if (filters.locationId) {
            assertValidLocationAccess(allowedLocs, filters.locationId);
            clauses.push('r.location_id = ?');
            params.push(filters.locationId);
        }
        const rows = await query(`SELECT r.*, f.name AS floor_name, f.code AS floor_code,
              l.name AS location_name, l.code AS location_code,
              m.full_name AS manager_name, sb.full_name AS submitted_by_name
       FROM floor_audit_reports r
       JOIN mall_floors f ON f.id = r.floor_id
       LEFT JOIN locations l ON l.id = r.location_id
       LEFT JOIN employees m ON m.id = r.manager_id
       LEFT JOIN employees sb ON sb.id = r.submitted_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY r.audit_date DESC, r.submitted_at DESC
       LIMIT 200`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            auditDate: String(r.audit_date).slice(0, 10),
            auditDateFormatted: formatDateDDMMYYYY(String(r.audit_date).slice(0, 10)),
            shift: String(r.shift),
            floorId: Number(r.floor_id),
            floorName: String(r.floor_name),
            floorCode: String(r.floor_code),
            locationId: r.location_id ? Number(r.location_id) : null,
            locationName: r.location_name ? String(r.location_name) : 'All Locations',
            locationCode: r.location_code ? String(r.location_code) : null,
            managerId: r.manager_id ? Number(r.manager_id) : null,
            managerName: r.manager_name ? String(r.manager_name) : null,
            submittedByName: r.submitted_by_name ? String(r.submitted_by_name) : null,
            totalTasks: Number(r.total_tasks),
            compliantCount: Number(r.compliant_count),
            needActionCount: Number(r.need_action_count),
            naCount: Number(r.na_count),
            complianceScore: Number(r.compliance_score),
            submittedAt: toIso(String(r.submitted_at)),
        }));
    }
    // ----------------------------------------------------------- Stock Management
    static async listStockItems(user, filters) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Stock management is restricted to authorized staff and administrators.');
        }
        const allowedLocs = await allowedLocationIds(user);
        const own = await headStockSql(user, 's.');
        const clauses = [`s.is_active = 1${own.clause}`];
        const params = [...own.params];
        const locScope = locationScopeSql(allowedLocs, 's.location_id');
        if (locScope.clause) {
            clauses.push(locScope.clause.replace(/^\s*AND\s+/i, ''));
            params.push(...locScope.params);
        }
        if (filters.locationId) {
            assertValidLocationAccess(allowedLocs, filters.locationId);
            clauses.push('s.location_id = ?');
            params.push(filters.locationId);
        }
        if (filters.floorId) {
            clauses.push('s.floor_id = ?');
            params.push(filters.floorId);
        }
        if (filters.category) {
            clauses.push('s.category = ?');
            params.push(filters.category);
        }
        if (filters.lowStockOnly) {
            clauses.push('s.current_qty <= s.reorder_level');
        }
        if (filters.search?.trim()) {
            const term = `%${filters.search.trim()}%`;
            clauses.push('(s.name LIKE ? OR s.sku LIKE ? OR s.category LIKE ? OR s.brand LIKE ?)');
            params.push(term, term, term, term);
        }
        const rows = await query(`SELECT s.*, l.code AS location_code, l.name AS location_name, mf.name AS floor_name,
              d.name AS department_name, ms.name AS section_name
       FROM stock_items s
       JOIN locations l ON l.id = s.location_id
       LEFT JOIN mall_floors mf ON mf.id = s.floor_id
       LEFT JOIN departments d ON d.id = s.department_id
       LEFT JOIN mall_sections ms ON ms.id = s.section_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY s.name ASC`, params);
        const items = rows.map((r) => {
            const currentQty = Number(r.current_qty);
            const unitPrice = Number(r.unit_price);
            const reorderLevel = Number(r.reorder_level);
            return {
                id: Number(r.id),
                locationId: Number(r.location_id),
                locationCode: String(r.location_code),
                locationName: String(r.location_name),
                floorId: r.floor_id ? Number(r.floor_id) : null,
                floorName: r.floor_name ? String(r.floor_name) : 'All Floors',
                departmentId: r.department_id ? Number(r.department_id) : null,
                departmentName: r.department_name ? String(r.department_name) : null,
                sectionId: r.section_id ? Number(r.section_id) : null,
                sectionName: r.section_name ? String(r.section_name) : null,
                sku: String(r.sku),
                name: String(r.name),
                category: String(r.category),
                brand: r.brand ? String(r.brand) : null,
                unit: String(r.unit),
                openingQty: Number(r.opening_qty),
                receivedQty: Number(r.received_qty),
                issuedQty: Number(r.issued_qty),
                adjustedQty: Number(r.adjusted_qty),
                currentQty,
                unitPrice,
                stockValue: Math.round(currentQty * unitPrice * 100) / 100,
                reorderLevel,
                isLowStock: currentQty <= reorderLevel,
                updatedAt: String(r.updated_at),
            };
        });
        const totalValue = items.reduce((sum, i) => sum + i.stockValue, 0);
        const totalQty = items.reduce((sum, i) => sum + i.currentQty, 0);
        const lowStockCount = items.filter((i) => i.isLowStock).length;
        return {
            summary: {
                totalItems: items.length,
                totalQty: Math.round(totalQty * 100) / 100,
                totalValue: Math.round(totalValue * 100) / 100,
                lowStockCount,
            },
            items,
        };
    }
    static async createStockItem(user, input, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('stock.manage') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('You do not have permission to add stock items.');
        }
        const allowedLocs = await allowedLocationIds(user);
        const locationId = input.locationId ?? user.locationId;
        if (!locationId)
            throw ApiError.badRequest('Location is required for stock item.');
        assertValidLocationAccess(allowedLocs, locationId);
        await assertHeadStockPlace(user, {});
        const id = await transaction((conn) => this.insertStockItem(conn, user, { locationId, floorId: input.floorId ?? null }, input));
        await recordAudit({
            actorId: user.id,
            action: 'mall.stock.create',
            entityType: 'stock_item',
            entityId: id,
            after: input,
            ip: ip,
        });
        broadcastEvent('mall:updated', { module: 'stock', locationId });
        return { id };
    }
    /** Adds one item with its opening movement, inside the caller's transaction. */
    static async insertStockItem(conn, user, place, item) {
        const [res] = await conn.query(`INSERT INTO stock_items
         (location_id, floor_id, department_id, section_id, sku, name, category, brand, unit, opening_qty, current_qty, unit_price, reorder_level, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            place.locationId,
            place.floorId ?? null,
            place.departmentId ?? null,
            place.sectionId ?? null,
            item.sku.trim().toUpperCase(),
            item.name.trim(),
            item.category.trim(),
            item.brand?.trim() || null,
            item.unit?.trim() || 'pcs',
            item.openingQty,
            item.openingQty,
            item.unitPrice,
            item.reorderLevel ?? 5,
            user.id,
        ]);
        if (item.openingQty > 0) {
            await conn.query(`INSERT INTO stock_movements (item_id, location_id, movement_type, quantity, unit_price, balance_after, notes, created_by)
         VALUES (?, ?, 'opening', ?, ?, ?, 'Initial opening stock', ?)`, [res.insertId, place.locationId, item.openingQty, item.unitPrice, item.openingQty, user.id]);
        }
        return Number(res.insertId);
    }
    /** Categories already in use, for the person to pick from. */
    static async listStockCategories(user) {
        if (isEmployeeOnlyUser(user))
            throw ApiError.forbidden('Stock management is restricted to authorized staff and administrators.');
        const scope = locationScopeSql(await allowedLocationIds(user), 'location_id');
        const own = await headStockSql(user);
        const rows = await query(`SELECT DISTINCT category FROM stock_items WHERE is_active = 1 ${scope.clause}${own.clause} ORDER BY category`, [...scope.params, ...own.params]);
        return rows.map((r) => r.category);
    }
    /** Floor, department and section must each belong to the store, and to each other. */
    static async assertStockPlace(place) {
        const wrong = (path, message) => ApiError.badRequest(message, [{ path, message }]);
        const { locationId, floorId, departmentId, sectionId } = place;
        if (!(await queryOne('SELECT id FROM locations WHERE id = ? AND is_active = 1', [locationId])))
            throw wrong('locationId', 'Choose an active store.');
        if (floorId && !(await queryOne('SELECT id FROM mall_floors WHERE id = ? AND location_id = ? AND is_active = 1', [floorId, locationId]))) {
            throw wrong('floorId', 'This floor does not belong to the chosen store.');
        }
        if (departmentId) {
            const department = await queryOne('SELECT floor_id FROM departments WHERE id = ? AND location_id = ? AND is_active = 1', [departmentId, locationId]);
            if (!department)
                throw wrong('departmentId', 'This department does not belong to the chosen store.');
            if (floorId && department.floor_id && Number(department.floor_id) !== floorId
                && !(await queryOne('SELECT id FROM mall_sections WHERE department_id = ? AND floor_id = ? AND is_active = 1 LIMIT 1', [departmentId, floorId]))) {
                throw wrong('departmentId', 'This department is not on the chosen floor.');
            }
        }
        if (sectionId) {
            const section = await queryOne(`SELECT s.floor_id, s.department_id FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.id = ? AND COALESCE(s.location_id, f.location_id) = ? AND s.is_active = 1`, [sectionId, locationId]);
            if (!section)
                throw wrong('sectionId', 'This section does not belong to the chosen store.');
            if (floorId && Number(section.floor_id) !== floorId)
                throw wrong('sectionId', 'This section is not on the chosen floor.');
            if (departmentId && Number(section.department_id) !== departmentId)
                throw wrong('sectionId', 'This section is not in the chosen department.');
        }
    }
    /** Adds many items to one place: either every row is saved or none is. */
    static async createStockItems(user, place, items, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('stock.manage') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('You do not have permission to add stock items.');
        }
        assertValidLocationAccess(await allowedLocationIds(user), place.locationId);
        await this.assertStockPlace(place);
        await assertHeadStockPlace(user, place);
        const refuse = (details) => ApiError.conflict(details.length === 1 ? details[0].message : `${details.length} SKUs are duplicates. Nothing was saved.`, details);
        const skus = items.map((i) => i.sku.trim().toUpperCase());
        const repeated = skus.flatMap((sku, i) => {
            const first = skus.indexOf(sku);
            return first === i ? [] : [{ path: `items.${i}.sku`, message: `SKU ${sku} is already in row ${first + 1}.` }];
        });
        if (repeated.length > 0)
            throw refuse(repeated);
        const existingIn = async (conn) => {
            const [rows] = await conn.query('SELECT sku, name, is_active FROM stock_items WHERE location_id = ? AND sku IN (?)', [place.locationId, skus]);
            const known = new Map(rows.map((r) => [String(r.sku).toUpperCase(), r]));
            return skus.flatMap((sku, i) => {
                const item = known.get(sku);
                return item ? [{ path: `items.${i}.sku`, message: `SKU ${sku} already exists in this store (${item.name}${item.is_active ? '' : ', inactive'}).` }] : [];
            });
        };
        let ids;
        try {
            ids = await transaction(async (conn) => {
                const taken = await existingIn(conn);
                if (taken.length > 0)
                    throw refuse(taken);
                const created = [];
                for (const item of items)
                    created.push(await this.insertStockItem(conn, user, place, item));
                return created;
            });
        }
        catch (error) {
            // Someone else saved the same SKU at the same moment, or two SKUs differ only by an accent.
            if (error.code === 'ER_DUP_ENTRY')
                throw ApiError.conflict('One of these SKUs was just added to this store. Nothing was saved. Try again to see which one.');
            throw error;
        }
        for (const [i, id] of ids.entries()) {
            await recordAudit({ actorId: user.id, action: 'mall.stock.create', entityType: 'stock_item', entityId: id, after: { ...place, ...items[i] }, ip });
        }
        broadcastEvent('mall:updated', { module: 'stock', locationId: place.locationId });
        return { ids, created: ids.length };
    }
    static async recordStockMovement(user, itemId, input, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('stock.manage') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('You do not have permission to adjust stock.');
        }
        if (input.quantity === 0)
            throw ApiError.badRequest('Quantity must be non-zero.');
        if (input.movementType !== 'adjustment' && input.quantity < 0) {
            throw ApiError.badRequest('Quantity must be positive for received or issued movements.');
        }
        const allowedLocs = await allowedLocationIds(user);
        const result = await transaction(async (conn) => {
            const [rows] = await conn.query('SELECT * FROM stock_items WHERE id = ? FOR UPDATE', [itemId]);
            if (rows.length === 0)
                throw ApiError.notFound('Stock item not found.');
            const item = rows[0];
            assertValidLocationAccess(allowedLocs, Number(item.location_id));
            const own = await headStockSql(user);
            if (own.clause) {
                const [mine] = await conn.query(`SELECT id FROM stock_items WHERE id = ?${own.clause}`, [itemId, ...own.params]);
                if (mine.length === 0)
                    throw ApiError.forbidden('This item belongs to another section or department.');
            }
            const current = Number(item.current_qty);
            let nextQty = current;
            let received = Number(item.received_qty);
            let issued = Number(item.issued_qty);
            let adjusted = Number(item.adjusted_qty);
            if (input.movementType === 'received') {
                nextQty += input.quantity;
                received += input.quantity;
            }
            else if (input.movementType === 'issued') {
                if (current < input.quantity) {
                    throw ApiError.badRequest(`Insufficient stock: current quantity is ${current}, cannot issue ${input.quantity}.`);
                }
                nextQty -= input.quantity;
                issued += input.quantity;
            }
            else {
                nextQty += input.quantity;
                if (nextQty < 0) {
                    throw ApiError.badRequest('Adjustment would result in negative stock balance.');
                }
                adjusted += input.quantity;
            }
            const unitPrice = input.unitPrice !== undefined ? input.unitPrice : Number(item.unit_price);
            await conn.query(`UPDATE stock_items
         SET received_qty = ?, issued_qty = ?, adjusted_qty = ?, current_qty = ?, unit_price = ?
         WHERE id = ?`, [received, issued, adjusted, nextQty, unitPrice, itemId]);
            await conn.query(`INSERT INTO stock_movements (item_id, location_id, movement_type, quantity, unit_price, balance_after, reference_no, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [itemId, item.location_id, input.movementType, input.quantity, unitPrice, nextQty, input.referenceNo?.trim() || null, input.notes?.trim() || null, user.id]);
            return { currentQty: nextQty, locationId: Number(item.location_id) };
        });
        await recordAudit({
            actorId: user.id,
            action: 'mall.stock.movement',
            entityType: 'stock_item',
            entityId: itemId,
            after: input,
            ip: ip,
        });
        broadcastEvent('mall:updated', { module: 'stock', locationId: result.locationId });
        return { ok: true, currentQty: result.currentQty };
    }
    static async listStockMovements(user, filters) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Stock movements are restricted to authorized staff.');
        }
        const allowedLocs = await allowedLocationIds(user);
        const own = await headStockSql(user, 'i.');
        const clauses = [`1=1${own.clause}`];
        const params = [...own.params];
        const locScope = locationScopeSql(allowedLocs, 'm.location_id');
        if (locScope.clause) {
            clauses.push(locScope.clause.replace(/^\s*AND\s+/i, ''));
            params.push(...locScope.params);
        }
        if (filters.itemId) {
            clauses.push('m.item_id = ?');
            params.push(filters.itemId);
        }
        if (filters.locationId) {
            assertValidLocationAccess(allowedLocs, filters.locationId);
            clauses.push('m.location_id = ?');
            params.push(filters.locationId);
        }
        const rows = await query(`SELECT m.*, i.sku, i.name AS item_name, l.code AS location_code, e.full_name AS created_by_name
       FROM stock_movements m
       JOIN stock_items i ON i.id = m.item_id
       JOIN locations l ON l.id = m.location_id
       LEFT JOIN employees e ON e.id = m.created_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY m.created_at DESC
       LIMIT 150`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            itemId: Number(r.item_id),
            sku: String(r.sku),
            itemName: String(r.item_name),
            locationCode: String(r.location_code),
            movementType: String(r.movement_type),
            quantity: Number(r.quantity),
            unitPrice: Number(r.unit_price),
            balanceAfter: Number(r.balance_after),
            referenceNo: r.reference_no ? String(r.reference_no) : null,
            notes: r.notes ? String(r.notes) : null,
            createdByName: r.created_by_name ? String(r.created_by_name) : null,
            createdAt: String(r.created_at),
        }));
    }
    // ----------------------------------------------------------- Sales Management
    static async listSales(user, filters) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Sales administration is restricted to authorized staff and administrators.');
        }
        if (!canSeeSales(user))
            throw ApiError.forbidden('You do not have permission to view store sales.');
        const allowedLocs = await allowedLocationIds(user);
        const clauses = ['1=1'];
        const params = [];
        const locScope = locationScopeSql(allowedLocs, 's.location_id');
        if (locScope.clause) {
            clauses.push(locScope.clause.replace(/^\s*AND\s+/i, ''));
            params.push(...locScope.params);
        }
        if (filters.fromDate) {
            clauses.push('s.sale_date >= ?');
            params.push(filters.fromDate);
        }
        if (filters.toDate) {
            clauses.push('s.sale_date <= ?');
            params.push(filters.toDate);
        }
        if (filters.locationId) {
            assertValidLocationAccess(allowedLocs, filters.locationId);
            clauses.push('s.location_id = ?');
            params.push(filters.locationId);
        }
        if (filters.floorId) {
            clauses.push('s.floor_id = ?');
            params.push(filters.floorId);
        }
        if (filters.paymentMethod) {
            clauses.push('s.payment_method = ?');
            params.push(filters.paymentMethod);
        }
        if (filters.search?.trim()) {
            const term = `%${filters.search.trim()}%`;
            clauses.push('(s.bill_number LIKE ? OR s.customer_name LIKE ? OR s.customer_phone LIKE ?)');
            params.push(term, term, term);
        }
        const rows = await query(`SELECT s.*, l.code AS location_code, l.name AS location_name, mf.name AS floor_name, e.full_name AS entered_by_name
       FROM sales_entries s
       JOIN locations l ON l.id = s.location_id
       LEFT JOIN mall_floors mf ON mf.id = s.floor_id
       LEFT JOIN employees e ON e.id = s.entered_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY s.sale_date DESC, s.created_at DESC
       LIMIT 300`, params);
        const entries = rows.map((r) => ({
            id: Number(r.id),
            locationId: Number(r.location_id),
            locationCode: String(r.location_code),
            locationName: String(r.location_name),
            floorId: r.floor_id ? Number(r.floor_id) : null,
            floorName: r.floor_name ? String(r.floor_name) : 'All Floors',
            billNumber: String(r.bill_number),
            saleDate: String(r.sale_date).slice(0, 10),
            saleDateFormatted: formatDateDDMMYYYY(String(r.sale_date).slice(0, 10)),
            customerName: r.customer_name ? String(r.customer_name) : null,
            customerPhone: r.customer_phone ? String(r.customer_phone) : null,
            paymentMethod: String(r.payment_method),
            amount: Number(r.amount),
            discountAmount: Number(r.discount_amount),
            netAmount: Number(r.net_amount),
            itemsCount: Number(r.items_count),
            notes: r.notes ? String(r.notes) : null,
            enteredByName: r.entered_by_name ? String(r.entered_by_name) : null,
            createdAt: String(r.created_at),
        }));
        const totalAmount = entries.reduce((sum, e) => sum + e.amount, 0);
        const totalDiscount = entries.reduce((sum, e) => sum + e.discountAmount, 0);
        const totalNetAmount = entries.reduce((sum, e) => sum + e.netAmount, 0);
        const totalItems = entries.reduce((sum, e) => sum + e.itemsCount, 0);
        return {
            summary: {
                billCount: entries.length,
                totalAmount: Math.round(totalAmount * 100) / 100,
                totalDiscount: Math.round(totalDiscount * 100) / 100,
                totalNetAmount: Math.round(totalNetAmount * 100) / 100,
                totalItems,
            },
            entries,
        };
    }
    static async createSale(user, input, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('sales.manage') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('You do not have permission to record sales.');
        }
        const allowedLocs = await allowedLocationIds(user);
        const locationId = input.locationId ?? user.locationId;
        if (!locationId)
            throw ApiError.badRequest('Location is required.');
        assertValidLocationAccess(allowedLocs, locationId);
        const discount = Math.max(0, input.discountAmount ?? 0);
        if (discount > input.amount)
            throw ApiError.badRequest('Discount cannot exceed gross amount.');
        const netAmount = Math.round((input.amount - discount) * 100) / 100;
        const saleDate = input.saleDate && /^\d{4}-\d{2}-\d{2}$/.test(input.saleDate) ? input.saleDate : today();
        try {
            const res = await execute(`INSERT INTO sales_entries
           (location_id, floor_id, bill_number, sale_date, customer_name, customer_phone, payment_method, amount, discount_amount, net_amount, items_count, notes, entered_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                locationId,
                input.floorId ?? null,
                input.billNumber.trim().toUpperCase(),
                saleDate,
                input.customerName?.trim() || null,
                input.customerPhone?.trim() || null,
                input.paymentMethod,
                input.amount,
                discount,
                netAmount,
                input.itemsCount ?? 1,
                input.notes?.trim() || null,
                user.id,
            ]);
            await recordAudit({
                actorId: user.id,
                action: 'mall.sales.create',
                entityType: 'sales_entry',
                entityId: res.insertId,
                after: { ...input, netAmount, saleDate },
                ip: ip,
            });
            broadcastEvent('mall:updated', { module: 'sales', locationId, saleDate });
            return { id: res.insertId, netAmount };
        }
        catch (error) {
            if (error?.code === 'ER_DUP_ENTRY') {
                throw ApiError.conflict(`Bill number ${input.billNumber.trim().toUpperCase()} already exists for this location.`);
            }
            throw error;
        }
    }
    // ------------------------------------------------ Consolidated Mall Reports
    static async generateReportData(user, params) {
        if (params.fromDate > params.toDate) {
            throw ApiError.badRequest('From Date cannot be later than To Date.');
        }
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Organization-wide reports are restricted to authorized administrators and managers.');
        }
        if (isUnitHead(user) && (['stock', 'stock_vs_sales'].includes(params.reportType) || (params.reportType === 'sales' && !canSeeSales(user)))) {
            throw ApiError.forbidden('This report covers the whole store. Use the Dept. Stock reports for your own section or department.');
        }
        const allowedLocs = await allowedLocationIds(user);
        if (params.locationId)
            assertValidLocationAccess(allowedLocs, params.locationId);
        const empIds = await visibleEmployeeIds(user, 'employees');
        const empScope = idsFilterSql(empIds, 'e.id');
        const locScope = locationScopeSql(allowedLocs, 'location_id');
        if (params.reportType === 'employee') {
            const clauses = ["e.status <> 'deleted'", empScope.clause.replace(/^\s*AND\s+/i, '') || '1=1'];
            const qParams = [...empScope.params];
            if (params.locationId) {
                clauses.push('e.location_id = ?');
                qParams.push(params.locationId);
            }
            if (params.floorId) {
                clauses.push('e.floor_id = ?');
                qParams.push(params.floorId);
            }
            const rows = await query(`SELECT e.id, e.employee_code, e.full_name, e.mobile, l.code AS location_code,
                mf.name AS floor_name, ms.name AS section_name, dg.title AS designation_title, e.status, e.joining_date
         FROM employees e
         LEFT JOIN locations l ON l.id = e.location_id
         LEFT JOIN mall_floors mf ON mf.id = e.floor_id
         LEFT JOIN mall_sections ms ON ms.id = e.section_id
         LEFT JOIN designations dg ON dg.id = e.designation_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY e.full_name ASC`, qParams);
            return {
                title: 'Employee Master Report',
                columns: ['Employee ID', 'Name', 'Phone', 'Location', 'Floor', 'Section', 'Designation', 'Status', 'Joining Date'],
                rows: rows.map((r) => [
                    String(r.employee_code),
                    String(r.full_name),
                    String(r.mobile ?? '—'),
                    String(r.location_code ?? '—'),
                    String(r.floor_name ?? 'Unassigned'),
                    String(r.section_name ?? 'General'),
                    String(r.designation_title ?? 'Staff'),
                    String(r.status),
                    r.joining_date ? formatDateDDMMYYYY(String(r.joining_date).slice(0, 10)) : '—',
                ]),
            };
        }
        if (params.reportType === 'attendance') {
            const empClauses = ["e.status = 'active'", empScope.clause.replace(/^\s*AND\s+/i, '') || '1=1'];
            const empParams = [...empScope.params];
            if (params.locationId) {
                empClauses.push('e.location_id = ?');
                empParams.push(params.locationId);
            }
            if (params.floorId) {
                empClauses.push('e.floor_id = ?');
                empParams.push(params.floorId);
            }
            if (params.sectionId) {
                empClauses.push('e.section_id = ?');
                empParams.push(params.sectionId);
            }
            const activeEmps = await query(`SELECT e.id, e.employee_code, e.full_name, mf.name AS floor_name, ms.name AS section_name, dg.title AS designation_title
         FROM employees e
         LEFT JOIN mall_floors mf ON mf.id = e.floor_id
         LEFT JOIN mall_sections ms ON ms.id = e.section_id
         LEFT JOIN designations dg ON dg.id = e.designation_id
         WHERE ${empClauses.join(' AND ')}
         ORDER BY e.full_name ASC`, empParams);
            const attRows = await query(`SELECT employee_id, DATE_FORMAT(work_date, '%Y-%m-%d') AS work_date, status
         FROM attendance
         WHERE work_date >= ? AND work_date <= ?`, [params.fromDate, params.toDate]);
            const attMap = new Map();
            for (const a of attRows) {
                attMap.set(`${Number(a.employee_id)}|${String(a.work_date).slice(0, 10)}`, String(a.status));
            }
            const formatAtt = (raw) => raw === 'present' || raw === 'half_day' ? 'Present' : raw === 'absent' ? 'Absent' : 'Not Marked';
            const singleDate = params.fromDate === params.toDate;
            if (singleDate) {
                const rows = activeEmps.map((e, idx) => [
                    String(idx + 1),
                    String(e.employee_code),
                    String(e.full_name),
                    String(e.floor_name ?? 'Unassigned'),
                    String(e.section_name ?? 'General'),
                    String(e.designation_title ?? 'Staff'),
                    formatAtt(attMap.get(`${Number(e.id)}|${params.fromDate}`)),
                ]);
                return {
                    title: 'BSC TEXTILES – ATTENDANCE REPORT',
                    columns: ['Sl. No.', 'Employee ID', 'Employee Name', 'Floor', 'Section', 'Designation', 'Attendance'],
                    rows,
                };
            }
            const totalDays = Math.min(31, daysBetween(params.fromDate, params.toDate) + 1);
            const rows = [];
            let sl = 1;
            for (let dIdx = 0; dIdx < totalDays; dIdx++) {
                const dStr = addDays(params.fromDate, dIdx);
                const dFormatted = formatDateDDMMYYYY(dStr);
                for (const e of activeEmps) {
                    rows.push([
                        String(sl++),
                        dFormatted,
                        String(e.employee_code),
                        String(e.full_name),
                        String(e.floor_name ?? 'Unassigned'),
                        String(e.section_name ?? 'General'),
                        String(e.designation_title ?? 'Staff'),
                        formatAtt(attMap.get(`${Number(e.id)}|${dStr}`)),
                    ]);
                }
            }
            return {
                title: 'BSC TEXTILES – ATTENDANCE REPORT',
                columns: ['Sl. No.', 'Date', 'Employee ID', 'Employee Name', 'Floor', 'Section', 'Designation', 'Attendance'],
                rows,
            };
        }
        if (params.reportType === 'stock_vs_sales') {
            const stock = await MallOperationsService.listStockItems(user, {
                locationId: params.locationId,
                floorId: params.floorId,
            });
            const sales = await MallOperationsService.listSales(user, {
                fromDate: params.fromDate,
                toDate: params.toDate,
                locationId: params.locationId,
                floorId: params.floorId,
            });
            const rangeDays = Math.max(1, daysBetween(params.fromDate, params.toDate) + 1);
            const bucket = new Map();
            for (const s of stock.items) {
                const key = s.floorName;
                const cur = bucket.get(key) ?? { floor: s.floorName, stockQty: 0, stockVal: 0, salesQty: 0, salesVal: 0 };
                cur.stockQty += s.currentQty;
                cur.stockVal += s.stockValue;
                bucket.set(key, cur);
            }
            for (const sa of sales.entries) {
                const key = sa.floorName;
                const cur = bucket.get(key) ?? { floor: sa.floorName, stockQty: 0, stockVal: 0, salesQty: 0, salesVal: 0 };
                cur.salesQty += sa.itemsCount;
                cur.salesVal += sa.netAmount;
                bucket.set(key, cur);
            }
            return {
                title: 'Stock vs Sales Report',
                columns: ['Floor', 'Stock Quantity', 'Stock Value', 'Sales Quantity', 'Sales Value', 'Cover Days'],
                rows: [...bucket.values()].map((b) => {
                    const dailySalesRate = b.salesQty / rangeDays;
                    const coverDays = dailySalesRate > 0 ? (b.stockQty / dailySalesRate).toFixed(1) : '—';
                    return [
                        b.floor,
                        String(Math.round(b.stockQty * 100) / 100),
                        b.stockVal.toFixed(2),
                        String(b.salesQty),
                        b.salesVal.toFixed(2),
                        coverDays,
                    ];
                }),
            };
        }
        if (params.reportType === 'checklist') {
            const reports = await MallOperationsService.listSavedReports(user, {
                fromDate: params.fromDate,
                toDate: params.toDate,
                locationId: params.locationId,
                floorId: params.floorId,
            });
            return {
                title: 'Daily Floor Audit Checklist Report',
                columns: ['Audit Date', 'Location', 'Floor', 'Shift SOP', 'Manager', 'Total Tasks', 'Compliant', 'Need Action', 'N/A', 'Score (%)'],
                rows: reports.map((r) => [
                    r.auditDateFormatted,
                    r.locationName,
                    r.floorName,
                    r.shift === 'morning' ? 'Morning Opening SOP' : 'Night Closing SOP',
                    r.managerName ?? '—',
                    String(r.totalTasks),
                    String(r.compliantCount),
                    String(r.needActionCount),
                    String(r.naCount),
                    `${r.complianceScore}%`,
                ]),
            };
        }
        if (params.reportType === 'stock') {
            const stock = await MallOperationsService.listStockItems(user, {
                locationId: params.locationId,
                floorId: params.floorId,
            });
            return {
                title: 'Stock Inventory & Valuation Report',
                columns: ['SKU', 'Item Name', 'Category', 'Location', 'Floor', 'Opening', 'Received', 'Issued', 'Adjusted', 'Current Stock', 'Unit Price', 'Stock Value'],
                rows: stock.items.map((i) => [
                    i.sku,
                    i.name,
                    i.category,
                    i.locationCode,
                    i.floorName,
                    String(i.openingQty),
                    String(i.receivedQty),
                    String(i.issuedQty),
                    String(i.adjustedQty),
                    `${i.currentQty} ${i.unit}`,
                    i.unitPrice.toFixed(2),
                    i.stockValue.toFixed(2),
                ]),
            };
        }
        // sales
        const sales = await MallOperationsService.listSales(user, {
            fromDate: params.fromDate,
            toDate: params.toDate,
            locationId: params.locationId,
            floorId: params.floorId,
        });
        return {
            title: 'Sales Transaction Report',
            columns: ['Date', 'Bill Number', 'Location', 'Floor', 'Customer', 'Payment', 'Items', 'Gross Amount', 'Discount', 'Net Amount', 'Entered By'],
            rows: sales.entries.map((s) => [
                s.saleDateFormatted,
                s.billNumber,
                s.locationCode,
                s.floorName,
                s.customerName ?? 'Walk-in',
                s.paymentMethod.toUpperCase(),
                String(s.itemsCount),
                s.amount.toFixed(2),
                s.discountAmount.toFixed(2),
                s.netAmount.toFixed(2),
                s.enteredByName ?? '—',
            ]),
        };
    }
    static async exportReport(user, params, format) {
        const data = await MallOperationsService.generateReportData(user, params);
        const stamp = `${params.fromDate}_to_${params.toDate}`;
        const baseName = `BSC-${params.reportType}-report-${stamp}`;
        if (format === 'csv') {
            const lines = [data.columns.map(csvCell).join(','), ...data.rows.map((row) => row.map(csvCell).join(','))];
            return {
                buffer: Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8'),
                mime: 'text/csv; charset=utf-8',
                filename: `${baseName}.csv`,
            };
        }
        if (format === 'excel') {
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet(data.title.slice(0, 31));
            ws.addRow([`BSC Textiles — ${data.title}`]);
            ws.addRow([`Period: ${formatDateDDMMYYYY(params.fromDate)} to ${formatDateDDMMYYYY(params.toDate)} · Generated: ${formatDateDDMMYYYY(today())} ${formatTime24(new Date())}`]);
            ws.addRow([]);
            const headerRow = ws.addRow(data.columns);
            headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14452F' } };
            for (const row of data.rows)
                ws.addRow(row);
            ws.columns.forEach((col) => { col.width = 18; });
            const arrayBuf = await wb.xlsx.writeBuffer();
            return {
                buffer: Buffer.from(arrayBuf),
                mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                filename: `${baseName}.xlsx`,
            };
        }
        // PDF
        const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true });
        const chunks = [];
        doc.on('data', (c) => chunks.push(c));
        const finished = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
        doc.fontSize(15).fillColor('#14452F').text(`BSC Textiles — ${data.title}`);
        doc.fontSize(9).fillColor('#475569').text(`Period: ${formatDateDDMMYYYY(params.fromDate)} to ${formatDateDDMMYYYY(params.toDate)}   |   Records: ${data.rows.length}   |   Generated: ${formatDateDDMMYYYY(today())} ${formatTime24(new Date())}`);
        doc.moveDown(0.8);
        const colWidth = Math.floor((doc.page.width - 64) / Math.max(1, data.columns.length));
        const drawRow = (cells, isHeader = false) => {
            const y = doc.y;
            if (y > doc.page.height - 50) {
                doc.addPage({ size: 'A4', layout: 'landscape', margin: 32 });
            }
            const rowY = doc.y;
            if (isHeader) {
                doc.rect(32, rowY - 2, doc.page.width - 64, 18).fill('#14452F');
                doc.fillColor('#FFFFFF').fontSize(7.5).font('Helvetica-Bold');
            }
            else {
                doc.fillColor('#1E293B').fontSize(7.5).font('Helvetica');
            }
            cells.forEach((cell, idx) => {
                doc.text(String(cell ?? '').slice(0, 28), 34 + idx * colWidth, rowY + 2, {
                    width: colWidth - 4,
                    ellipsis: true,
                    lineBreak: false,
                });
            });
            doc.y = rowY + 18;
        };
        drawRow(data.columns, true);
        if (data.rows.length === 0) {
            doc.moveDown(0.5).fontSize(9).fillColor('#64748B').text('No matching records found for the selected period and filters.');
        }
        else {
            for (const row of data.rows.slice(0, 500)) {
                drawRow(row, false);
            }
        }
        doc.end();
        const buffer = await finished;
        return {
            buffer,
            mime: 'application/pdf',
            filename: `${baseName}.pdf`,
        };
    }
    static async sampleExcelTemplate(type) {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet(type === 'stock' ? 'Stock_Template' : 'Sales_Template');
        if (type === 'stock') {
            ws.addRow(['SKU', 'Name', 'Category', 'Brand', 'Unit', 'OpeningQty', 'UnitPrice', 'ReorderLevel']);
            ws.addRow(['BSC-SR-101', 'Kanjivaram Silk Saree', 'Sarees & Ethnic', 'BSC Signature', 'pcs', 20, 4500, 5]);
        }
        else {
            ws.addRow(['Date', 'BillNumber', 'Brand', 'PaymentMethod', 'ItemsCount', 'Amount', 'DiscountAmount', 'CustomerName', 'CustomerPhone']);
            ws.addRow([today(), 'INV-2026-1001', 'BSC Signature', 'upi', 2, 5000, 250, 'Walk-in Customer', '']);
        }
        ws.getRow(1).font = { bold: true };
        const buf = await wb.xlsx.writeBuffer();
        return { buffer: Buffer.from(buf), filename: `BSC-${type}-import-template.xlsx` };
    }
    static async importExcel(user, type, buffer, filename, locationId, ip) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('You do not have permission to import Excel data.');
        }
        const perm = type === 'stock' ? 'stock.manage' : 'sales.manage';
        if (!user.permissions.includes(perm) && !user.permissions.includes('*') && user.roleSlug !== 'super_admin') {
            throw ApiError.forbidden(`Missing permission: ${perm}`);
        }
        const allowedLocs = await allowedLocationIds(user);
        const targetLocId = locationId ?? user.locationId;
        if (!targetLocId)
            throw ApiError.badRequest('Location is required for import.');
        assertValidLocationAccess(allowedLocs, targetLocId);
        const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
        const dupBatch = await queryOne('SELECT id FROM import_batches WHERE import_type = ? AND file_hash = ?', [type, fileHash]);
        if (dupBatch) {
            throw ApiError.conflict('This exact Excel file has already been imported.');
        }
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buffer);
        const ws = wb.worksheets[0];
        if (!ws || ws.rowCount < 2) {
            throw ApiError.badRequest('Excel file is empty or missing data rows.');
        }
        const headerRow = ws.getRow(1).values;
        const headers = headerRow.map((h) => String(h ?? '').trim().toLowerCase());
        const colIndex = (name) => headers.indexOf(name.toLowerCase());
        let totalRows = 0;
        let importedRows = 0;
        let duplicateRows = 0;
        let failedRows = 0;
        const errors = [];
        for (let r = 2; r <= ws.rowCount; r++) {
            const row = ws.getRow(r);
            const vals = row.values;
            if (!vals || vals.every((v) => v === null || v === undefined || String(v).trim() === ''))
                continue;
            totalRows++;
            try {
                if (type === 'stock') {
                    const sku = String(vals[colIndex('sku')] ?? '').trim().toUpperCase();
                    const name = String(vals[colIndex('name')] ?? '').trim();
                    const category = String(vals[colIndex('category')] ?? 'General').trim();
                    const brand = String(vals[colIndex('brand')] ?? '').trim() || null;
                    const unit = String(vals[colIndex('unit')] ?? 'pcs').trim() || 'pcs';
                    const qty = Number(vals[colIndex('openingqty')] ?? 0);
                    const price = Number(vals[colIndex('unitprice')] ?? 0);
                    const reorder = Number(vals[colIndex('reorderlevel')] ?? 5);
                    if (!sku || !name)
                        throw new Error('SKU and Name are required.');
                    if (Number.isNaN(qty) || qty < 0 || Number.isNaN(price) || price < 0) {
                        throw new Error('Invalid quantity or unit price.');
                    }
                    const exists = await queryOne('SELECT id FROM stock_items WHERE location_id = ? AND sku = ?', [targetLocId, sku]);
                    if (exists) {
                        duplicateRows++;
                        errors.push({ row: r, message: `Duplicate SKU ${sku}` });
                        continue;
                    }
                    await execute(`INSERT INTO stock_items (location_id, sku, name, category, brand, unit, opening_qty, current_qty, unit_price, entry_date, reorder_level, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [targetLocId, sku, name, category, brand, unit, qty, qty, price, today(), Number.isNaN(reorder) ? 5 : reorder, user.id]);
                    importedRows++;
                }
                else {
                    const rawDate = vals[colIndex('date')];
                    const saleDate = rawDate instanceof Date
                        ? rawDate.toISOString().slice(0, 10)
                        : String(rawDate ?? today()).trim().slice(0, 10);
                    const billNumber = String(vals[colIndex('billnumber')] ?? '').trim().toUpperCase();
                    const brand = String(vals[colIndex('brand')] ?? '').trim() || null;
                    const paymentRaw = String(vals[colIndex('paymentmethod')] ?? 'cash').trim().toLowerCase();
                    const paymentMethod = ['cash', 'card', 'upi', 'credit', 'mixed'].includes(paymentRaw) ? paymentRaw : 'cash';
                    const itemsCount = Math.max(1, Number(vals[colIndex('itemscount')] ?? 1) || 1);
                    const amount = Number(vals[colIndex('amount')] ?? 0);
                    const discount = Math.max(0, Number(vals[colIndex('discountamount')] ?? 0) || 0);
                    const customerName = String(vals[colIndex('customername')] ?? '').trim() || null;
                    const customerPhone = String(vals[colIndex('customerphone')] ?? '').trim() || null;
                    if (!billNumber || !/^\d{4}-\d{2}-\d{2}$/.test(saleDate)) {
                        throw new Error('Valid Date (YYYY-MM-DD) and BillNumber are required.');
                    }
                    if (Number.isNaN(amount) || amount <= 0 || discount > amount) {
                        throw new Error('Invalid Amount or Discount.');
                    }
                    const exists = await queryOne('SELECT id FROM sales_entries WHERE location_id = ? AND bill_number = ?', [targetLocId, billNumber]);
                    if (exists) {
                        duplicateRows++;
                        errors.push({ row: r, message: `Duplicate BillNumber ${billNumber}` });
                        continue;
                    }
                    const net = Math.round((amount - discount) * 100) / 100;
                    await execute(`INSERT INTO sales_entries (location_id, bill_number, brand, sale_date, customer_name, customer_phone, payment_method, amount, discount_amount, net_amount, items_count, entered_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [targetLocId, billNumber, brand, saleDate, customerName, customerPhone, paymentMethod, amount, discount, net, itemsCount, user.id]);
                    importedRows++;
                }
            }
            catch (err) {
                failedRows++;
                errors.push({ row: r, message: err.message });
            }
        }
        await execute(`INSERT INTO import_batches (import_type, filename, file_hash, total_rows, imported_rows, failed_rows, duplicate_rows, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [type, filename.slice(0, 250), fileHash, totalRows, importedRows, failedRows, duplicateRows, user.id]);
        await recordAudit({
            actorId: user.id,
            action: `mall.${type}.excel_import`,
            entityType: 'import_batch',
            after: { filename, totalRows, importedRows, failedRows, duplicateRows },
            ip,
        });
        broadcastEvent('mall:updated', { module: type, locationId: targetLocId });
        return { totalRows, importedRows, failedRows, duplicateRows, errors: errors.slice(0, 50) };
    }
    // --------------------------------------------------- Employee Data Import
    static async employeeImportTemplate() {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Employee_Import_Template');
        ws.addRow([
            'EmployeeCode',
            'FullName',
            'Email',
            'Mobile',
            'Role',
            'Department',
            'Designation',
            'Location',
            'Floor',
            'Section',
            'JoiningDate',
            'EmploymentType',
            'Status',
        ]);
        ws.addRow([
            'EMP-DVG-2001',
            'Ananya Rao',
            'ananya.rao@bsctextiles.in',
            '9876543210',
            'employee',
            'Sales & Floor',
            'Sales Executive',
            'DAV',
            'GF',
            'SAREES',
            today(),
            'full_time',
            'active',
        ]);
        ws.getRow(1).font = { bold: true };
        ws.columns.forEach((c) => { c.width = 20; });
        const buf = await wb.xlsx.writeBuffer();
        return { buffer: Buffer.from(buf), filename: 'BSC-employee-import-template.xlsx' };
    }
    static async employeeImportCsvTemplate() {
        const headers = [
            'EmployeeCode',
            'FullName',
            'Email',
            'Mobile',
            'Role',
            'Department',
            'Designation',
            'Location',
            'Floor',
            'Section',
            'JoiningDate',
            'EmploymentType',
            'Status',
        ];
        const sample1 = [
            'EMP-DVG-2001',
            'Ananya Rao',
            'ananya.rao@bsctextiles.in',
            '9876543210',
            'employee',
            'Sales & Floor',
            'Sales Executive',
            'DAV',
            'GF',
            'SAREES',
            today(),
            'full_time',
            'active',
        ];
        const sample2 = [
            'EMP-DVG-2002',
            'Kiran Kumar',
            'kiran.kumar@bsctextiles.in',
            '9876543211',
            'employee',
            'Billing & Packing',
            'Cashier',
            'DAV',
            'GF',
            'BILLING',
            today(),
            'full_time',
            'active',
        ];
        const csv = [headers, sample1, sample2].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
        return { buffer: Buffer.from(csv, 'utf-8'), filename: 'BSC-employee-import-template.csv' };
    }
    static async listEmployeeImportBatches(user) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Employee import history is restricted to administrators.');
        }
        const rows = await query(`SELECT b.*, e.full_name AS imported_by_name
       FROM import_batches b
       LEFT JOIN employees e ON e.id = b.created_by
       WHERE b.import_type = 'employee'
       ORDER BY b.created_at DESC
       LIMIT 50`);
        return rows.map((r) => {
            let errors = [];
            if (typeof r.error_details_json === 'string' && r.error_details_json) {
                try {
                    const parsed = JSON.parse(r.error_details_json);
                    if (Array.isArray(parsed))
                        errors = parsed;
                }
                catch {
                    errors = [];
                }
            }
            return {
                id: Number(r.id),
                filename: String(r.filename),
                totalRows: Number(r.total_rows),
                importedRows: Number(r.imported_rows),
                failedRows: Number(r.failed_rows),
                duplicateRows: Number(r.duplicate_rows),
                importedByName: r.imported_by_name ? String(r.imported_by_name) : null,
                createdAt: String(r.created_at),
                errors,
            };
        });
    }
    static async deleteEmployeeImportBatch(user, batchId, ip) {
        const canManage = user.roleSlug === 'super_admin' ||
            user.permissions.includes('*') ||
            user.permissions.includes('employees.manage') ||
            (user.roleLevel ?? 0) >= 60;
        if (isEmployeeOnlyUser(user) || !canManage) {
            throw ApiError.forbidden('You do not have permission to delete import batches.');
        }
        const existing = await queryOne("SELECT id, filename FROM import_batches WHERE id = ? AND import_type = 'employee'", [batchId]);
        if (!existing)
            throw ApiError.notFound('Import batch not found.');
        await execute('DELETE FROM import_batches WHERE id = ?', [batchId]);
        await recordAudit({
            actorId: user.id,
            action: 'mall.employee.import_batch_delete',
            entityType: 'import_batch',
            entityId: batchId,
            before: existing,
            ip,
        });
        return { ok: true };
    }
    static async previewEmployeesExcel(user, buffer, filename) {
        const canManage = user.roleSlug === 'super_admin' ||
            user.permissions.includes('*') ||
            user.permissions.includes('employees.manage') ||
            (user.roleLevel ?? 0) >= 60;
        if (isEmployeeOnlyUser(user) || !canManage) {
            throw ApiError.forbidden('You do not have permission to preview employee imports.');
        }
        const wb = new ExcelJS.Workbook();
        const lowerName = filename.toLowerCase();
        if (lowerName.endsWith('.xls') && !lowerName.endsWith('.xlsx')) {
            throw ApiError.badRequest('Legacy .xls format is not supported. Please save as .xlsx or .csv.');
        }
        try {
            if (lowerName.endsWith('.csv')) {
                const { Readable } = await import('node:stream');
                await wb.csv.read(Readable.from(buffer));
            }
            else {
                await wb.xlsx.load(buffer);
            }
        }
        catch {
            throw ApiError.badRequest('Unable to read the uploaded file. Please upload a valid .xlsx or .csv file.');
        }
        const ws = wb.worksheets[0];
        if (!ws || ws.rowCount < 2) {
            throw ApiError.badRequest('Uploaded file is empty or missing data rows.');
        }
        const extractCellText = (v) => {
            if (v === null || v === undefined)
                return '';
            if (v instanceof Date)
                return v.toISOString().slice(0, 10);
            if (typeof v === 'object') {
                const obj = v;
                if (Array.isArray(obj.richText)) {
                    return obj.richText.map((rt) => String(rt.text ?? '')).join('').trim();
                }
                if (obj.result !== undefined)
                    return extractCellText(obj.result);
                if (obj.text !== undefined)
                    return String(obj.text).trim();
            }
            return String(v).trim();
        };
        const normalizeHeader = (h) => extractCellText(h).toLowerCase().replace(/[^a-z0-9]/g, '');
        const codeAliases = ['employeecode', 'empcode', 'empid', 'employeeid', 'employeeno', 'empno', 'staffcode', 'staffid', 'code', 'id'];
        const nameAliases = ['fullname', 'name', 'employeename', 'empname', 'staffname', 'employeefullname', 'workername'];
        let headerRowNum = 1;
        let headers = [];
        let rawHeaders = [];
        const maxScan = Math.min(ws.rowCount, 10);
        for (let r = 1; r <= maxScan; r++) {
            const rowVals = ws.getRow(r).values;
            const normalized = rowVals.map(normalizeHeader);
            if (codeAliases.some((a) => normalized.includes(a)) && nameAliases.some((a) => normalized.includes(a))) {
                headerRowNum = r;
                headers = normalized;
                rawHeaders = rowVals.map(extractCellText).filter(Boolean);
                break;
            }
        }
        if (headers.length === 0) {
            const rowVals = ws.getRow(1).values;
            headers = rowVals.map(normalizeHeader);
            rawHeaders = rowVals.map(extractCellText).filter(Boolean);
        }
        const findCol = (...aliases) => {
            for (const a of aliases) {
                const idx = headers.indexOf(a.toLowerCase().replace(/[^a-z0-9]/g, ''));
                if (idx !== -1)
                    return idx;
            }
            return -1;
        };
        let totalRows = 0;
        let validRows = 0;
        let failedRows = 0;
        const errors = [];
        for (let r = headerRowNum + 1; r <= ws.rowCount; r++) {
            const vals = ws.getRow(r).values;
            if (!vals || vals.every((v) => extractCellText(v) === ''))
                continue;
            totalRows++;
            const getVal = (...aliases) => {
                const idx = findCol(...aliases);
                return idx === -1 ? '' : extractCellText(vals[idx]);
            };
            const employeeCode = getVal(...codeAliases).toUpperCase();
            const fullName = getVal(...nameAliases);
            if (!employeeCode && !fullName) {
                failedRows++;
                errors.push({ row: r, message: 'Missing both EmployeeCode and FullName.' });
            }
            else if (!employeeCode) {
                failedRows++;
                errors.push({ row: r, message: `Missing EmployeeCode for "${fullName}".` });
            }
            else if (!fullName) {
                failedRows++;
                errors.push({ row: r, message: `Missing FullName for code "${employeeCode}".` });
            }
            else {
                validRows++;
            }
        }
        return {
            filename,
            headerRow: headerRowNum,
            detectedHeaders: rawHeaders,
            totalRows,
            validRows,
            failedRows,
            errors: errors.slice(0, 200),
        };
    }
    static async importEmployeesExcel(user, buffer, filename, defaultLocationId, ip) {
        const canManage = user.roleSlug === 'super_admin' ||
            user.permissions.includes('*') ||
            user.permissions.includes('employees.manage') ||
            (user.roleLevel ?? 0) >= 60;
        if (isEmployeeOnlyUser(user) || !canManage) {
            throw ApiError.forbidden('You do not have permission to import employee data.');
        }
        const allowedLocs = await allowedLocationIds(user);
        if (defaultLocationId)
            assertValidLocationAccess(allowedLocs, defaultLocationId);
        const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
        const wb = new ExcelJS.Workbook();
        const lowerName = filename.toLowerCase();
        if (lowerName.endsWith('.xls') && !lowerName.endsWith('.xlsx')) {
            throw ApiError.badRequest('Legacy .xls format is not supported. Please save as .xlsx or .csv.');
        }
        try {
            if (lowerName.endsWith('.csv')) {
                const { Readable } = await import('node:stream');
                await wb.csv.read(Readable.from(buffer));
            }
            else {
                await wb.xlsx.load(buffer);
            }
        }
        catch {
            throw ApiError.badRequest('Unable to read the uploaded file. Please upload a valid .xlsx or .csv file.');
        }
        const ws = wb.worksheets[0];
        if (!ws || ws.rowCount < 2) {
            throw ApiError.badRequest('Uploaded file is empty or missing data rows.');
        }
        const extractCellText = (v) => {
            if (v === null || v === undefined)
                return '';
            if (v instanceof Date)
                return v.toISOString().slice(0, 10);
            if (typeof v === 'object') {
                const obj = v;
                if (Array.isArray(obj.richText)) {
                    return obj.richText.map((rt) => String(rt.text ?? '')).join('').trim();
                }
                if (obj.result !== undefined)
                    return extractCellText(obj.result);
                if (obj.text !== undefined)
                    return String(obj.text).trim();
            }
            return String(v).trim();
        };
        const normalizeHeader = (h) => extractCellText(h).toLowerCase().replace(/[^a-z0-9]/g, '');
        const codeAliases = ['employeecode', 'empcode', 'empid', 'employeeid', 'employeeno', 'empno', 'staffcode', 'staffid', 'code', 'id'];
        const nameAliases = ['fullname', 'name', 'employeename', 'empname', 'staffname', 'employeefullname', 'workername'];
        let headerRowNum = 1;
        let headers = [];
        const maxScan = Math.min(ws.rowCount, 10);
        for (let r = 1; r <= maxScan; r++) {
            const rowVals = ws.getRow(r).values;
            const normalized = rowVals.map(normalizeHeader);
            const hasCode = codeAliases.some((a) => normalized.includes(a));
            const hasName = nameAliases.some((a) => normalized.includes(a));
            if (hasCode && hasName) {
                headerRowNum = r;
                headers = normalized;
                break;
            }
        }
        if (headers.length === 0) {
            headers = ws.getRow(1).values.map(normalizeHeader);
        }
        const findCol = (...aliases) => {
            for (const a of aliases) {
                const idx = headers.indexOf(a.toLowerCase().replace(/[^a-z0-9]/g, ''));
                if (idx !== -1)
                    return idx;
            }
            return -1;
        };
        const [locRows, floorRows, secRows, deptRows, desigRows, roleRows] = await Promise.all([
            query('SELECT id, code, name FROM locations'),
            query('SELECT id, location_id, code, name FROM mall_floors'),
            query('SELECT id, location_id, floor_id, code, name FROM mall_sections'),
            query('SELECT id, name, code FROM departments'),
            query('SELECT id, title, code FROM designations'),
            query('SELECT id, slug, name FROM roles'),
        ]);
        const defaultRole = roleRows.find((r) => r.slug === 'employee') ?? roleRows[0];
        const defaultPwdHash = await hashPassword('Workforce@2026');
        let totalRows = 0;
        let createdCount = 0;
        let updatedCount = 0;
        let failedRows = 0;
        const errors = [];
        for (let r = headerRowNum + 1; r <= ws.rowCount; r++) {
            const vals = ws.getRow(r).values;
            if (!vals || vals.every((v) => extractCellText(v) === ''))
                continue;
            totalRows++;
            try {
                const getVal = (...aliases) => {
                    const idx = findCol(...aliases);
                    if (idx === -1)
                        return '';
                    return extractCellText(vals[idx]);
                };
                const employeeCode = getVal(...codeAliases).toUpperCase();
                const fullName = getVal(...nameAliases);
                const rawEmail = getVal('email', 'emailaddress').toLowerCase();
                const mobile = getVal('mobile', 'phone', 'phonenumber').replace(/\D/g, '').slice(-10);
                const roleKey = getVal('role', 'roleslug');
                const deptName = getVal('department', 'dept');
                const desigName = getVal('designation', 'title');
                const locKey = getVal('location', 'store', 'locationcode');
                const floorKey = getVal('floor', 'floorcode');
                const secKey = getVal('section', 'sectioncode');
                const genderRaw = getVal('gender').toLowerCase();
                const gender = ['male', 'female', 'other'].includes(genderRaw) ? genderRaw : null;
                const shiftCode = getVal('shift', 'shiftcode').toUpperCase() || null;
                const joiningRaw = getVal('joiningdate', 'doj');
                const joiningDate = /^\d{4}-\d{2}-\d{2}$/.test(joiningRaw) ? joiningRaw : today();
                const employmentType = getVal('employmenttype', 'type') || 'full_time';
                const statusRaw = (getVal('status') || 'active').toLowerCase();
                const status = statusRaw === 'inactive' ? 'inactive' : 'active';
                if (!employeeCode || !fullName) {
                    throw new Error('EmployeeCode and FullName are required.');
                }
                const email = rawEmail || `${employeeCode.toLowerCase().replace(/[^a-z0-9]/g, '')}@bsctextiles.in`;
                const matchedLoc = locRows.find((l) => l.code.toLowerCase() === locKey.toLowerCase() || l.name.toLowerCase() === locKey.toLowerCase());
                const locationId = matchedLoc?.id ?? defaultLocationId ?? user.locationId ?? null;
                if (locationId)
                    assertValidLocationAccess(allowedLocs, locationId);
                const matchedFloor = floorRows.find((f) => (f.location_id === null || Number(f.location_id) === Number(locationId)) &&
                    (f.code.toLowerCase() === floorKey.toLowerCase() || f.name.toLowerCase() === floorKey.toLowerCase())) ?? floorRows.find((f) => f.code.toLowerCase() === floorKey.toLowerCase() || f.name.toLowerCase() === floorKey.toLowerCase());
                let matchedSection = secRows.find((s) => (s.location_id === null || Number(s.location_id) === Number(locationId)) &&
                    (s.code.toLowerCase() === secKey.toLowerCase() || s.name.toLowerCase() === secKey.toLowerCase())) ?? secRows.find((s) => s.code.toLowerCase() === secKey.toLowerCase() || s.name.toLowerCase() === secKey.toLowerCase());
                const matchedRole = roleRows.find((rl) => rl.slug.toLowerCase() === roleKey.toLowerCase() || rl.name.toLowerCase() === roleKey.toLowerCase()) ?? defaultRole;
                let departmentId = null;
                if (deptName) {
                    let dept = deptRows.find((d) => d.name.toLowerCase() === deptName.toLowerCase());
                    if (!dept) {
                        const baseCode = deptName.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 16) || 'GEN';
                        const usedCodes = new Set(deptRows.map((d) => d.code.toUpperCase()));
                        let code = baseCode;
                        let suffix = 1;
                        while (usedCodes.has(code)) {
                            code = `${baseCode.slice(0, 14)}${suffix++}`;
                        }
                        const ins = await execute('INSERT INTO departments (name, code) VALUES (?, ?)', [
                            deptName.slice(0, 120),
                            code,
                        ]);
                        dept = { id: ins.insertId, name: deptName, code };
                        deptRows.push(dept);
                    }
                    departmentId = dept.id;
                }
                let designationId = null;
                if (desigName) {
                    let desig = desigRows.find((d) => d.title.toLowerCase() === desigName.toLowerCase());
                    if (!desig) {
                        const baseCode = desigName.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 16) || 'DESIG';
                        const usedCodes = new Set(desigRows.map((d) => d.code.toUpperCase()));
                        let code = baseCode;
                        let suffix = 1;
                        while (usedCodes.has(code)) {
                            code = `${baseCode.slice(0, 14)}${suffix++}`;
                        }
                        const ins = await execute('INSERT INTO designations (title, code, department_id, level) VALUES (?, ?, ?, 1)', [
                            desigName.slice(0, 120),
                            code,
                            departmentId,
                        ]);
                        desig = { id: ins.insertId, title: desigName, code };
                        desigRows.push(desig);
                    }
                    designationId = desig.id;
                }
                if (secKey && !matchedSection) {
                    const baseCode = secKey.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 14) || 'SEC';
                    const locPrefix = matchedLoc?.code ? `${matchedLoc.code.toUpperCase()}-` : '';
                    const usedCodes = new Set(secRows.map((s) => s.code.toUpperCase()));
                    let code = `${locPrefix}${baseCode}`.slice(0, 20);
                    let suffix = 1;
                    while (usedCodes.has(code)) {
                        code = `${locPrefix}${baseCode}`.slice(0, 18) + suffix++;
                    }
                    const ins = await execute('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, is_active) VALUES (?, ?, ?, ?, ?, 1)', [locationId, matchedFloor?.id ?? null, departmentId, secKey.slice(0, 120), code]);
                    matchedSection = { id: ins.insertId, location_id: locationId, floor_id: matchedFloor?.id ?? null, code, name: secKey };
                    secRows.push(matchedSection);
                }
                const existing = await queryOne('SELECT id FROM employees WHERE employee_code = ? OR email = ? LIMIT 1', [employeeCode, email]);
                if (existing) {
                    await execute(`UPDATE employees
             SET full_name = ?, mobile = COALESCE(NULLIF(?, ''), mobile),
                 department_id = COALESCE(?, department_id),
                 designation_id = COALESCE(?, designation_id),
                 location_id = COALESCE(?, location_id),
                 floor_id = COALESCE(?, floor_id),
                 section_id = COALESCE(?, section_id),
                 gender = COALESCE(?, gender),
                 shift_code = COALESCE(?, shift_code),
                 employment_type = ?, status = ?
             WHERE id = ?`, [
                        fullName,
                        mobile,
                        departmentId,
                        designationId,
                        locationId,
                        matchedFloor?.id ?? null,
                        matchedSection?.id ?? null,
                        gender,
                        shiftCode,
                        employmentType,
                        status,
                        existing.id,
                    ]);
                    updatedCount++;
                }
                else {
                    await execute(`INSERT INTO employees
               (employee_code, full_name, email, mobile, password_hash, role_id, department_id, designation_id, location_id, floor_id, section_id, gender, shift_code, employment_type, status, joining_date, app_access)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`, [
                        employeeCode,
                        fullName,
                        email,
                        mobile || null,
                        defaultPwdHash,
                        matchedRole.id,
                        departmentId,
                        designationId,
                        locationId,
                        matchedFloor?.id ?? null,
                        matchedSection?.id ?? null,
                        gender,
                        shiftCode,
                        employmentType,
                        status,
                        joiningDate,
                    ]);
                    createdCount++;
                }
            }
            catch (err) {
                failedRows++;
                errors.push({ row: r, message: err.message });
            }
        }
        const importedRows = createdCount + updatedCount;
        const errorJson = errors.length > 0 ? JSON.stringify(errors.slice(0, 200)) : null;
        await execute(`INSERT INTO import_batches (import_type, filename, file_hash, total_rows, imported_rows, failed_rows, duplicate_rows, error_details_json, created_by)
       VALUES ('employee', ?, ?, ?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE total_rows = VALUES(total_rows), imported_rows = VALUES(imported_rows), failed_rows = VALUES(failed_rows), error_details_json = VALUES(error_details_json)`, [filename.slice(0, 250), fileHash, totalRows, importedRows, failedRows, errorJson, user.id]);
        await recordAudit({
            actorId: user.id,
            action: 'mall.employee.excel_import',
            entityType: 'employee',
            after: { filename, totalRows, createdCount, updatedCount, failedRows },
            ip,
        });
        broadcastEvent('mall:updated', { module: 'employees' });
        broadcastEvent('employees:updated', { importedRows });
        broadcastEvent('departments:updated', { importedRows });
        return {
            totalRows,
            importedRows,
            createdCount,
            updatedCount,
            failedRows,
            errors: errors.slice(0, 50),
        };
    }
}
//# sourceMappingURL=MallOperationsService.js.map