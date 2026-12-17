import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { hashPassword } from '../lib/crypto.js';
import { addDays, daysBetween, formatDateDDMMYYYY, formatTime24, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, idsFilterSql, visibleEmployeeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
export const SOP_DEPARTMENTS = [
    'Ambience & Utilities',
    'Billing & Packing',
    'General Operations',
    'Stock Management',
];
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
    static async getOverview(user) {
        const opDate = today();
        const empOnly = isEmployeeOnlyUser(user);
        const empIds = empOnly ? [user.id] : await visibleEmployeeIds(user, 'employees');
        const empScope = idsFilterSql(empIds, 'e.id');
        const allowedLocs = await allowedLocationIds(user);
        const locScope = locationScopeSql(allowedLocs, 'location_id');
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
        const attScope = idsFilterSql(empIds, 'a.employee_id');
        const attRow = await queryOne(`SELECT
         SUM(CASE WHEN a.status IN ('present','half_day') THEN 1 ELSE 0 END) AS present_cnt,
         SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_cnt
       FROM attendance a
       JOIN employees e ON e.id = a.employee_id
       WHERE a.work_date = ? AND e.status = 'active' ${attScope.clause}`, [opDate, ...attScope.params]);
        let todaySales = 0;
        let todaySalesBills = 0;
        let todayStockValue = 0;
        let lowStockCount = 0;
        if (!empOnly) {
            const salesRow = await queryOne(`SELECT COALESCE(SUM(net_amount), 0) AS total_net, COUNT(*) AS bill_cnt
         FROM sales_entries
         WHERE sale_date = ? ${locScope.clause}`, [opDate, ...locScope.params]);
            todaySales = Number(salesRow?.total_net ?? 0);
            todaySalesBills = Number(salesRow?.bill_cnt ?? 0);
            const stockRow = await queryOne(`SELECT COALESCE(SUM(current_qty * unit_price), 0) AS total_val,
                SUM(CASE WHEN current_qty <= reorder_level THEN 1 ELSE 0 END) AS low_cnt
         FROM stock_items
         WHERE is_active = 1 ${locScope.clause}`, locScope.params);
            todayStockValue = Number(stockRow?.total_val ?? 0);
            lowStockCount = Number(stockRow?.low_cnt ?? 0);
        }
        const checklistRow = await queryOne(`SELECT COUNT(*) AS report_cnt, AVG(compliance_score) AS avg_score,
              SUM(total_tasks) AS total_tasks_sum,
              SUM(compliant_count + need_action_count + na_count) AS answered_sum
       FROM floor_audit_reports
       WHERE audit_date = ? ${locScope.clause}`, [opDate, ...locScope.params]);
        const floorCountRow = await queryOne('SELECT COUNT(*) AS cnt FROM mall_floors WHERE is_active = 1');
        const latestInspection = await queryOne(`SELECT r.id, r.shift, r.compliance_score, r.submitted_at, f.name AS floor_name, m.full_name AS manager_name
       FROM floor_audit_reports r
       JOIN mall_floors f ON f.id = r.floor_id
       LEFT JOIN employees m ON m.id = r.manager_id
       WHERE 1=1 ${locScope.clause.replace(/\blocation_id\b/g, 'r.location_id')}
       ORDER BY r.audit_date DESC, r.submitted_at DESC LIMIT 1`, locScope.params);
        const activeEmpCount = Number(activeEmpRow?.cnt ?? 0);
        const presentToday = Number(attRow?.present_cnt ?? 0);
        const absentToday = Number(attRow?.absent_cnt ?? 0);
        const notMarkedToday = Math.max(0, activeEmpCount - presentToday - absentToday);
        const totalT = Number(checklistRow?.total_tasks_sum ?? 0);
        const answeredT = Number(checklistRow?.answered_sum ?? 0);
        const checklistCompletionPercent = totalT > 0 ? Math.round((answeredT / totalT) * 1000) / 10 : 0;
        return {
            operationalDate: opDate,
            operationalDateFormatted: formatDateDDMMYYYY(opDate),
            isEmployeeOnly: empOnly,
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
       WHERE f.is_active = 1 ${locFilter}
       ORDER BY f.sort_order ASC, f.name ASC`, allowedLocs ?? []);
        const sections = await query(`SELECT s.id, s.floor_id, f.name AS floor_name, s.department_id, d.name AS department_name,
              s.name, s.code, s.is_active
       FROM mall_sections s
       LEFT JOIN mall_floors f ON f.id = s.floor_id
       LEFT JOIN departments d ON d.id = s.department_id
       WHERE s.is_active = 1
       ORDER BY s.name ASC`);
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
                floorId: r.floor_id ? Number(r.floor_id) : null,
                floorName: r.floor_name ? String(r.floor_name) : null,
                departmentId: r.department_id ? Number(r.department_id) : null,
                departmentName: r.department_name ? String(r.department_name) : null,
                name: String(r.name),
                code: String(r.code),
                isActive: Boolean(r.is_active),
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
        const res = await execute('INSERT INTO mall_floors (location_id, name, code, sort_order) VALUES (?, ?, ?, ?)', [input.locationId ?? null, input.name.trim(), input.code.trim().toUpperCase(), input.sortOrder ?? 1]);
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
        const res = await execute('INSERT INTO mall_sections (floor_id, department_id, name, code) VALUES (?, ?, ?, ?)', [input.floorId ?? null, input.departmentId ?? null, input.name.trim(), input.code.trim().toUpperCase()]);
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
    // --------------------------------------------------- Daily Attendance Register
    static async getAttendanceRegister(user, filters) {
        const workDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
        const empOnly = isEmployeeOnlyUser(user);
        const empIds = empOnly ? [user.id] : await visibleEmployeeIds(user, 'attendance');
        const scope = idsFilterSql(empIds, 'e.id');
        const clauses = ["e.status = 'active'", scope.clause.replace(/^\s*AND\s+/i, '') || '1=1'];
        const params = [...scope.params];
        if (filters.locationId && !empOnly) {
            clauses.push('e.location_id = ?');
            params.push(filters.locationId);
        }
        if (filters.floorId && !empOnly) {
            clauses.push('e.floor_id = ?');
            params.push(filters.floorId);
        }
        if (filters.sectionId && !empOnly) {
            clauses.push('e.section_id = ?');
            params.push(filters.sectionId);
        }
        if (filters.designationId && !empOnly) {
            clauses.push('e.designation_id = ?');
            params.push(filters.designationId);
        }
        if (filters.search?.trim()) {
            const term = `%${filters.search.trim()}%`;
            clauses.push('(e.full_name LIKE ? OR e.employee_code LIKE ? OR CAST(e.id AS CHAR) LIKE ?)');
            params.push(term, term, term);
        }
        const rows = await query(`SELECT e.id AS employee_id, e.employee_code, e.full_name, e.mobile,
              e.location_id, l.code AS location_code, l.name AS location_name,
              e.floor_id, mf.name AS floor_name,
              e.section_id, ms.name AS section_name,
              e.designation_id, dg.title AS designation_title,
              a.status AS attendance_status, a.notes AS attendance_notes,
              a.check_in_at, a.check_out_at, a.updated_at AS marked_at
       FROM employees e
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN mall_floors mf ON mf.id = e.floor_id
       LEFT JOIN mall_sections ms ON ms.id = e.section_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ?
       WHERE ${clauses.join(' AND ')}
       ORDER BY e.full_name ASC`, [workDate, ...params]);
        let presentCount = 0;
        let absentCount = 0;
        let notMarkedCount = 0;
        const records = rows.map((r, idx) => {
            const rawStatus = r.attendance_status ? String(r.attendance_status) : null;
            const status = rawStatus === 'present' || rawStatus === 'half_day'
                ? 'present'
                : rawStatus === 'absent'
                    ? 'absent'
                    : 'not_marked';
            if (status === 'present')
                presentCount++;
            else if (status === 'absent')
                absentCount++;
            else
                notMarkedCount++;
            return {
                sl: idx + 1,
                employeeId: Number(r.employee_id),
                employeeCode: String(r.employee_code),
                fullName: String(r.full_name),
                locationId: r.location_id ? Number(r.location_id) : null,
                locationCode: r.location_code ? String(r.location_code) : null,
                locationName: r.location_name ? String(r.location_name) : null,
                floorId: r.floor_id ? Number(r.floor_id) : null,
                floorName: r.floor_name ? String(r.floor_name) : 'Unassigned',
                sectionId: r.section_id ? Number(r.section_id) : null,
                sectionName: r.section_name ? String(r.section_name) : 'General',
                designationId: r.designation_id ? Number(r.designation_id) : null,
                designationTitle: r.designation_title ? String(r.designation_title) : 'Staff',
                status,
                rawStatus,
                notes: r.attendance_notes ? String(r.attendance_notes) : null,
                markedAt: r.marked_at ? String(r.marked_at) : null,
            };
        });
        const canEdit = !empOnly &&
            (user.permissions.includes('attendance.manage') ||
                user.permissions.includes('employees.manage') ||
                user.roleSlug === 'super_admin' ||
                (user.roleLevel ?? 0) >= 50);
        return {
            date: workDate,
            dateFormatted: formatDateDDMMYYYY(workDate),
            canEdit,
            summary: {
                total: records.length,
                presentCount,
                absentCount,
                notMarkedCount,
            },
            records,
        };
    }
    static async saveAttendanceRegister(user, input, ip) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Employees are not authorized to edit the attendance register.');
        }
        const canEdit = user.permissions.includes('attendance.manage') ||
            user.permissions.includes('employees.manage') ||
            user.roleSlug === 'super_admin' ||
            (user.roleLevel ?? 0) >= 50;
        if (!canEdit) {
            throw ApiError.forbidden('You do not have permission to update attendance.');
        }
        const visibleIds = await visibleEmployeeIds(user, 'attendance');
        for (const entry of input.entries) {
            if (visibleIds !== null && !visibleIds.includes(entry.employeeId)) {
                throw ApiError.forbidden(`Employee ${entry.employeeId} is outside your permitted scope.`);
            }
        }
        await transaction(async (conn) => {
            for (const entry of input.entries) {
                await conn.query(`INSERT INTO attendance (employee_id, work_date, status, source, notes, marked_by)
           VALUES (?, ?, ?, 'register', ?, ?)
           ON DUPLICATE KEY UPDATE
             status = VALUES(status),
             source = 'register',
             notes = COALESCE(VALUES(notes), notes),
             marked_by = VALUES(marked_by)`, [entry.employeeId, input.date, entry.status, entry.notes ?? null, user.id]);
            }
        });
        await recordAudit({
            actorId: user.id,
            action: 'mall.attendance.register_save',
            entityType: 'attendance',
            after: { date: input.date, count: input.entries.length },
            ip: ip,
        });
        broadcastEvent('mall:updated', { module: 'attendance', date: input.date });
        return { ok: true, saved: input.entries.length, date: input.date };
    }
    // ------------------------------------------------ Daily Floor Audit Checklist
    static async listSopTasks(user, filters) {
        const clauses = ['1=1'];
        const params = [];
        if (!filters.includeInactive) {
            clauses.push('t.is_active = 1');
        }
        if (filters.shift) {
            clauses.push('t.shift = ?');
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
        const rows = await query(`SELECT t.*, f.name AS floor_name
       FROM sop_tasks t
       LEFT JOIN mall_floors f ON f.id = t.floor_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY t.shift ASC, t.sort_order ASC, t.id ASC`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            title: String(r.title),
            description: r.description ? String(r.description) : '',
            department: String(r.department),
            shift: String(r.shift),
            floorId: r.floor_id ? Number(r.floor_id) : null,
            floorName: r.floor_name ? String(r.floor_name) : 'All Floors',
            sortOrder: Number(r.sort_order),
            isActive: Boolean(r.is_active),
        }));
    }
    static async createSopTask(user, input, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('checklist.manage') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('Only authorized administrators or managers can add SOP tasks.');
        }
        const res = await execute(`INSERT INTO sop_tasks (title, description, department, shift, floor_id, sort_order, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
            input.title.trim(),
            input.description?.trim() ?? null,
            input.department,
            input.shift,
            input.floorId ?? null,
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
    static async updateSopTask(user, taskId, input, ip) {
        if (isEmployeeOnlyUser(user) || (!user.permissions.includes('checklist.manage') && user.roleSlug !== 'super_admin')) {
            throw ApiError.forbidden('Only authorized administrators or managers can update SOP tasks.');
        }
        const existing = await queryOne('SELECT * FROM sop_tasks WHERE id = ?', [taskId]);
        if (!existing)
            throw ApiError.notFound('SOP task not found.');
        await execute(`UPDATE sop_tasks
       SET title = ?, description = ?, department = ?, shift = ?, floor_id = ?, sort_order = ?, is_active = ?
       WHERE id = ?`, [
            input.title !== undefined ? input.title.trim() : existing.title,
            input.description !== undefined ? input.description : existing.description,
            input.department ?? existing.department,
            input.shift ?? existing.shift,
            input.floorId !== undefined ? input.floorId : existing.floor_id,
            input.sortOrder ?? existing.sort_order,
            input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active,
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
        return { ok: true };
    }
    static async getChecklist(user, params) {
        const auditDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : today();
        const shift = params.shift === 'night' ? 'night' : 'morning';
        const empOnly = isEmployeeOnlyUser(user);
        const allowedLocs = await allowedLocationIds(user);
        let locationId = params.locationId ?? user.locationId ?? null;
        if (empOnly) {
            locationId = user.locationId ?? null;
        }
        else if (locationId) {
            assertValidLocationAccess(allowedLocs, locationId);
        }
        let floorId = params.floorId;
        if (!floorId) {
            if (empOnly && user.id) {
                const me = await queryOne('SELECT floor_id FROM employees WHERE id = ?', [user.id]);
                if (me?.floor_id)
                    floorId = Number(me.floor_id);
            }
            if (!floorId) {
                const firstFloor = await queryOne('SELECT id FROM mall_floors WHERE is_active = 1 ORDER BY sort_order ASC, id ASC LIMIT 1');
                floorId = firstFloor ? Number(firstFloor.id) : 1;
            }
        }
        const floor = await queryOne('SELECT id, name, code FROM mall_floors WHERE id = ?', [floorId]);
        if (!floor)
            throw ApiError.notFound('Selected floor not found.');
        const existingReport = await queryOne(`SELECT r.*, m.full_name AS manager_name, sb.full_name AS submitted_by_name
       FROM floor_audit_reports r
       LEFT JOIN employees m ON m.id = r.manager_id
       LEFT JOIN employees sb ON sb.id = r.submitted_by
       WHERE r.audit_date = ? AND r.floor_id = ? AND r.shift = ?
         AND ((? IS NULL AND r.location_id IS NULL) OR r.location_id = ?)
       LIMIT 1`, [auditDate, floorId, shift, locationId, locationId]);
        const activeTasks = await query(`SELECT * FROM sop_tasks
       WHERE is_active = 1 AND (shift = ? OR shift = 'both') AND (floor_id IS NULL OR floor_id = ?)
       ORDER BY sort_order ASC, id ASC`, [shift, floorId]);
        const savedItemsMap = new Map();
        if (existingReport) {
            const savedRows = await query(`SELECT i.*, resp.full_name AS responsible_name
         FROM floor_audit_items i
         LEFT JOIN employees resp ON resp.id = i.responsible_employee_id
         WHERE i.report_id = ?
         ORDER BY i.sort_order_snapshot ASC, i.id ASC`, [existingReport.id]);
            for (const row of savedRows) {
                if (row.sop_task_id)
                    savedItemsMap.set(Number(row.sop_task_id), row);
            }
        }
        const tasks = activeTasks.map((t, index) => {
            const saved = savedItemsMap.get(Number(t.id));
            return {
                sl: index + 1,
                sopTaskId: Number(t.id),
                title: String(t.title),
                description: t.description ? String(t.description) : '',
                department: String(t.department),
                shift,
                sortOrder: Number(t.sort_order),
                status: (saved ? String(saved.status) : 'unanswered'),
                notes: saved?.notes ? String(saved.notes) : '',
                actionStatus: saved?.action_status ? String(saved.action_status) : 'open',
                responsibleEmployeeId: saved?.responsible_employee_id ? Number(saved.responsible_employee_id) : null,
                responsibleName: saved?.responsible_name ? String(saved.responsible_name) : null,
            };
        });
        const totalTasks = tasks.length;
        const compliantCount = tasks.filter((t) => t.status === 'compliant').length;
        const needActionCount = tasks.filter((t) => t.status === 'need_action').length;
        const naCount = tasks.filter((t) => t.status === 'na').length;
        const applicable = Math.max(0, totalTasks - naCount);
        const complianceScore = applicable > 0 ? Math.round((compliantCount / applicable) * 10000) / 100 : 0;
        return {
            auditDate,
            auditDateFormatted: formatDateDDMMYYYY(auditDate),
            shift,
            locationId,
            floor: { id: Number(floor.id), name: floor.name, code: floor.code },
            reportId: existingReport ? Number(existingReport.id) : null,
            managerId: existingReport?.manager_id ? Number(existingReport.manager_id) : user.id,
            managerName: existingReport?.manager_name ? String(existingReport.manager_name) : user.fullName,
            submittedAt: existingReport?.submitted_at ? String(existingReport.submitted_at) : null,
            submittedByName: existingReport?.submitted_by_name ? String(existingReport.submitted_by_name) : null,
            stats: {
                totalTasks,
                compliantCount,
                needActionCount,
                naCount,
                applicableTasks: applicable,
                complianceScore,
            },
            tasks,
        };
    }
    static async saveChecklist(user, input, ip) {
        const empOnly = isEmployeeOnlyUser(user);
        const allowedLocs = await allowedLocationIds(user);
        const locationId = empOnly ? (user.locationId ?? null) : (input.locationId ?? user.locationId ?? null);
        if (locationId)
            assertValidLocationAccess(allowedLocs, locationId);
        const floor = await queryOne('SELECT id, name FROM mall_floors WHERE id = ?', [input.floorId]);
        if (!floor)
            throw ApiError.notFound('Floor not found.');
        const taskIds = input.items.map((i) => i.sopTaskId);
        if (taskIds.length === 0)
            throw ApiError.badRequest('Checklist must contain at least one task.');
        for (const item of input.items) {
            if (item.status === 'need_action' && (!item.notes || !item.notes.trim())) {
                throw ApiError.badRequest('Notes / explanation is mandatory for every task marked Need Action.');
            }
        }
        const sopRows = await query(`SELECT * FROM sop_tasks WHERE id IN (${taskIds.map(() => '?').join(',')})`, taskIds);
        const sopMap = new Map(sopRows.map((r) => [Number(r.id), r]));
        const totalTasks = input.items.length;
        const compliantCount = input.items.filter((i) => i.status === 'compliant').length;
        const needActionCount = input.items.filter((i) => i.status === 'need_action').length;
        const naCount = input.items.filter((i) => i.status === 'na').length;
        const applicable = Math.max(0, totalTasks - naCount);
        const complianceScore = applicable > 0 ? Math.round((compliantCount / applicable) * 10000) / 100 : 0;
        const managerId = empOnly ? user.id : (input.managerId ?? user.id);
        const reportId = await transaction(async (conn) => {
            const [existingRows] = await conn.query(`SELECT id FROM floor_audit_reports
         WHERE audit_date = ? AND floor_id = ? AND shift = ?
           AND ((? IS NULL AND location_id IS NULL) OR location_id = ?)
         LIMIT 1 FOR UPDATE`, [input.auditDate, input.floorId, input.shift, locationId, locationId]);
            let repId;
            if (existingRows.length > 0) {
                repId = Number(existingRows[0].id);
                await conn.query(`UPDATE floor_audit_reports
           SET manager_id = ?, total_tasks = ?, compliant_count = ?, need_action_count = ?,
               na_count = ?, compliance_score = ?, submitted_by = ?, submitted_at = NOW(3)
           WHERE id = ?`, [managerId, totalTasks, compliantCount, needActionCount, naCount, complianceScore, user.id, repId]);
            }
            else {
                const [ins] = await conn.query(`INSERT INTO floor_audit_reports
             (audit_date, location_id, floor_id, shift, manager_id, total_tasks, compliant_count, need_action_count, na_count, compliance_score, submitted_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [input.auditDate, locationId, input.floorId, input.shift, managerId, totalTasks, compliantCount, needActionCount, naCount, complianceScore, user.id]);
                repId = Number(ins.insertId);
            }
            for (const item of input.items) {
                const sop = sopMap.get(item.sopTaskId);
                if (!sop)
                    continue;
                await conn.query(`INSERT INTO floor_audit_items
             (report_id, sop_task_id, task_title_snapshot, task_description_snapshot, department_snapshot, sort_order_snapshot, status, notes, responsible_employee_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             task_title_snapshot = VALUES(task_title_snapshot),
             task_description_snapshot = VALUES(task_description_snapshot),
             department_snapshot = VALUES(department_snapshot),
             sort_order_snapshot = VALUES(sort_order_snapshot),
             status = VALUES(status),
             notes = VALUES(notes),
             responsible_employee_id = VALUES(responsible_employee_id)`, [
                    repId,
                    item.sopTaskId,
                    String(sop.title),
                    sop.description ? String(sop.description) : null,
                    String(sop.department),
                    Number(sop.sort_order ?? 1),
                    item.status,
                    item.notes?.trim() || null,
                    item.responsibleEmployeeId ?? (item.status === 'need_action' ? managerId : null),
                ]);
            }
            return repId;
        });
        await recordAudit({
            actorId: user.id,
            action: 'mall.checklist.submit',
            entityType: 'floor_audit_report',
            entityId: reportId,
            after: { auditDate: input.auditDate, floorId: input.floorId, shift: input.shift, complianceScore },
            ip: ip,
        });
        broadcastEvent('mall:updated', { module: 'checklist', auditDate: input.auditDate });
        return {
            reportId,
            complianceScore,
            stats: { totalTasks, compliantCount, needActionCount, naCount, applicableTasks: applicable, complianceScore },
        };
    }
    static async listSavedReports(user, filters) {
        const empOnly = isEmployeeOnlyUser(user);
        const allowedLocs = await allowedLocationIds(user);
        const clauses = ['1=1'];
        const params = [];
        if (empOnly) {
            clauses.push('r.submitted_by = ?');
            params.push(user.id);
        }
        else {
            const locScope = locationScopeSql(allowedLocs, 'r.location_id');
            if (locScope.clause) {
                clauses.push(locScope.clause.replace(/^\s*AND\s+/i, ''));
                params.push(...locScope.params);
            }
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
        if (filters.managerId && !empOnly) {
            clauses.push('r.manager_id = ?');
            params.push(filters.managerId);
        }
        if (filters.locationId && !empOnly) {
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
            submittedAt: String(r.submitted_at),
        }));
    }
    static async getSavedReportDetail(user, reportId) {
        const report = await queryOne(`SELECT r.*, f.name AS floor_name, l.name AS location_name, m.full_name AS manager_name, sb.full_name AS submitted_by_name
       FROM floor_audit_reports r
       JOIN mall_floors f ON f.id = r.floor_id
       LEFT JOIN locations l ON l.id = r.location_id
       LEFT JOIN employees m ON m.id = r.manager_id
       LEFT JOIN employees sb ON sb.id = r.submitted_by
       WHERE r.id = ?`, [reportId]);
        if (!report)
            throw ApiError.notFound('Audit report not found.');
        if (isEmployeeOnlyUser(user) && Number(report.submitted_by) !== user.id) {
            throw ApiError.forbidden('You can only view your own submitted reports.');
        }
        const allowedLocs = await allowedLocationIds(user);
        if (report.location_id && !isEmployeeOnlyUser(user)) {
            assertValidLocationAccess(allowedLocs, Number(report.location_id));
        }
        const items = await query(`SELECT i.*, resp.full_name AS responsible_name, rev.full_name AS reviewed_by_name
       FROM floor_audit_items i
       LEFT JOIN employees resp ON resp.id = i.responsible_employee_id
       LEFT JOIN employees rev ON rev.id = i.reviewed_by
       WHERE i.report_id = ?
       ORDER BY i.sort_order_snapshot ASC, i.id ASC`, [reportId]);
        return {
            report: {
                id: Number(report.id),
                auditDate: String(report.audit_date).slice(0, 10),
                auditDateFormatted: formatDateDDMMYYYY(String(report.audit_date).slice(0, 10)),
                shift: String(report.shift),
                floorName: String(report.floor_name),
                locationName: report.location_name ? String(report.location_name) : 'All Locations',
                managerName: report.manager_name ? String(report.manager_name) : null,
                submittedByName: report.submitted_by_name ? String(report.submitted_by_name) : null,
                totalTasks: Number(report.total_tasks),
                compliantCount: Number(report.compliant_count),
                needActionCount: Number(report.need_action_count),
                naCount: Number(report.na_count),
                complianceScore: Number(report.compliance_score),
                submittedAt: String(report.submitted_at),
            },
            items: items.map((i, idx) => ({
                sl: idx + 1,
                id: Number(i.id),
                sopTaskId: i.sop_task_id ? Number(i.sop_task_id) : null,
                title: String(i.task_title_snapshot),
                description: i.task_description_snapshot ? String(i.task_description_snapshot) : '',
                department: String(i.department_snapshot),
                status: String(i.status),
                notes: i.notes ? String(i.notes) : '',
                actionStatus: String(i.action_status),
                responsibleName: i.responsible_name ? String(i.responsible_name) : null,
                reviewedByName: i.reviewed_by_name ? String(i.reviewed_by_name) : null,
                reviewedAt: i.reviewed_at ? String(i.reviewed_at) : null,
            })),
        };
    }
    static async updateNeedActionItem(user, itemId, input, ip) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Employees cannot review Need Action items.');
        }
        await execute(`UPDATE floor_audit_items
       SET action_status = ?, notes = COALESCE(?, notes), reviewed_by = ?, reviewed_at = NOW(3)
       WHERE id = ?`, [input.actionStatus, input.notes?.trim() || null, user.id, itemId]);
        await recordAudit({
            actorId: user.id,
            action: 'mall.checklist.action_review',
            entityType: 'floor_audit_item',
            entityId: itemId,
            after: input,
            ip: ip,
        });
        return { ok: true };
    }
    // ----------------------------------------------------------- Stock Management
    static async listStockItems(user, filters) {
        if (isEmployeeOnlyUser(user)) {
            throw ApiError.forbidden('Stock management is restricted to authorized staff and administrators.');
        }
        const allowedLocs = await allowedLocationIds(user);
        const clauses = ['s.is_active = 1'];
        const params = [];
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
            clauses.push('(s.name LIKE ? OR s.sku LIKE ? OR s.category LIKE ?)');
            params.push(term, term, term);
        }
        const rows = await query(`SELECT s.*, l.code AS location_code, l.name AS location_name, mf.name AS floor_name
       FROM stock_items s
       JOIN locations l ON l.id = s.location_id
       LEFT JOIN mall_floors mf ON mf.id = s.floor_id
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
                sku: String(r.sku),
                name: String(r.name),
                category: String(r.category),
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
        const id = await transaction(async (conn) => {
            const [res] = await conn.query(`INSERT INTO stock_items
           (location_id, floor_id, sku, name, category, unit, opening_qty, current_qty, unit_price, reorder_level, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                locationId,
                input.floorId ?? null,
                input.sku.trim().toUpperCase(),
                input.name.trim(),
                input.category.trim(),
                input.unit?.trim() || 'pcs',
                input.openingQty,
                input.openingQty,
                input.unitPrice,
                input.reorderLevel ?? 5,
                user.id,
            ]);
            const itemId = Number(res.insertId);
            if (input.openingQty > 0) {
                await conn.query(`INSERT INTO stock_movements (item_id, location_id, movement_type, quantity, unit_price, balance_after, notes, created_by)
           VALUES (?, ?, 'opening', ?, ?, ?, 'Initial opening stock', ?)`, [itemId, locationId, input.openingQty, input.unitPrice, input.openingQty, user.id]);
            }
            return itemId;
        });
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
        const clauses = ['1=1'];
        const params = [];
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
            'EMP-SMG-2001',
            'Ananya Rao',
            'ananya.rao@bsctextiles.in',
            '9876543210',
            'employee',
            'Sales & Floor',
            'Sales Executive',
            'SHI',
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
            'EMP-SMG-2001',
            'Ananya Rao',
            'ananya.rao@bsctextiles.in',
            '9876543210',
            'employee',
            'Sales & Floor',
            'Sales Executive',
            'SHI',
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
            query('SELECT id, code, name FROM mall_floors'),
            query('SELECT id, code, name FROM mall_sections'),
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
                const matchedFloor = floorRows.find((f) => f.code.toLowerCase() === floorKey.toLowerCase() || f.name.toLowerCase() === floorKey.toLowerCase());
                const matchedSection = secRows.find((s) => s.code.toLowerCase() === secKey.toLowerCase() || s.name.toLowerCase() === secKey.toLowerCase());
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
                const existing = await queryOne('SELECT id FROM employees WHERE employee_code = ? OR email = ? LIMIT 1', [employeeCode, email]);
                if (existing) {
                    await execute(`UPDATE employees
             SET full_name = ?, mobile = COALESCE(NULLIF(?, ''), mobile),
                 department_id = COALESCE(?, department_id),
                 designation_id = COALESCE(?, designation_id),
                 location_id = COALESCE(?, location_id),
                 floor_id = COALESCE(?, floor_id),
                 section_id = COALESCE(?, section_id),
                 employment_type = ?, status = ?
             WHERE id = ?`, [
                        fullName,
                        mobile,
                        departmentId,
                        designationId,
                        locationId,
                        matchedFloor?.id ?? null,
                        matchedSection?.id ?? null,
                        employmentType,
                        status,
                        existing.id,
                    ]);
                    updatedCount++;
                }
                else {
                    await execute(`INSERT INTO employees
               (employee_code, full_name, email, mobile, password_hash, role_id, department_id, designation_id, location_id, floor_id, section_id, employment_type, status, joining_date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                        employeeCode,
                        fullName,
                        email,
                        mobile || '0000000000',
                        defaultPwdHash,
                        matchedRole.id,
                        departmentId,
                        designationId,
                        locationId,
                        matchedFloor?.id ?? null,
                        matchedSection?.id ?? null,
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