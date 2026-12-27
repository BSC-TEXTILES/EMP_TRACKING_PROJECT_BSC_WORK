import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertDepartmentAccess, assertFloorAccess, assertLocationAccess, assertSectionAccess, rawAllowedLocationIds, restrictEmployeeIds, structuralScope, subtreeIds, storeManagerIds, } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import { normalizeStatus } from './AttendanceRegisterService.js';
import { NotificationService } from './NotificationService.js';
import { SHIFT_SQL, ShiftChangeService } from './ShiftChangeService.js';
/** The status words of this page: leave is 'leave' here and 'on_leave' in the store register. */
function pageStatus(raw, holidayWork) {
    const status = normalizeStatus(raw ? String(raw) : null, Boolean(Number(holidayWork ?? 0)));
    if (status === 'on_leave')
        return 'leave';
    return status === 'on_duty' ? 'present' : status;
}
/** Holiday Present is 'present' with a flag, so reports that count present keep working. */
const stored = (status) => ({ status: status === 'holiday_present' ? 'present' : status, holidayWork: status === 'holiday_present' ? 1 : 0 });
/** Employees who have a holiday in their own store on this day. */
async function employeesOnHoliday(employeeIds, date) {
    if (employeeIds.length === 0)
        return new Set();
    const rows = await query(`SELECT e.id FROM employees e WHERE e.id IN (${employeeIds.map(() => '?').join(',')})
       AND EXISTS (SELECT 1 FROM holidays h WHERE h.holiday_date = ? AND (h.location_id IS NULL OR h.location_id = e.location_id))`, [...employeeIds, date]);
    return new Set(rows.map((r) => Number(r.id)));
}
function hasAttendanceManage(user) {
    const perms = user.permissions ?? [];
    return (user.roleSlug === 'super_admin' ||
        perms.includes('*') ||
        perms.includes('attendance.manage') ||
        ((user.roleLevel ?? 0) >= 50 && user.roleSlug !== 'software_manager'));
}
function hasCorrectionApprove(user) {
    const perms = user.permissions ?? [];
    return (user.roleSlug === 'super_admin' ||
        perms.includes('*') ||
        perms.includes('attendance.corrections.approve') ||
        (perms.includes('attendance.manage') && (user.roleLevel ?? 0) >= 45));
}
export class DepartmentAttendanceService {
    /**
     * Resolves the caller's exact authorized scope (locations, floors, departments,
     * sections, and active employee IDs). Returns `null` for unrestricted global admin.
     */
    static async resolveScopeContext(user) {
        const isGlobalAdmin = user.roleSlug === 'super_admin' ||
            user.permissions.includes('*') ||
            user.permissions.includes('locations.view.all');
        const [rawLocs, activeLocs, struct] = await Promise.all([
            rawAllowedLocationIds(user),
            allowedLocationIds(user),
            structuralScope(user),
        ]);
        const hasStructural = struct.floorIds !== null || struct.departmentIds !== null || struct.sectionIds !== null;
        let authorizedEmployeeIds = null;
        if (!isGlobalAdmin) {
            if (user.permissions.includes('attendance.view.all') || hasStructural) {
                const where = ["status = 'active'"];
                const params = [];
                if (activeLocs !== null) {
                    if (activeLocs.length === 0) {
                        authorizedEmployeeIds = [user.id];
                    }
                    else {
                        where.push(`location_id IN (${activeLocs.map(() => '?').join(',')})`);
                        params.push(...activeLocs);
                    }
                }
                if (authorizedEmployeeIds === null) {
                    if (struct.floorIds) {
                        where.push(`floor_id IN (${struct.floorIds.map(() => '?').join(',')})`);
                        params.push(...struct.floorIds);
                    }
                    if (struct.departmentIds) {
                        where.push(`department_id IN (${struct.departmentIds.map(() => '?').join(',')})`);
                        params.push(...struct.departmentIds);
                    }
                    if (struct.sectionIds) {
                        where.push(`section_id IN (${struct.sectionIds.map(() => '?').join(',')})`);
                        params.push(...struct.sectionIds);
                    }
                    // Two heads can share one section or department. Employees allocated to the other
                    // head are that head's to mark; unallocated employees stay visible to both.
                    if (struct.sectionIds || struct.departmentIds) {
                        where.push(`(id = ? OR assigned_supervisor_id IS NULL OR assigned_supervisor_id = ? OR NOT EXISTS (
              SELECT 1 FROM supervisor_assignments mine
              JOIN supervisor_assignments other ON other.scope_type = mine.scope_type AND other.is_active = 1
                AND ((mine.scope_type = 'section' AND other.section_id = mine.section_id AND mine.section_id = employees.section_id)
                  OR (mine.scope_type = 'department' AND other.department_id = mine.department_id AND mine.department_id = employees.department_id))
              WHERE mine.employee_id = ? AND mine.is_active = 1 AND other.employee_id = employees.assigned_supervisor_id))`);
                        params.push(user.id, user.id, user.id);
                    }
                    const rows = await query(`SELECT id FROM employees WHERE ${where.join(' AND ')}`, params);
                    authorizedEmployeeIds = rows.map((r) => Number(r.id));
                }
            }
            else if (user.permissions.includes('attendance.view.team')) {
                authorizedEmployeeIds = await restrictEmployeeIds(user, await subtreeIds(user.id));
            }
            else {
                authorizedEmployeeIds = [user.id];
            }
        }
        else if (activeLocs !== null) {
            if (activeLocs.length === 0) {
                authorizedEmployeeIds = [];
            }
            else {
                const rows = await query(`SELECT id FROM employees WHERE status = 'active' AND location_id IN (${activeLocs.map(() => '?').join(',')})`, activeLocs);
                authorizedEmployeeIds = rows.map((r) => Number(r.id));
            }
        }
        const locClause = rawLocs === null
            ? 'l.is_active = 1'
            : rawLocs.length > 0
                ? `l.is_active = 1 AND l.id IN (${rawLocs.map(() => '?').join(',')})`
                : '1 = 0';
        const locations = await query(`SELECT l.id, l.name, l.code FROM locations l WHERE ${locClause} ORDER BY l.name ASC`, rawLocs ?? []);
        const floorWhere = ['f.is_active = 1'];
        const floorParams = [];
        if (activeLocs !== null) {
            if (activeLocs.length === 0)
                floorWhere.push('1 = 0');
            else {
                floorWhere.push(`f.location_id IN (${activeLocs.map(() => '?').join(',')})`);
                floorParams.push(...activeLocs);
            }
        }
        if (struct.floorIds) {
            floorWhere.push(`f.id IN (${struct.floorIds.map(() => '?').join(',')})`);
            floorParams.push(...struct.floorIds);
        }
        const floors = await query(`SELECT f.id, f.name, f.code, f.location_id FROM mall_floors f WHERE ${floorWhere.join(' AND ')} ORDER BY f.sort_order ASC, f.name ASC`, floorParams);
        const deptWhere = ['d.is_active = 1'];
        const deptParams = [];
        if (activeLocs !== null) {
            if (activeLocs.length === 0)
                deptWhere.push('1 = 0');
            else {
                deptWhere.push(`(d.location_id IS NULL OR d.location_id IN (${activeLocs.map(() => '?').join(',')}))`);
                deptParams.push(...activeLocs);
            }
        }
        if (struct.floorIds) {
            deptWhere.push(`(d.floor_id IS NULL OR d.floor_id IN (${struct.floorIds.map(() => '?').join(',')}))`);
            deptParams.push(...struct.floorIds);
        }
        if (struct.departmentIds) {
            deptWhere.push(`d.id IN (${struct.departmentIds.map(() => '?').join(',')})`);
            deptParams.push(...struct.departmentIds);
        }
        const departments = await query(`SELECT d.id, d.name, d.code, d.location_id, d.floor_id FROM departments d WHERE ${deptWhere.join(' AND ')} ORDER BY d.name ASC`, deptParams);
        const secWhere = ['s.is_active = 1'];
        const secParams = [];
        if (activeLocs !== null) {
            if (activeLocs.length === 0)
                secWhere.push('1 = 0');
            else {
                secWhere.push(`COALESCE(s.location_id, f.location_id) IN (${activeLocs.map(() => '?').join(',')})`);
                secParams.push(...activeLocs);
            }
        }
        if (struct.floorIds) {
            secWhere.push(`s.floor_id IN (${struct.floorIds.map(() => '?').join(',')})`);
            secParams.push(...struct.floorIds);
        }
        if (struct.departmentIds) {
            secWhere.push(`s.department_id IN (${struct.departmentIds.map(() => '?').join(',')})`);
            secParams.push(...struct.departmentIds);
        }
        if (struct.sectionIds) {
            secWhere.push(`s.id IN (${struct.sectionIds.map(() => '?').join(',')})`);
            secParams.push(...struct.sectionIds);
        }
        const sections = await query(`SELECT s.id, s.name, s.code, s.floor_id, s.department_id
       FROM mall_sections s
       LEFT JOIN mall_floors f ON f.id = s.floor_id
       WHERE ${secWhere.join(' AND ')}
       ORDER BY s.name ASC`, secParams);
        return {
            isGlobalAdmin,
            isStoreWide: (isGlobalAdmin || user.permissions.includes('attendance.view.all')) && !hasStructural,
            canEdit: hasAttendanceManage(user),
            canApproveCorrections: hasCorrectionApprove(user),
            authorizedEmployeeIds,
            locations: locations.map((l) => ({ id: Number(l.id), name: l.name, code: l.code })),
            floors: floors.map((f) => ({ id: Number(f.id), name: f.name, code: f.code, locationId: f.location_id ? Number(f.location_id) : null })),
            departments: departments.map((d) => ({
                id: Number(d.id),
                name: d.name,
                code: d.code,
                locationId: d.location_id ? Number(d.location_id) : null,
                floorId: d.floor_id ? Number(d.floor_id) : null,
            })),
            sections: sections.map((s) => ({
                id: Number(s.id),
                name: s.name,
                code: s.code,
                floorId: s.floor_id ? Number(s.floor_id) : null,
                departmentId: s.department_id ? Number(s.department_id) : null,
            })),
        };
    }
    // ------------------------------------------------------------------ Daily Register
    static async getRegister(user, filters = {}) {
        const workDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        if (filters.floorId)
            await assertFloorAccess(user, filters.floorId);
        if (filters.departmentId)
            await assertDepartmentAccess(user, filters.departmentId);
        if (filters.sectionId)
            await assertSectionAccess(user, filters.sectionId);
        const scope = await this.resolveScopeContext(user);
        const clauses = ["e.status = 'active'"];
        const params = [];
        if (scope.authorizedEmployeeIds !== null) {
            if (scope.authorizedEmployeeIds.length === 0) {
                clauses.push('1 = 0');
            }
            else {
                clauses.push(`e.id IN (${scope.authorizedEmployeeIds.map(() => '?').join(',')})`);
                params.push(...scope.authorizedEmployeeIds);
            }
        }
        if (filters.locationId) {
            clauses.push('e.location_id = ?');
            params.push(filters.locationId);
        }
        if (filters.floorId) {
            clauses.push('e.floor_id = ?');
            params.push(filters.floorId);
        }
        if (filters.departmentId) {
            clauses.push('e.department_id = ?');
            params.push(filters.departmentId);
        }
        if (filters.sectionId) {
            clauses.push('e.section_id = ?');
            params.push(filters.sectionId);
        }
        if (filters.search?.trim()) {
            const q = `%${filters.search.trim()}%`;
            clauses.push('(e.full_name LIKE ? OR e.employee_code LIKE ?)');
            params.push(q, q);
        }
        const rows = await query(`SELECT e.id AS employee_id, e.employee_code, e.full_name, e.photo_url,
              e.location_id, l.name AS location_name, l.code AS location_code,
              e.floor_id, mf.name AS floor_name,
              e.department_id, d.name AS department_name,
              e.section_id, ms.name AS section_name,
              e.designation_id, dg.title AS designation_title,
              ${SHIFT_SQL} AS shift_code, scr.id AS shift_request_id, scr.to_shift AS shift_request_to,
              (SELECT h.name FROM holidays h WHERE h.holiday_date = ? AND (h.location_id IS NULL OR h.location_id = e.location_id) ORDER BY h.location_id IS NULL, h.id LIMIT 1) AS holiday_name,
              (DAYOFWEEK(?) - 1) = COALESCE(e.weekly_off_day, 0) AS is_off_day,
              a.id AS attendance_id, a.status AS attendance_status, a.holiday_work, a.half_day_session, a.notes AS attendance_notes,
              a.check_in_at, a.check_out_at, a.source, a.marked_by, mb.full_name AS marked_by_name, a.updated_at AS marked_at
       FROM employees e
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN mall_floors mf ON mf.id = e.floor_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN mall_sections ms ON ms.id = e.section_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       LEFT JOIN employees mb ON mb.id = a.marked_by
       LEFT JOIN shift_change_requests scr ON scr.pending_key = e.id
       WHERE ${clauses.join(' AND ')}
       ORDER BY e.full_name ASC`, [workDate, workDate, workDate, ...params]);
        const summary = {
            total: rows.length,
            present: 0,
            holidayPresent: 0,
            absent: 0,
            halfDay: 0,
            onLeave: 0,
            weeklyOff: 0,
            holiday: 0,
            notMarked: 0,
        };
        const records = rows.map((r, idx) => {
            const marked = pageStatus(r.attendance_status, r.holiday_work);
            // A store holiday needs no marking: everyone is off unless someone says they worked.
            const status = marked ?? (r.holiday_name ? 'holiday' : 'not_marked');
            if (status === 'present' || status === 'holiday_present') {
                summary.present++;
                if (status === 'holiday_present')
                    summary.holidayPresent++;
            }
            else if (status === 'absent')
                summary.absent++;
            else if (status === 'half_day')
                summary.halfDay++;
            else if (status === 'leave')
                summary.onLeave++;
            else if (status === 'weekly_off')
                summary.weeklyOff++;
            else if (status === 'holiday')
                summary.holiday++;
            else
                summary.notMarked++;
            return {
                sl: idx + 1,
                employeeId: Number(r.employee_id),
                employeeCode: String(r.employee_code),
                fullName: String(r.full_name),
                photoUrl: r.photo_url ? String(r.photo_url) : null,
                locationId: r.location_id ? Number(r.location_id) : null,
                locationName: r.location_name ? String(r.location_name) : null,
                locationCode: r.location_code ? String(r.location_code) : null,
                floorId: r.floor_id ? Number(r.floor_id) : null,
                floorName: r.floor_name ? String(r.floor_name) : null,
                departmentId: r.department_id ? Number(r.department_id) : null,
                departmentName: r.department_name ? String(r.department_name) : null,
                sectionId: r.section_id ? Number(r.section_id) : null,
                sectionName: r.section_name ? String(r.section_name) : null,
                designationTitle: r.designation_title ? String(r.designation_title) : null,
                attendanceId: r.attendance_id ? Number(r.attendance_id) : null,
                status,
                halfDaySession: status === 'half_day' ? (r.half_day_session === 'afternoon' ? 'afternoon' : 'morning') : null,
                holidayName: r.holiday_name ? String(r.holiday_name) : null,
                isOffDay: Boolean(Number(r.is_off_day)),
                shiftCode: String(r.shift_code),
                pendingShift: r.shift_request_id ? { id: Number(r.shift_request_id), toShift: String(r.shift_request_to) } : null,
                notes: r.attendance_notes ? String(r.attendance_notes) : null,
                source: r.source ? String(r.source) : null,
                markedByName: r.marked_by_name ? String(r.marked_by_name) : null,
                markedAt: r.marked_at ? String(r.marked_at) : null,
            };
        });
        const subRow = await queryOne(`SELECT s.id, s.submitted_at, s.notes, e.full_name AS submitted_by_name
       FROM attendance_submissions s
       JOIN employees e ON e.id = s.submitted_by
       WHERE s.work_date = ?
         AND (? IS NULL OR s.location_id = ?)
         AND (? IS NULL OR s.floor_id = ?)
         AND (? IS NULL OR s.department_id = ?)
         AND (? IS NULL OR s.section_id = ?)
       ORDER BY s.submitted_at DESC LIMIT 1`, [
            workDate,
            filters.locationId ?? null,
            filters.locationId ?? null,
            filters.floorId ?? null,
            filters.floorId ?? null,
            filters.departmentId ?? null,
            filters.departmentId ?? null,
            filters.sectionId ?? null,
            filters.sectionId ?? null,
        ]).catch(() => null);
        return {
            date: workDate,
            scope: {
                isGlobalAdmin: scope.isGlobalAdmin,
                isStoreWide: scope.isStoreWide,
                canEdit: scope.canEdit,
                canApproveCorrections: scope.canApproveCorrections,
                shiftMode: await ShiftChangeService.mode(user),
                locations: scope.locations,
                floors: scope.floors,
                departments: scope.departments,
                sections: scope.sections,
            },
            summary,
            submission: subRow
                ? {
                    id: Number(subRow.id),
                    submittedAt: toIso(String(subRow.submitted_at)) ?? '',
                    submittedByName: String(subRow.submitted_by_name),
                    notes: subRow.notes ? String(subRow.notes) : null,
                }
                : null,
            records,
        };
    }
    // ------------------------------------------------------------------ Mark & Bulk Mark
    static async markAttendance(user, input, ip) {
        if (!hasAttendanceManage(user)) {
            throw ApiError.forbidden('You do not have permission to mark department attendance.');
        }
        const scope = await this.resolveScopeContext(user);
        for (const entry of input.entries) {
            if (scope.authorizedEmployeeIds !== null && !scope.authorizedEmployeeIds.includes(entry.employeeId)) {
                throw ApiError.forbidden(`Employee ${entry.employeeId} is outside your assigned attendance scope.`);
            }
        }
        const future = input.date > today();
        if (future && input.entries.some((e) => ['present', 'holiday_present', 'absent', 'half_day'].includes(e.status))) {
            throw ApiError.badRequest('Present, absent and half day cannot be marked for a future date.');
        }
        // Working on a store holiday is Holiday Present, whichever Present was tapped.
        const onHoliday = await employeesOnHoliday(input.entries.filter((e) => e.status === 'present').map((e) => e.employeeId), input.date);
        // Marks that waited on a phone never undo what somebody else decided in the meantime.
        const newer = !input.offlineSeconds ? [] : await query(`SELECT e.id, e.full_name FROM attendance a JOIN employees e ON e.id = a.employee_id
        WHERE a.work_date = ? AND a.employee_id IN (${input.entries.map(() => '?').join(',')}) AND a.marked_by <> ? AND a.updated_at > DATE_SUB(NOW(3), INTERVAL ? SECOND)`, [input.date, ...input.entries.map((e) => e.employeeId), user.id, input.offlineSeconds]);
        const skipped = new Set(newer.map((n) => Number(n.id)));
        const entries = input.entries.filter((e) => !skipped.has(e.employeeId)).map((e) => (onHoliday.has(e.employeeId) ? { ...e, status: 'holiday_present' } : e));
        if (entries.length === 0)
            return { ok: true, saved: 0, date: input.date, skipped: newer.map((n) => n.full_name) };
        const beforeSnapshots = [];
        await transaction(async (conn) => {
            for (const entry of entries) {
                const [prevRows] = await conn.query('SELECT status, notes FROM attendance WHERE employee_id = ? AND work_date = ?', [entry.employeeId, input.date]);
                const prev = prevRows[0];
                beforeSnapshots.push({
                    employeeId: entry.employeeId,
                    status: prev ? String(prev.status) : null,
                    notes: prev?.notes ? String(prev.notes) : null,
                });
                await conn.query(`INSERT INTO attendance (employee_id, work_date, status, holiday_work, half_day_session, source, notes, marked_by)
           VALUES (?, ?, ?, ?, ?, 'register', ?, ?)
           ON DUPLICATE KEY UPDATE
             half_day_session = IF(VALUES(status) = 'half_day', COALESCE(VALUES(half_day_session), half_day_session, 'morning'), NULL),
             status = VALUES(status),
             holiday_work = VALUES(holiday_work),
             source = 'register',
             notes = VALUES(notes),
             marked_by = VALUES(marked_by)`, [entry.employeeId, input.date, stored(entry.status).status, stored(entry.status).holidayWork, entry.status === 'half_day' ? entry.halfDaySession ?? null : null, entry.notes ?? null, user.id]);
            }
        });
        await recordAudit({
            actorId: user.id,
            action: input.isBulk ? 'department_attendance.bulk_marked' : 'department_attendance.marked',
            entityType: 'attendance',
            before: beforeSnapshots,
            after: { date: input.date, entries, ...(input.offlineSeconds ? { offlineSeconds: input.offlineSeconds } : {}) },
            ip,
        });
        broadcastEvent('mall:updated', { module: 'attendance', date: input.date });
        return { ok: true, saved: entries.length, date: input.date, skipped: newer.map((n) => n.full_name) };
    }
    // ------------------------------------------------------------------ Submit Register
    static async submitRegister(user, input, ip) {
        if (!hasAttendanceManage(user)) {
            throw ApiError.forbidden('You do not have permission to submit department attendance.');
        }
        const register = await this.getRegister(user, {
            date: input.date,
            locationId: input.locationId ?? undefined,
            floorId: input.floorId ?? undefined,
            departmentId: input.departmentId ?? undefined,
            sectionId: input.sectionId ?? undefined,
        });
        const s = register.summary;
        const res = await execute(`INSERT INTO attendance_submissions
       (work_date, location_id, floor_id, department_id, section_id, submitted_by,
        total_employees, present_count, absent_count, half_day_count, leave_count,
        weekly_off_count, holiday_count, not_marked_count, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            input.date,
            input.locationId ?? null,
            input.floorId ?? null,
            input.departmentId ?? null,
            input.sectionId ?? null,
            user.id,
            s.total,
            s.present,
            s.absent,
            s.halfDay,
            s.onLeave,
            s.weeklyOff,
            s.holiday,
            s.notMarked,
            input.notes ?? null,
        ]);
        await recordAudit({
            actorId: user.id,
            action: 'department_attendance.submitted',
            entityType: 'attendance_submission',
            entityId: res.insertId,
            after: { date: input.date, summary: s },
            ip,
        });
        return { id: res.insertId, summary: s };
    }
    // ------------------------------------------------------------------ Corrections (reuses attendance_corrections)
    static async listCorrections(user, filters = {}) {
        const scope = await this.resolveScopeContext(user);
        const clauses = ['1 = 1'];
        const params = [];
        if (scope.authorizedEmployeeIds !== null) {
            if (scope.authorizedEmployeeIds.length === 0)
                return [];
            clauses.push(`c.employee_id IN (${scope.authorizedEmployeeIds.map(() => '?').join(',')})`);
            params.push(...scope.authorizedEmployeeIds);
        }
        if (filters.status) {
            clauses.push('c.status = ?');
            params.push(filters.status);
        }
        const rows = await query(`SELECT c.id, c.attendance_id, c.employee_id, e.full_name AS employee_name, e.employee_code,
              d.name AS department_name, ms.name AS section_name,
              c.requested_by, rb.full_name AS requested_by_name,
              DATE_FORMAT(c.work_date, '%Y-%m-%d') AS work_date,
              c.requested_status, c.reason, c.status,
              c.reviewed_by, rv.full_name AS reviewed_by_name, c.reviewed_at, c.review_note, c.created_at
       FROM attendance_corrections c
       JOIN employees e ON e.id = c.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN mall_sections ms ON ms.id = e.section_id
       LEFT JOIN employees rb ON rb.id = c.requested_by
       LEFT JOIN employees rv ON rv.id = c.reviewed_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY c.created_at DESC
       LIMIT 100`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            attendanceId: r.attendance_id ? Number(r.attendance_id) : null,
            employeeId: Number(r.employee_id),
            employeeName: String(r.employee_name),
            employeeCode: String(r.employee_code),
            departmentName: r.department_name ? String(r.department_name) : null,
            sectionName: r.section_name ? String(r.section_name) : null,
            requestedByName: r.requested_by_name ? String(r.requested_by_name) : null,
            workDate: String(r.work_date),
            requestedStatus: r.requested_status ? String(r.requested_status) : null,
            reason: String(r.reason),
            status: String(r.status),
            reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : null,
            reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
            reviewNote: r.review_note ? String(r.review_note) : null,
            createdAt: String(r.created_at),
        }));
    }
    static async requestCorrection(user, input, ip) {
        const scope = await this.resolveScopeContext(user);
        if (input.employeeId !== user.id &&
            scope.authorizedEmployeeIds !== null &&
            !scope.authorizedEmployeeIds.includes(input.employeeId)) {
            throw ApiError.forbidden('You cannot request an attendance correction for an employee outside your scope.');
        }
        const existing = await queryOne('SELECT id FROM attendance WHERE employee_id = ? AND work_date = ?', [input.employeeId, input.workDate]);
        const res = await execute(`INSERT INTO attendance_corrections
       (attendance_id, employee_id, requested_by, work_date, requested_status, reason, status)
       VALUES (?, ?, ?, ?, ?, ?, 'pending')`, [existing?.id ?? null, input.employeeId, user.id, input.workDate, input.requestedStatus, input.reason.trim()]);
        await recordAudit({
            actorId: user.id,
            action: 'department_attendance.correction_requested',
            entityType: 'attendance_correction',
            entityId: res.insertId,
            after: input,
            ip,
        });
        const emp = await queryOne('SELECT full_name, location_id FROM employees WHERE id = ?', [input.employeeId]);
        if (emp?.location_id) {
            await NotificationService.notify({
                employeeIds: (await storeManagerIds(Number(emp.location_id))).filter((id) => id !== user.id && id !== input.employeeId),
                type: 'attendance', actorId: user.id, link: '/approvals?kind=correction',
                title: `Attendance correction to approve: ${emp.full_name}`,
                body: `${user.fullName} asks for ${input.requestedStatus.replace(/_/g, ' ')} on ${input.workDate.split('-').reverse().join('-')}. ${input.reason.trim()}`,
            });
        }
        return { id: res.insertId };
    }
    static async reviewCorrection(user, correctionId, input, ip) {
        if (!hasCorrectionApprove(user)) {
            throw ApiError.forbidden('You do not have permission to review attendance corrections.');
        }
        const row = await queryOne("SELECT id, employee_id, DATE_FORMAT(work_date, '%Y-%m-%d') AS work_date, requested_status, status, reason FROM attendance_corrections WHERE id = ?", [correctionId]);
        if (!row)
            throw ApiError.notFound('Attendance correction request not found.');
        if (row.status !== 'pending')
            throw ApiError.conflict('This correction request has already been reviewed.');
        const scope = await this.resolveScopeContext(user);
        if (scope.authorizedEmployeeIds !== null && !scope.authorizedEmployeeIds.includes(Number(row.employee_id))) {
            throw ApiError.forbidden('This correction request belongs to an employee outside your scope.');
        }
        const nextStatus = input.approve ? 'approved' : 'rejected';
        await transaction(async (conn) => {
            await conn.execute('UPDATE attendance_corrections SET status = ?, reviewed_by = ?, reviewed_at = NOW(3), review_note = ? WHERE id = ?', [nextStatus, user.id, input.note ?? null, correctionId]);
            if (input.approve && row.requested_status) {
                await conn.execute(`INSERT INTO attendance (employee_id, work_date, status, holiday_work, source, notes, marked_by)
           VALUES (?, ?, ?, ?, 'correction', ?, ?)
           ON DUPLICATE KEY UPDATE
             half_day_session = IF(VALUES(status) = 'half_day', COALESCE(half_day_session, 'morning'), NULL),
             status = VALUES(status),
             holiday_work = VALUES(holiday_work),
             source = 'correction',
             notes = COALESCE(VALUES(notes), notes),
             marked_by = VALUES(marked_by)`, [row.employee_id, row.work_date, stored(row.requested_status).status, stored(row.requested_status).holidayWork, input.note ?? row.reason, user.id]);
            }
        });
        await recordAudit({
            actorId: user.id,
            action: `department_attendance.correction_${nextStatus}`,
            entityType: 'attendance_correction',
            entityId: correctionId,
            before: { status: row.status },
            after: { status: nextStatus, requestedStatus: row.requested_status, note: input.note },
            ip,
        });
        return { ok: true, status: nextStatus };
    }
    // ------------------------------------------------------------------ History
    static async getHistory(user, filters = {}) {
        if (filters.departmentId)
            await assertDepartmentAccess(user, filters.departmentId);
        if (filters.sectionId)
            await assertSectionAccess(user, filters.sectionId);
        const scope = await this.resolveScopeContext(user);
        if (filters.employeeId && scope.authorizedEmployeeIds !== null && !scope.authorizedEmployeeIds.includes(filters.employeeId)) {
            throw ApiError.forbidden('Employee is outside your assigned scope.');
        }
        const toDate = filters.to && /^\d{4}-\d{2}-\d{2}$/.test(filters.to) ? filters.to : today();
        const fromDate = filters.from && /^\d{4}-\d{2}-\d{2}$/.test(filters.from)
            ? filters.from
            : new Date(Date.now() - 14 * 86400_000).toISOString().slice(0, 10);
        const clauses = ['a.work_date BETWEEN ? AND ?'];
        const params = [fromDate, toDate];
        if (scope.authorizedEmployeeIds !== null) {
            if (scope.authorizedEmployeeIds.length === 0)
                return { from: fromDate, to: toDate, records: [] };
            clauses.push(`a.employee_id IN (${scope.authorizedEmployeeIds.map(() => '?').join(',')})`);
            params.push(...scope.authorizedEmployeeIds);
        }
        if (filters.employeeId) {
            clauses.push('a.employee_id = ?');
            params.push(filters.employeeId);
        }
        if (filters.departmentId) {
            clauses.push('e.department_id = ?');
            params.push(filters.departmentId);
        }
        if (filters.sectionId) {
            clauses.push('e.section_id = ?');
            params.push(filters.sectionId);
        }
        const rows = await query(`SELECT a.id, DATE_FORMAT(a.work_date, '%Y-%m-%d') AS work_date,
              a.employee_id, e.employee_code, e.full_name,
              d.name AS department_name, ms.name AS section_name,
              a.status, a.holiday_work, a.notes, a.source, mb.full_name AS marked_by_name, a.updated_at
       FROM attendance a
       JOIN employees e ON e.id = a.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN mall_sections ms ON ms.id = e.section_id
       LEFT JOIN employees mb ON mb.id = a.marked_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.work_date DESC, e.full_name ASC
       LIMIT 300`, params);
        return {
            from: fromDate,
            to: toDate,
            records: rows.map((r) => ({
                id: Number(r.id),
                workDate: String(r.work_date),
                employeeId: Number(r.employee_id),
                employeeCode: String(r.employee_code),
                fullName: String(r.full_name),
                departmentName: r.department_name ? String(r.department_name) : null,
                sectionName: r.section_name ? String(r.section_name) : null,
                status: pageStatus(r.status, r.holiday_work),
                notes: r.notes ? String(r.notes) : null,
                source: String(r.source),
                markedByName: r.marked_by_name ? String(r.marked_by_name) : null,
            })),
        };
    }
    // ------------------------------------------------------------------ Management Consolidated Summary
    static async getManagementSummary(user, filters = {}) {
        const workDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const scope = await this.resolveScopeContext(user);
        const clauses = ["e.status = 'active'"];
        const params = [];
        if (scope.authorizedEmployeeIds !== null) {
            if (scope.authorizedEmployeeIds.length === 0) {
                return { date: workDate, overall: { total: 0, present: 0, absent: 0, halfDay: 0, onLeave: 0, weeklyOff: 0, holiday: 0, notMarked: 0, attendancePercent: 0 }, departments: [] };
            }
            clauses.push(`e.id IN (${scope.authorizedEmployeeIds.map(() => '?').join(',')})`);
            params.push(...scope.authorizedEmployeeIds);
        }
        if (filters.locationId) {
            clauses.push('e.location_id = ?');
            params.push(filters.locationId);
        }
        const rows = await query(`SELECT COALESCE(d.id, 0) AS department_id,
              COALESCE(d.name, 'Unassigned') AS department_name,
              l.name AS location_name,
              COUNT(e.id) AS total,
              SUM(CASE WHEN a.status IN ('present', 'late', 'remote', 'on_duty') THEN 1 ELSE 0 END) AS present_cnt,
              SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_cnt,
              SUM(CASE WHEN a.status = 'half_day' THEN 1 ELSE 0 END) AS half_day_cnt,
              SUM(CASE WHEN a.status IN ('leave', 'on_leave') THEN 1 ELSE 0 END) AS leave_cnt,
              SUM(CASE WHEN a.status = 'weekly_off' THEN 1 ELSE 0 END) AS weekly_off_cnt,
              SUM(CASE WHEN a.status = 'holiday' THEN 1 ELSE 0 END) AS holiday_cnt,
              SUM(CASE WHEN a.status IS NULL THEN 1 ELSE 0 END) AS not_marked_cnt
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE ${clauses.join(' AND ')}
       GROUP BY COALESCE(d.id, 0), COALESCE(d.name, 'Unassigned'), l.name
       ORDER BY l.name ASC, department_name ASC`, [workDate, ...params]);
        const overall = {
            total: 0,
            present: 0,
            absent: 0,
            halfDay: 0,
            onLeave: 0,
            weeklyOff: 0,
            holiday: 0,
            notMarked: 0,
            attendancePercent: 0,
        };
        const departments = rows.map((r) => {
            const total = Number(r.total ?? 0);
            const present = Number(r.present_cnt ?? 0);
            const absent = Number(r.absent_cnt ?? 0);
            const halfDay = Number(r.half_day_cnt ?? 0);
            const onLeave = Number(r.leave_cnt ?? 0);
            const weeklyOff = Number(r.weekly_off_cnt ?? 0);
            const holiday = Number(r.holiday_cnt ?? 0);
            const notMarked = Number(r.not_marked_cnt ?? 0);
            const attendancePercent = total > 0 ? Math.round(((present + halfDay * 0.5) / total) * 1000) / 10 : 0;
            overall.total += total;
            overall.present += present;
            overall.absent += absent;
            overall.halfDay += halfDay;
            overall.onLeave += onLeave;
            overall.weeklyOff += weeklyOff;
            overall.holiday += holiday;
            overall.notMarked += notMarked;
            return {
                departmentId: Number(r.department_id),
                departmentName: String(r.department_name),
                locationName: r.location_name ? String(r.location_name) : null,
                total,
                present,
                absent,
                halfDay,
                onLeave,
                weeklyOff,
                holiday,
                notMarked,
                attendancePercent,
            };
        });
        overall.attendancePercent =
            overall.total > 0 ? Math.round(((overall.present + overall.halfDay * 0.5) / overall.total) * 1000) / 10 : 0;
        return { date: workDate, overall, departments };
    }
}
//# sourceMappingURL=DepartmentAttendanceService.js.map