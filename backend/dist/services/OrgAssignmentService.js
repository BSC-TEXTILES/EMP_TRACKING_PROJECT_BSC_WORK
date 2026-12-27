import { randomUUID } from 'node:crypto';
import { query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertDepartmentAccess, assertLocationAccess, subtreeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import { assertSingleSuperAdmin } from '../lib/superAdmin.js';
import { HierarchyService } from './HierarchyService.js';
function canPerformOrgAssignment(user) {
    const perms = user.permissions ?? [];
    return (user.roleSlug === 'super_admin' ||
        (user.roleLevel ?? 0) >= 90 ||
        perms.includes('*') ||
        perms.includes('org.manage') ||
        perms.includes('employees.manage') ||
        perms.includes('hierarchy.manage'));
}
function assertCanAssignOrg(user) {
    if (!canPerformOrgAssignment(user)) {
        throw ApiError.forbidden('You do not have permission to perform organisational or department assignments.');
    }
}
function canCrossLocation(user) {
    const perms = user.permissions ?? [];
    return (user.roleSlug === 'super_admin' ||
        (user.roleLevel ?? 0) >= 90 ||
        perms.includes('*') ||
        perms.includes('locations.view.all'));
}
const SNAPSHOT_SELECT = `
  SELECT e.id, e.employee_code, e.full_name, e.status,
         e.location_id, l.name AS location_name, l.code AS location_code,
         e.department_id, d.name AS department_name, d.code AS department_code,
         e.floor_id, f.name AS floor_name,
         e.section_id, s.name AS section_name, s.department_id AS section_department_id, s.floor_id AS section_floor_id,
         e.designation_id, g.title AS designation_title,
         e.role_id, r.name AS role_name, r.slug AS role_slug, r.level AS role_level,
         e.manager_id, m.full_name AS manager_name
  FROM employees e
  LEFT JOIN locations l ON l.id = e.location_id
  LEFT JOIN departments d ON d.id = e.department_id
  LEFT JOIN mall_floors f ON f.id = e.floor_id
  LEFT JOIN mall_sections s ON s.id = e.section_id
  LEFT JOIN designations g ON g.id = e.designation_id
  LEFT JOIN roles r ON r.id = e.role_id
  LEFT JOIN employees m ON m.id = e.manager_id
`;
export class OrgAssignmentService {
    /**
     * Returns only the valid departments, floors, sections, designations, roles, and managers
     * for a specific store location (plus shared/global departments with location_id IS NULL).
     */
    static async locationOptions(user, locationId) {
        await assertLocationAccess(user, locationId);
        const loc = await queryOne('SELECT id, name, code FROM locations WHERE id = ?', [locationId]);
        if (!loc)
            throw ApiError.notFound('Location not found.');
        const [departments, floors, sections, designations, roles, managers] = await Promise.all([
            query(`SELECT d.id, d.name, d.code, d.location_id, d.floor_id, d.head_employee_id,
                (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.location_id = ? AND e.status = 'active') AS location_employee_count,
                (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.status = 'active') AS total_employee_count
         FROM departments d
         WHERE d.is_active = 1 AND (d.location_id = ? OR d.location_id IS NULL)
         ORDER BY (d.location_id = ?) DESC, d.name ASC`, [locationId, locationId, locationId]),
            query(`SELECT id, name, code, sort_order FROM mall_floors
         WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL)
         ORDER BY sort_order ASC, name ASC`, [locationId]),
            query(`SELECT s.id, s.name, s.code, s.floor_id, s.department_id
         FROM mall_sections s
         LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.is_active = 1 AND (COALESCE(s.location_id, f.location_id) = ? OR COALESCE(s.location_id, f.location_id) IS NULL)
         ORDER BY s.name ASC`, [locationId]),
            query(`SELECT id, title, department_id, level FROM designations WHERE is_active = 1 ORDER BY level DESC, title ASC`),
            query(`SELECT id, name, slug, level FROM roles ORDER BY level DESC, name ASC`),
            query(`SELECT e.id, e.employee_code, e.full_name, g.title AS designation_title, r.level AS role_level
         FROM employees e
         LEFT JOIN designations g ON g.id = e.designation_id
         LEFT JOIN roles r ON r.id = e.role_id
         WHERE e.status = 'active' AND (e.location_id = ? OR r.level >= 90)
         ORDER BY e.full_name ASC`, [locationId]),
        ]);
        return {
            location: { id: Number(loc.id), name: String(loc.name), code: String(loc.code) },
            departments: departments.map((d) => ({
                id: Number(d.id),
                name: String(d.name),
                code: String(d.code),
                locationId: d.location_id ? Number(d.location_id) : null,
                floorId: d.floor_id ? Number(d.floor_id) : null,
                headEmployeeId: d.head_employee_id ? Number(d.head_employee_id) : null,
                locationEmployeeCount: Number(d.location_employee_count ?? 0),
                totalEmployeeCount: Number(d.total_employee_count ?? 0),
            })),
            floors: floors.map((f) => ({
                id: Number(f.id),
                name: String(f.name),
                code: String(f.code),
                sortOrder: Number(f.sort_order ?? 1),
            })),
            sections: sections.map((s) => ({
                id: Number(s.id),
                name: String(s.name),
                code: String(s.code),
                floorId: s.floor_id ? Number(s.floor_id) : null,
                departmentId: s.department_id ? Number(s.department_id) : null,
            })),
            designations: designations.map((g) => ({
                id: Number(g.id),
                title: String(g.title),
                departmentId: g.department_id ? Number(g.department_id) : null,
                level: Number(g.level ?? 1),
            })),
            roles: roles.map((r) => ({
                id: Number(r.id),
                name: String(r.name),
                slug: String(r.slug),
                level: Number(r.level ?? 10),
            })),
            managers: managers.map((m) => ({
                id: Number(m.id),
                employeeCode: String(m.employee_code),
                fullName: String(m.full_name),
                designationTitle: m.designation_title ? String(m.designation_title) : null,
            })),
        };
    }
    /**
     * Lists employees belonging to a department with search, filters, sorting, and pagination.
     */
    static async listDepartmentEmployees(user, departmentId, filters = {}) {
        await assertDepartmentAccess(user, departmentId);
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const allowed = await allowedLocationIds(user);
        const clauses = ['e.department_id = ?'];
        const params = [departmentId];
        if (filters.locationId) {
            clauses.push('e.location_id = ?');
            params.push(filters.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return { items: [], total: 0, page: 1, pageSize: 25 };
            clauses.push(`e.location_id IN (${allowed.map(() => '?').join(',')})`);
            params.push(...allowed);
        }
        if (filters.floorId) {
            clauses.push('e.floor_id = ?');
            params.push(filters.floorId);
        }
        if (filters.sectionId) {
            clauses.push('e.section_id = ?');
            params.push(filters.sectionId);
        }
        if (filters.designationId) {
            clauses.push('e.designation_id = ?');
            params.push(filters.designationId);
        }
        if (filters.status && filters.status !== 'all') {
            clauses.push('e.status = ?');
            params.push(filters.status);
        }
        if (filters.search?.trim()) {
            const q = `%${filters.search.trim()}%`;
            clauses.push('(e.full_name LIKE ? OR e.employee_code LIKE ? OR g.title LIKE ? OR l.name LIKE ?)');
            params.push(q, q, q, q);
        }
        const where = `WHERE ${clauses.join(' AND ')}`;
        const countRow = await queryOne(`SELECT COUNT(*) AS cnt
       FROM employees e
       LEFT JOIN designations g ON g.id = e.designation_id
       LEFT JOIN locations l ON l.id = e.location_id
       ${where}`, params);
        const total = Number(countRow?.cnt ?? 0);
        const page = Math.max(1, Number(filters.page ?? 1));
        const pageSize = Math.min(500, Math.max(1, Number(filters.pageSize ?? 25)));
        const offset = (page - 1) * pageSize;
        const orderMap = {
            name_asc: 'e.full_name ASC',
            name_desc: 'e.full_name DESC',
            code_asc: 'e.employee_code ASC',
            code_desc: 'e.employee_code DESC',
            location_asc: 'l.name ASC, e.full_name ASC',
            status: 'e.status ASC, e.full_name ASC',
        };
        const orderBy = orderMap[filters.sortBy ?? 'name_asc'] ?? 'e.full_name ASC';
        const rows = await query(`${SNAPSHOT_SELECT.replace('SELECT e.id,', 'SELECT e.id, e.photo_url,')}
       ${where}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`, [...params, pageSize, offset]);
        return {
            total,
            page,
            pageSize,
            items: rows.map((r) => ({
                id: Number(r.id),
                employeeCode: String(r.employee_code),
                fullName: String(r.full_name),
                photoUrl: r.photo_url ? String(r.photo_url) : null,
                locationId: r.location_id ? Number(r.location_id) : null,
                locationName: r.location_name ? String(r.location_name) : null,
                locationCode: r.location_code ? String(r.location_code) : null,
                floorId: r.floor_id ? Number(r.floor_id) : null,
                floorName: r.floor_name ? String(r.floor_name) : null,
                sectionId: r.section_id ? Number(r.section_id) : null,
                sectionName: r.section_name ? String(r.section_name) : null,
                departmentId: r.department_id ? Number(r.department_id) : null,
                departmentName: r.department_name ? String(r.department_name) : null,
                departmentCode: r.department_code ? String(r.department_code) : null,
                designationId: r.designation_id ? Number(r.designation_id) : null,
                designationTitle: r.designation_title ? String(r.designation_title) : null,
                roleId: r.role_id ? Number(r.role_id) : null,
                roleName: r.role_name ? String(r.role_name) : null,
                managerId: r.manager_id ? Number(r.manager_id) : null,
                managerName: r.manager_name ? String(r.manager_name) : null,
                status: String(r.status),
            })),
        };
    }
    static async resolveMatchedEmployees(user, match, conn) {
        const runQuery = async (sql, p) => conn ? (await conn.query(sql, p))[0] : query(sql, p);
        const allowed = await allowedLocationIds(user);
        const clauses = [];
        const params = [];
        // An empty list means nobody was chosen. It must never fall through to "everyone in the store".
        if (match.employeeIds && match.employeeIds.length === 0) {
            throw ApiError.badRequest('Select at least one employee.');
        }
        if (match.employeeIds) {
            clauses.push(`e.id IN (${match.employeeIds.map(() => '?').join(',')})`);
            params.push(...match.employeeIds);
        }
        if (match.locationId) {
            await assertLocationAccess(user, match.locationId);
            clauses.push('e.location_id = ?');
            params.push(match.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return [];
            clauses.push(`e.location_id IN (${allowed.map(() => '?').join(',')})`);
            params.push(...allowed);
        }
        if (match.departmentId) {
            clauses.push('e.department_id = ?');
            params.push(match.departmentId);
        }
        if (match.floorId) {
            clauses.push('e.floor_id = ?');
            params.push(match.floorId);
        }
        if (match.sectionId) {
            clauses.push('e.section_id = ?');
            params.push(match.sectionId);
        }
        if (match.designationId) {
            clauses.push('e.designation_id = ?');
            params.push(match.designationId);
        }
        if (match.roleId) {
            clauses.push('e.role_id = ?');
            params.push(match.roleId);
        }
        if (match.status && match.status !== 'all') {
            clauses.push('e.status = ?');
            params.push(match.status);
        }
        if (match.excludeEmployeeId) {
            clauses.push('e.id <> ?');
            params.push(match.excludeEmployeeId);
        }
        if (match.search?.trim()) {
            const q = `%${match.search.trim()}%`;
            clauses.push('(e.full_name LIKE ? OR e.employee_code LIKE ?)');
            params.push(q, q);
        }
        if (clauses.length === 0) {
            throw ApiError.badRequest('Select at least one employee or filter criterion.');
        }
        return runQuery(`${SNAPSHOT_SELECT} WHERE ${clauses.join(' AND ')} ORDER BY e.full_name ASC`, params);
    }
    static async resolveTargetLabels(target) {
        const [loc, dept, floor, sec, desig, role, mgr] = await Promise.all([
            target.locationId
                ? queryOne('SELECT id, name, code FROM locations WHERE id = ?', [target.locationId])
                : Promise.resolve(null),
            target.departmentId
                ? queryOne('SELECT id, name, code, location_id FROM departments WHERE id = ? AND is_active = 1', [target.departmentId])
                : Promise.resolve(null),
            target.floorId
                ? queryOne('SELECT id, name, location_id FROM mall_floors WHERE id = ? AND is_active = 1', [target.floorId])
                : Promise.resolve(null),
            target.sectionId
                ? queryOne(`SELECT s.id, s.name, COALESCE(s.location_id, f.location_id) AS location_id, s.floor_id, s.department_id
             FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
             WHERE s.id = ? AND s.is_active = 1`, [target.sectionId])
                : Promise.resolve(null),
            target.designationId
                ? queryOne('SELECT id, title FROM designations WHERE id = ?', [target.designationId])
                : Promise.resolve(null),
            target.roleId
                ? queryOne('SELECT id, name, level FROM roles WHERE id = ?', [target.roleId])
                : Promise.resolve(null),
            target.managerId
                ? queryOne('SELECT id, full_name FROM employees WHERE id = ?', [target.managerId])
                : Promise.resolve(null),
        ]);
        if (target.locationId && !loc)
            throw ApiError.badRequest('Target location not found.');
        if (target.departmentId && !dept)
            throw ApiError.badRequest('Target department not found or inactive.');
        if (target.floorId && !floor)
            throw ApiError.badRequest('Target floor not found or inactive.');
        if (target.sectionId && !sec)
            throw ApiError.badRequest('Target section not found or inactive.');
        if (target.designationId && !desig)
            throw ApiError.badRequest('Target designation not found.');
        if (target.roleId && !role)
            throw ApiError.badRequest('Target role not found.');
        if (target.managerId && !mgr)
            throw ApiError.badRequest('Target reporting manager not found.');
        return { loc, dept, floor, sec, desig, role, mgr };
    }
    /**
     * The target as it applies to one person. A new department or floor also takes them out of a
     * section that belongs to another department or floor, unless a section was chosen as well.
     */
    static targetFor(emp, target) {
        if (target.sectionId !== undefined || !emp.section_id)
            return target;
        const differs = (chosen, own) => Boolean(chosen && own && Number(chosen) !== Number(own));
        const leaves = differs(target.departmentId, emp.section_department_id) || differs(target.floorId, emp.section_floor_id);
        return leaves ? { ...target, sectionId: null } : target;
    }
    /** The chosen manager and everyone above them: none of these people can report to that manager. */
    static async managerChain(managerId) {
        const chain = new Set();
        let next = managerId ? Number(managerId) : null;
        while (next && !chain.has(next)) {
            chain.add(next);
            const row = await queryOne('SELECT manager_id FROM employees WHERE id = ?', [next]);
            next = row?.manager_id ? Number(row.manager_id) : null;
        }
        return chain;
    }
    static validateTargetForEmployee(emp, target, labels, user) {
        const effectiveLocId = target.locationId !== undefined ? target.locationId : emp.location_id;
        if (target.locationId !== undefined && target.locationId !== emp.location_id) {
            if (!canCrossLocation(user)) {
                return 'Cross-location transfer requires Super Admin or all-location permission.';
            }
        }
        if (labels.dept && labels.dept.location_id !== null && effectiveLocId !== null && Number(labels.dept.location_id) !== Number(effectiveLocId)) {
            return `Department "${labels.dept.name}" belongs to a different store location.`;
        }
        if (labels.floor && labels.floor.location_id !== null && effectiveLocId !== null && Number(labels.floor.location_id) !== Number(effectiveLocId)) {
            return `Floor "${labels.floor.name}" belongs to a different store location.`;
        }
        if (labels.sec && labels.sec.location_id !== null && effectiveLocId !== null && Number(labels.sec.location_id) !== Number(effectiveLocId)) {
            return `Section "${labels.sec.name}" belongs to a different store location.`;
        }
        if (labels.sec?.floor_id && labels.floor && Number(labels.sec.floor_id) !== Number(labels.floor.id)) {
            return `Section "${labels.sec.name}" is on a different floor.`;
        }
        if (labels.sec?.department_id && labels.dept && Number(labels.sec.department_id) !== Number(labels.dept.id)) {
            return `Section "${labels.sec.name}" belongs to a different department.`;
        }
        if (target.managerId && Number(target.managerId) === Number(emp.id)) {
            return 'An employee cannot report to themselves.';
        }
        if (target.roleId && Number(emp.id) === Number(user.id) && Number(target.roleId) !== Number(user.roleId)) {
            return 'Administrators cannot change their own role.';
        }
        if (labels.role && Number(labels.role.level) >= 100) {
            return 'Only one person can be Super Admin. Choose another role.';
        }
        if (target.roleId && emp.role_slug === 'super_admin') {
            return 'This is the only Super Admin account. Its role cannot be changed.';
        }
        if (labels.role && Number(labels.role.level) > Number(user.roleLevel ?? 0) && user.roleSlug !== 'super_admin') {
            return 'Cannot assign a role higher than your own role level.';
        }
        return null;
    }
    /**
     * Previews a single or bulk organisational assignment without modifying the database.
     */
    static async previewAssignment(user, input) {
        assertCanAssignOrg(user);
        const hasAnyTarget = Object.values(input.target).some((v) => v !== undefined);
        if (!hasAnyTarget) {
            throw ApiError.badRequest('Select at least one target field to update.');
        }
        if (input.target.locationId) {
            await assertLocationAccess(user, input.target.locationId);
        }
        const [matched, labels, chain] = await Promise.all([
            this.resolveMatchedEmployees(user, input.match),
            this.resolveTargetLabels(input.target),
            this.managerChain(input.target.managerId),
        ]);
        const items = matched.map((emp) => {
            const target = this.targetFor(emp, input.target);
            const validationError = this.validateTargetForEmployee(emp, target, labels, user) ??
                (chain.has(Number(emp.id)) ? 'The chosen manager reports to this person.' : null);
            const changedFields = [];
            if (input.target.locationId !== undefined && Number(input.target.locationId ?? 0) !== Number(emp.location_id ?? 0))
                changedFields.push('location');
            if (input.target.departmentId !== undefined && Number(input.target.departmentId ?? 0) !== Number(emp.department_id ?? 0))
                changedFields.push('department');
            if (input.target.floorId !== undefined && Number(input.target.floorId ?? 0) !== Number(emp.floor_id ?? 0))
                changedFields.push('floor');
            if (target.sectionId !== undefined && Number(target.sectionId ?? 0) !== Number(emp.section_id ?? 0))
                changedFields.push('section');
            if (input.target.designationId !== undefined && Number(input.target.designationId ?? 0) !== Number(emp.designation_id ?? 0))
                changedFields.push('designation');
            if (input.target.roleId !== undefined && Number(input.target.roleId ?? 0) !== Number(emp.role_id ?? 0))
                changedFields.push('role');
            if (input.target.managerId !== undefined && Number(input.target.managerId ?? 0) !== Number(emp.manager_id ?? 0))
                changedFields.push('manager');
            if (input.target.status !== undefined && input.target.status !== emp.status)
                changedFields.push('status');
            return {
                id: Number(emp.id),
                employeeCode: String(emp.employee_code),
                fullName: String(emp.full_name),
                valid: !validationError,
                error: validationError,
                changedFields,
                before: {
                    locationName: emp.location_name,
                    locationCode: emp.location_code,
                    departmentName: emp.department_name,
                    departmentCode: emp.department_code,
                    floorName: emp.floor_name,
                    sectionName: emp.section_name,
                    designationTitle: emp.designation_title,
                    roleName: emp.role_name,
                    managerName: emp.manager_name,
                    status: emp.status,
                },
                after: {
                    locationName: input.target.locationId !== undefined ? (labels.loc?.name ?? null) : emp.location_name,
                    locationCode: input.target.locationId !== undefined ? (labels.loc?.code ?? null) : emp.location_code,
                    departmentName: input.target.departmentId !== undefined ? (labels.dept?.name ?? null) : emp.department_name,
                    departmentCode: input.target.departmentId !== undefined ? (labels.dept?.code ?? null) : emp.department_code,
                    floorName: input.target.floorId !== undefined ? (labels.floor?.name ?? null) : emp.floor_name,
                    sectionName: target.sectionId !== undefined ? (labels.sec?.name ?? null) : emp.section_name,
                    designationTitle: input.target.designationId !== undefined ? (labels.desig?.title ?? null) : emp.designation_title,
                    roleName: input.target.roleId !== undefined ? (labels.role?.name ?? null) : emp.role_name,
                    managerName: input.target.managerId !== undefined ? (labels.mgr?.full_name ?? null) : emp.manager_name,
                    status: input.target.status !== undefined ? input.target.status : emp.status,
                },
            };
        });
        return {
            totalMatched: items.length,
            validCount: items.filter((i) => i.valid).length,
            invalidCount: items.filter((i) => !i.valid).length,
            unchangedCount: items.filter((i) => i.valid && i.changedFields.length === 0).length,
            items,
        };
    }
    /**
     * Executes a single or bulk organisational assignment atomically inside a DB transaction.
     * Rolls back the entire batch if any validation or update fails.
     */
    /** `approved`: the move was already decided under its own rules (an approved employee request). */
    static async executeAssignment(user, input, ip, approved = false) {
        if (!approved)
            assertCanAssignOrg(user);
        const hasAnyTarget = Object.values(input.target).some((v) => v !== undefined);
        if (!hasAnyTarget) {
            throw ApiError.badRequest('Select at least one target field to update.');
        }
        if (input.target.locationId) {
            await assertLocationAccess(user, input.target.locationId);
        }
        const labels = await this.resolveTargetLabels(input.target);
        const operationType = input.operationType ?? ((input.match.employeeIds?.length === 1 && !input.match.designationId && !input.match.departmentId) ? 'single' : 'bulk');
        const bulkBatchId = operationType === 'bulk' ? `BLK-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 8).toUpperCase()}` : null;
        const result = await transaction(async (conn) => {
            const hasEmpField = input.target.locationId !== undefined ||
                input.target.departmentId !== undefined ||
                input.target.floorId !== undefined ||
                input.target.sectionId !== undefined ||
                input.target.designationId !== undefined ||
                input.target.roleId !== undefined ||
                input.target.managerId !== undefined ||
                input.target.status !== undefined;
            const matched = hasEmpField ? await this.resolveMatchedEmployees(user, input.match, conn) : [];
            if (hasEmpField && matched.length === 0 && input.target.departmentHeadId === undefined) {
                throw ApiError.badRequest('No matching employees found for assignment.');
            }
            // Validate all employees up front before mutating any row
            for (const emp of matched) {
                const err = this.validateTargetForEmployee(emp, input.target, labels, user);
                if (err) {
                    throw ApiError.badRequest(`${emp.employee_code} (${emp.full_name}): ${err}`);
                }
                if (input.target.managerId) {
                    const descendants = await subtreeIds(Number(emp.id));
                    if (descendants.includes(Number(input.target.managerId))) {
                        throw ApiError.badRequest(`${emp.employee_code}: Target manager is inside this employee's reporting subtree.`);
                    }
                }
            }
            const updated = [];
            let skipped = 0;
            for (const emp of matched) {
                const target = this.targetFor(emp, input.target);
                const sets = [];
                const params = [];
                const changedFields = [];
                const pushField = (col, fieldName, newVal, oldVal) => {
                    if (newVal === undefined)
                        return;
                    const normalizedNew = newVal === null ? null : (typeof newVal === 'string' ? newVal : Number(newVal));
                    const normalizedOld = oldVal === null || oldVal === undefined ? null : (typeof oldVal === 'string' ? oldVal : Number(oldVal));
                    if (normalizedNew !== normalizedOld) {
                        changedFields.push(fieldName);
                    }
                    sets.push(`${col} = ?`);
                    params.push(newVal);
                };
                pushField('location_id', 'location', input.target.locationId, emp.location_id);
                pushField('department_id', 'department', input.target.departmentId, emp.department_id);
                pushField('floor_id', 'floor', input.target.floorId, emp.floor_id);
                pushField('section_id', 'section', target.sectionId, emp.section_id);
                pushField('designation_id', 'designation', input.target.designationId, emp.designation_id);
                pushField('role_id', 'role', input.target.roleId, emp.role_id);
                pushField('manager_id', 'manager', input.target.managerId, emp.manager_id);
                pushField('status', 'status', input.target.status, emp.status);
                if (changedFields.length === 0) {
                    skipped += 1;
                    continue;
                }
                params.push(emp.id);
                await conn.query(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, params);
                if (input.target.locationId !== undefined && Number(input.target.locationId) !== Number(emp.location_id ?? 0)) {
                    await conn.query('DELETE FROM employee_locations WHERE employee_id = ?', [emp.id]);
                    if (input.target.locationId) {
                        await conn.query('INSERT IGNORE INTO employee_locations (employee_id, location_id) VALUES (?, ?)', [emp.id, input.target.locationId]);
                    }
                }
                if ((input.target.managerId !== undefined && Number(input.target.managerId ?? 0) !== Number(emp.manager_id ?? 0)) ||
                    (input.target.locationId !== undefined && Number(input.target.locationId ?? 0) !== Number(emp.location_id ?? 0))) {
                    await HierarchyService.recordManagerChange(conn, {
                        employeeId: Number(emp.id),
                        previousManagerId: emp.manager_id ? Number(emp.manager_id) : null,
                        managerId: input.target.managerId !== undefined ? (input.target.managerId ?? null) : (emp.manager_id ? Number(emp.manager_id) : null),
                        previousLocationId: emp.location_id ? Number(emp.location_id) : null,
                        locationId: input.target.locationId !== undefined ? (input.target.locationId ?? null) : (emp.location_id ? Number(emp.location_id) : null),
                        previousDepartmentId: emp.department_id ? Number(emp.department_id) : null,
                        departmentId: input.target.departmentId !== undefined ? (input.target.departmentId ?? null) : (emp.department_id ? Number(emp.department_id) : null),
                        actorId: user.id,
                        source: operationType === 'bulk' ? 'bulk_assignment' : 'org_assignment',
                        reason: input.reason ?? (bulkBatchId ? `Bulk assignment ${bulkBatchId}` : 'Organisational assignment'),
                    });
                }
                await conn.query(`INSERT INTO org_assignment_audit_logs (
            bulk_batch_id, operation_type, employee_id, employee_code, employee_name,
            previous_location_id, new_location_id, previous_location_name, new_location_name,
            previous_department_id, new_department_id, previous_department_name, new_department_name,
            previous_floor_id, new_floor_id, previous_floor_name, new_floor_name,
            previous_section_id, new_section_id, previous_section_name, new_section_name,
            previous_designation_id, new_designation_id, previous_designation_title, new_designation_title,
            previous_role_id, new_role_id, previous_role_name, new_role_name,
            previous_manager_id, new_manager_id, previous_manager_name, new_manager_name,
            previous_status, new_status, changed_fields_json, reason, updated_by, updated_by_name
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                    bulkBatchId,
                    operationType,
                    emp.id,
                    emp.employee_code,
                    emp.full_name,
                    emp.location_id,
                    input.target.locationId !== undefined ? input.target.locationId : emp.location_id,
                    emp.location_name,
                    input.target.locationId !== undefined ? (labels.loc?.name ?? null) : emp.location_name,
                    emp.department_id,
                    input.target.departmentId !== undefined ? input.target.departmentId : emp.department_id,
                    emp.department_name,
                    input.target.departmentId !== undefined ? (labels.dept?.name ?? null) : emp.department_name,
                    emp.floor_id,
                    input.target.floorId !== undefined ? input.target.floorId : emp.floor_id,
                    emp.floor_name,
                    input.target.floorId !== undefined ? (labels.floor?.name ?? null) : emp.floor_name,
                    emp.section_id,
                    target.sectionId !== undefined ? target.sectionId : emp.section_id,
                    emp.section_name,
                    target.sectionId !== undefined ? (labels.sec?.name ?? null) : emp.section_name,
                    emp.designation_id,
                    input.target.designationId !== undefined ? input.target.designationId : emp.designation_id,
                    emp.designation_title,
                    input.target.designationId !== undefined ? (labels.desig?.title ?? null) : emp.designation_title,
                    emp.role_id,
                    input.target.roleId !== undefined ? input.target.roleId : emp.role_id,
                    emp.role_name,
                    input.target.roleId !== undefined ? (labels.role?.name ?? null) : emp.role_name,
                    emp.manager_id,
                    input.target.managerId !== undefined ? input.target.managerId : emp.manager_id,
                    emp.manager_name,
                    input.target.managerId !== undefined ? (labels.mgr?.full_name ?? null) : emp.manager_name,
                    emp.status,
                    input.target.status !== undefined ? input.target.status : emp.status,
                    JSON.stringify(changedFields),
                    input.reason ?? null,
                    user.id,
                    user.fullName,
                ]);
                updated.push({
                    id: Number(emp.id),
                    employeeCode: String(emp.employee_code),
                    fullName: String(emp.full_name),
                    changedFields,
                });
            }
            const headDeptId = input.target.departmentId ?? input.match.departmentId;
            let departmentHeadUpdated = false;
            if (input.target.departmentHeadId !== undefined && headDeptId) {
                await conn.query('UPDATE departments SET head_employee_id = ? WHERE id = ?', [
                    input.target.departmentHeadId,
                    headDeptId,
                ]);
                departmentHeadUpdated = true;
            }
            return {
                bulkBatchId,
                operationType,
                totalMatched: matched.length,
                updatedCount: updated.length + (departmentHeadUpdated && updated.length === 0 ? 1 : 0),
                skippedCount: skipped,
                departmentHeadUpdated,
                updated,
            };
        });
        await recordAudit({
            actorId: user.id,
            action: operationType === 'bulk' ? 'org_assignment.bulk' : 'org_assignment.single',
            entityType: 'employee',
            after: {
                bulkBatchId: result.bulkBatchId,
                updatedCount: result.updatedCount,
                skippedCount: result.skippedCount,
                target: input.target,
            },
            ip,
        });
        broadcastEvent('hierarchy:updated', { bulkBatchId: result.bulkBatchId, updatedCount: result.updatedCount });
        broadcastEvent('employees:updated', { bulkBatchId: result.bulkBatchId, updatedCount: result.updatedCount });
        broadcastEvent('departments:updated', { bulkBatchId: result.bulkBatchId, departmentId: input.target.departmentId ?? null });
        return result;
    }
    /**
     * Lists assignment audit history with filtering and pagination.
     */
    static async listAuditHistory(user, filters = {}) {
        const allowed = await allowedLocationIds(user);
        const clauses = [];
        const params = [];
        if (filters.locationId) {
            await assertLocationAccess(user, filters.locationId);
            clauses.push('(new_location_id = ? OR previous_location_id = ?)');
            params.push(filters.locationId, filters.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return { items: [], total: 0, page: 1, pageSize: 25 };
            const ph = allowed.map(() => '?').join(',');
            clauses.push(`(new_location_id IN (${ph}) OR previous_location_id IN (${ph}))`);
            params.push(...allowed, ...allowed);
        }
        if (filters.departmentId) {
            clauses.push('(new_department_id = ? OR previous_department_id = ?)');
            params.push(filters.departmentId, filters.departmentId);
        }
        if (filters.employeeId) {
            clauses.push('employee_id = ?');
            params.push(filters.employeeId);
        }
        if (filters.operationType && filters.operationType !== 'all') {
            clauses.push('operation_type = ?');
            params.push(filters.operationType);
        }
        if (filters.bulkBatchId?.trim()) {
            clauses.push('bulk_batch_id = ?');
            params.push(filters.bulkBatchId.trim());
        }
        if (filters.from) {
            clauses.push('DATE(created_at) >= ?');
            params.push(filters.from);
        }
        if (filters.to) {
            clauses.push('DATE(created_at) <= ?');
            params.push(filters.to);
        }
        if (filters.search?.trim()) {
            const q = `%${filters.search.trim()}%`;
            clauses.push('(employee_name LIKE ? OR employee_code LIKE ? OR bulk_batch_id LIKE ? OR updated_by_name LIKE ? OR new_department_name LIKE ? OR previous_department_name LIKE ?)');
            params.push(q, q, q, q, q, q);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const countRow = await queryOne(`SELECT COUNT(*) AS cnt FROM org_assignment_audit_logs ${where}`, params);
        const total = Number(countRow?.cnt ?? 0);
        const page = Math.max(1, Number(filters.page ?? 1));
        const pageSize = Math.min(200, Math.max(1, Number(filters.pageSize ?? 25)));
        const offset = (page - 1) * pageSize;
        const rows = await query(`SELECT * FROM org_assignment_audit_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, pageSize, offset]);
        return {
            total,
            page,
            pageSize,
            items: rows.map((r) => ({
                id: Number(r.id),
                bulkBatchId: r.bulk_batch_id ? String(r.bulk_batch_id) : null,
                operationType: String(r.operation_type),
                employeeId: Number(r.employee_id),
                employeeCode: String(r.employee_code),
                employeeName: String(r.employee_name),
                previousLocationName: r.previous_location_name ? String(r.previous_location_name) : null,
                newLocationName: r.new_location_name ? String(r.new_location_name) : null,
                previousDepartmentName: r.previous_department_name ? String(r.previous_department_name) : null,
                newDepartmentName: r.new_department_name ? String(r.new_department_name) : null,
                previousFloorName: r.previous_floor_name ? String(r.previous_floor_name) : null,
                newFloorName: r.new_floor_name ? String(r.new_floor_name) : null,
                previousSectionName: r.previous_section_name ? String(r.previous_section_name) : null,
                newSectionName: r.new_section_name ? String(r.new_section_name) : null,
                previousDesignationTitle: r.previous_designation_title ? String(r.previous_designation_title) : null,
                newDesignationTitle: r.new_designation_title ? String(r.new_designation_title) : null,
                previousRoleName: r.previous_role_name ? String(r.previous_role_name) : null,
                newRoleName: r.new_role_name ? String(r.new_role_name) : null,
                previousManagerName: r.previous_manager_name ? String(r.previous_manager_name) : null,
                newManagerName: r.new_manager_name ? String(r.new_manager_name) : null,
                previousStatus: r.previous_status ? String(r.previous_status) : null,
                newStatus: r.new_status ? String(r.new_status) : null,
                changedFields: JSON.parse(String(r.changed_fields_json || '[]')),
                reason: r.reason ? String(r.reason) : null,
                updatedBy: Number(r.updated_by),
                updatedByName: String(r.updated_by_name),
                rolledBackAt: r.rolled_back_at ? String(r.rolled_back_at) : null,
                rollbackOfLogId: r.rollback_of_log_id ? Number(r.rollback_of_log_id) : null,
                createdAt: String(r.created_at),
            })),
        };
    }
    /**
     * Safely rolls back a single audit log entry or an entire bulk batch in a transaction.
     */
    static async rollbackAssignment(user, input, ip) {
        assertCanAssignOrg(user);
        if (!input.logId && !input.bulkBatchId) {
            throw ApiError.badRequest('Provide either logId or bulkBatchId to roll back.');
        }
        const result = await transaction(async (conn) => {
            const [rows] = await conn.query(input.bulkBatchId
                ? 'SELECT * FROM org_assignment_audit_logs WHERE bulk_batch_id = ? AND rolled_back_at IS NULL AND operation_type <> ? ORDER BY id DESC'
                : 'SELECT * FROM org_assignment_audit_logs WHERE id = ? AND rolled_back_at IS NULL AND operation_type <> ?', [input.bulkBatchId ?? input.logId, 'rollback']);
            const logs = rows;
            if (logs.length === 0) {
                throw ApiError.notFound('No active (non-rolled-back) assignment log found for rollback.');
            }
            const allowed = await allowedLocationIds(user);
            let rolledBackCount = 0;
            for (const log of logs) {
                const empId = Number(log.employee_id);
                const newLocId = log.new_location_id ? Number(log.new_location_id) : null;
                if (allowed !== null && newLocId && !allowed.includes(newLocId)) {
                    throw ApiError.forbidden(`Cannot roll back ${String(log.employee_code)}: outside your permitted locations.`);
                }
                const changedFields = JSON.parse(String(log.changed_fields_json || '[]'));
                const sets = [];
                const params = [];
                if (changedFields.includes('location')) {
                    sets.push('location_id = ?');
                    params.push(log.previous_location_id ?? null);
                }
                if (changedFields.includes('location')) {
                    await conn.query('DELETE FROM employee_locations WHERE employee_id = ?', [empId]);
                    if (log.previous_location_id)
                        await conn.query('INSERT IGNORE INTO employee_locations (employee_id, location_id) VALUES (?, ?)', [empId, log.previous_location_id]);
                }
                if (changedFields.includes('department')) {
                    sets.push('department_id = ?');
                    params.push(log.previous_department_id ?? null);
                }
                if (changedFields.includes('floor')) {
                    sets.push('floor_id = ?');
                    params.push(log.previous_floor_id ?? null);
                }
                if (changedFields.includes('section')) {
                    sets.push('section_id = ?');
                    params.push(log.previous_section_id ?? null);
                }
                if (changedFields.includes('designation')) {
                    sets.push('designation_id = ?');
                    params.push(log.previous_designation_id ?? null);
                }
                if (changedFields.includes('role')) {
                    await assertSingleSuperAdmin(log.previous_role_id ? Number(log.previous_role_id) : null, [empId]);
                    sets.push('role_id = ?');
                    params.push(log.previous_role_id ?? null);
                }
                if (changedFields.includes('manager')) {
                    sets.push('manager_id = ?');
                    params.push(log.previous_manager_id ?? null);
                }
                if (changedFields.includes('status') && log.previous_status) {
                    sets.push('status = ?');
                    params.push(log.previous_status);
                }
                if (sets.length > 0) {
                    params.push(empId);
                    await conn.query(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, params);
                }
                await conn.query('UPDATE org_assignment_audit_logs SET rolled_back_at = NOW(3), rolled_back_by = ? WHERE id = ?', [user.id, log.id]);
                await conn.query(`INSERT INTO org_assignment_audit_logs (
            bulk_batch_id, operation_type, employee_id, employee_code, employee_name,
            previous_location_id, new_location_id, previous_location_name, new_location_name,
            previous_department_id, new_department_id, previous_department_name, new_department_name,
            previous_floor_id, new_floor_id, previous_floor_name, new_floor_name,
            previous_section_id, new_section_id, previous_section_name, new_section_name,
            previous_designation_id, new_designation_id, previous_designation_title, new_designation_title,
            previous_role_id, new_role_id, previous_role_name, new_role_name,
            previous_manager_id, new_manager_id, previous_manager_name, new_manager_name,
            previous_status, new_status, changed_fields_json, reason, updated_by, updated_by_name, rollback_of_log_id
          ) VALUES (?, 'rollback', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                    log.bulk_batch_id ?? null,
                    empId,
                    log.employee_code,
                    log.employee_name,
                    log.new_location_id ?? null,
                    log.previous_location_id ?? null,
                    log.new_location_name ?? null,
                    log.previous_location_name ?? null,
                    log.new_department_id ?? null,
                    log.previous_department_id ?? null,
                    log.new_department_name ?? null,
                    log.previous_department_name ?? null,
                    log.new_floor_id ?? null,
                    log.previous_floor_id ?? null,
                    log.new_floor_name ?? null,
                    log.previous_floor_name ?? null,
                    log.new_section_id ?? null,
                    log.previous_section_id ?? null,
                    log.new_section_name ?? null,
                    log.previous_section_name ?? null,
                    log.new_designation_id ?? null,
                    log.previous_designation_id ?? null,
                    log.new_designation_title ?? null,
                    log.previous_designation_title ?? null,
                    log.new_role_id ?? null,
                    log.previous_role_id ?? null,
                    log.new_role_name ?? null,
                    log.previous_role_name ?? null,
                    log.new_manager_id ?? null,
                    log.previous_manager_id ?? null,
                    log.new_manager_name ?? null,
                    log.previous_manager_name ?? null,
                    log.new_status ?? null,
                    log.previous_status ?? null,
                    JSON.stringify(changedFields),
                    input.reason ?? `Rollback of log #${String(log.id)}`,
                    user.id,
                    user.fullName,
                    log.id,
                ]);
                rolledBackCount += 1;
            }
            return { rolledBackCount };
        });
        await recordAudit({
            actorId: user.id,
            action: 'org_assignment.rollback',
            entityType: 'employee',
            after: { ...input, ...result },
            ip,
        });
        broadcastEvent('hierarchy:updated', { rollback: true });
        broadcastEvent('employees:updated', { rollback: true });
        broadcastEvent('departments:updated', { rollback: true });
        return result;
    }
}
//# sourceMappingURL=OrgAssignmentService.js.map