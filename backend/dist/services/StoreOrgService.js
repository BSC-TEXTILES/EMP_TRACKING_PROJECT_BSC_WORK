import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertDepartmentAccess, assertFloorAccess, assertLocationAccess, assertSectionAccess, rawAllowedLocationIds, structuralScope, } from '../lib/scope.js';
function assertOrgAdmin(user) {
    const perms = user.permissions ?? [];
    if (user.roleSlug === 'super_admin' ||
        perms.includes('*') ||
        perms.includes('org.manage') ||
        perms.includes('locations.manage') ||
        perms.includes('hierarchy.manage')) {
        return;
    }
    throw ApiError.forbidden('You do not have permission to manage store organizational structure.');
}
function assertMappingAdmin(user) {
    const perms = user.permissions ?? [];
    if (user.roleSlug === 'super_admin' ||
        perms.includes('*') ||
        perms.includes('org.manage') ||
        perms.includes('employees.manage') ||
        perms.includes('hierarchy.manage')) {
        return;
    }
    throw ApiError.forbidden('You do not have permission to map employees or supervisors.');
}
export class StoreOrgService {
    // ------------------------------------------------------------------ Locations
    static async listLocations(user) {
        const allowed = await rawAllowedLocationIds(user);
        const where = allowed === null
            ? 'WHERE l.is_active = 1'
            : allowed.length > 0
                ? `WHERE l.is_active = 1 AND l.id IN (${allowed.map(() => '?').join(',')})`
                : 'WHERE 1 = 0';
        const rows = await query(`SELECT l.id, l.name, l.code, l.city, l.state, l.is_active,
              (SELECT COUNT(*) FROM mall_floors f WHERE f.location_id = l.id AND f.is_active = 1) AS floor_count,
              (SELECT COUNT(*) FROM departments d WHERE d.location_id = l.id AND d.is_active = 1) AS department_count,
              (SELECT COUNT(*) FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id WHERE COALESCE(s.location_id, f.location_id) = l.id AND s.is_active = 1) AS section_count,
              (SELECT COUNT(*) FROM employees e WHERE e.location_id = l.id AND e.status = 'active') AS active_employee_count
       FROM locations l
       ${where}
       ORDER BY l.name ASC`, allowed ?? []);
        return rows.map((r) => ({
            id: Number(r.id),
            name: String(r.name),
            code: String(r.code),
            city: r.city ? String(r.city) : null,
            state: r.state ? String(r.state) : null,
            isActive: Boolean(r.is_active),
            floorCount: Number(r.floor_count ?? 0),
            departmentCount: Number(r.department_count ?? 0),
            sectionCount: Number(r.section_count ?? 0),
            activeEmployeeCount: Number(r.active_employee_count ?? 0),
        }));
    }
    // ------------------------------------------------------------------ Floors
    static async listFloors(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const allowed = await allowedLocationIds(user);
        const { floorIds } = await structuralScope(user);
        const clauses = [];
        const params = [];
        if (!filters.includeInactive)
            clauses.push('f.is_active = 1');
        if (filters.locationId) {
            clauses.push('f.location_id = ?');
            params.push(filters.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return [];
            clauses.push(`(f.location_id IS NULL OR f.location_id IN (${allowed.map(() => '?').join(',')}))`);
            params.push(...allowed);
        }
        if (floorIds !== null) {
            clauses.push(`f.id IN (${floorIds.map(() => '?').join(',')})`);
            params.push(...floorIds);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const rows = await query(`SELECT f.id, f.location_id, l.name AS location_name, l.code AS location_code,
              f.name, f.code, f.sort_order, f.is_active, f.supervisor_employee_id,
              sup.full_name AS supervisor_name, sup.employee_code AS supervisor_code,
              (SELECT COUNT(*) FROM employees e WHERE e.floor_id = f.id AND e.status = 'active') AS employee_count
       FROM mall_floors f
       LEFT JOIN locations l ON l.id = f.location_id
       LEFT JOIN employees sup ON sup.id = f.supervisor_employee_id
       ${where}
       ORDER BY l.name ASC, f.sort_order ASC, f.name ASC`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            locationId: r.location_id ? Number(r.location_id) : null,
            locationName: r.location_name ? String(r.location_name) : null,
            locationCode: r.location_code ? String(r.location_code) : null,
            name: String(r.name),
            code: String(r.code),
            sortOrder: Number(r.sort_order),
            isActive: Boolean(r.is_active),
            supervisorEmployeeId: r.supervisor_employee_id ? Number(r.supervisor_employee_id) : null,
            supervisorName: r.supervisor_name ? String(r.supervisor_name) : null,
            supervisorCode: r.supervisor_code ? String(r.supervisor_code) : null,
            employeeCount: Number(r.employee_count ?? 0),
        }));
    }
    static async createFloor(user, input, ip) {
        assertOrgAdmin(user);
        await assertLocationAccess(user, input.locationId);
        const code = input.code.trim().toUpperCase();
        const dup = await queryOne('SELECT id FROM mall_floors WHERE location_id = ? AND code = ?', [input.locationId, code]);
        if (dup)
            throw ApiError.conflict(`Floor code "${code}" already exists in this store.`);
        if (input.supervisorEmployeeId) {
            await this.assertValidActiveEmployee(input.supervisorEmployeeId, input.locationId);
        }
        const res = await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, supervisor_employee_id, is_active) VALUES (?, ?, ?, ?, ?, 1)', [input.locationId, input.name.trim(), code, input.sortOrder ?? 1, input.supervisorEmployeeId ?? null]);
        await recordAudit({ actorId: user.id, action: 'store_org.floor.created', entityType: 'mall_floor', entityId: res.insertId, after: input, ip });
        return { id: res.insertId };
    }
    static async updateFloor(user, floorId, input, ip) {
        assertOrgAdmin(user);
        await assertFloorAccess(user, floorId);
        const existing = await queryOne('SELECT id, location_id, code FROM mall_floors WHERE id = ?', [floorId]);
        if (!existing)
            throw ApiError.notFound('Floor not found.');
        if (input.code && existing.location_id) {
            const code = input.code.trim().toUpperCase();
            const dup = await queryOne('SELECT id FROM mall_floors WHERE location_id = ? AND code = ? AND id <> ?', [existing.location_id, code, floorId]);
            if (dup)
                throw ApiError.conflict(`Floor code "${code}" already exists in this store.`);
        }
        if (input.supervisorEmployeeId) {
            await this.assertValidActiveEmployee(input.supervisorEmployeeId, existing.location_id ?? undefined);
        }
        const sets = [];
        const params = [];
        if (input.name !== undefined) {
            sets.push('name = ?');
            params.push(input.name.trim());
        }
        if (input.code !== undefined) {
            sets.push('code = ?');
            params.push(input.code.trim().toUpperCase());
        }
        if (input.sortOrder !== undefined) {
            sets.push('sort_order = ?');
            params.push(input.sortOrder);
        }
        if (input.isActive !== undefined) {
            sets.push('is_active = ?');
            params.push(Number(input.isActive));
        }
        if (input.supervisorEmployeeId !== undefined) {
            sets.push('supervisor_employee_id = ?');
            params.push(input.supervisorEmployeeId);
        }
        if (sets.length === 0)
            return { ok: true };
        params.push(floorId);
        await execute(`UPDATE mall_floors SET ${sets.join(', ')} WHERE id = ?`, params);
        await recordAudit({ actorId: user.id, action: 'store_org.floor.updated', entityType: 'mall_floor', entityId: floorId, after: input, ip });
        return { ok: true };
    }
    static async deleteFloor(user, floorId, ip) {
        assertOrgAdmin(user);
        await assertFloorAccess(user, floorId);
        const activeEmp = await queryOne("SELECT COUNT(*) AS cnt FROM employees WHERE floor_id = ? AND status = 'active'", [floorId]);
        if (Number(activeEmp?.cnt ?? 0) > 0) {
            throw ApiError.conflict('Cannot deactivate a floor that still has active employees assigned.');
        }
        await execute('UPDATE mall_floors SET is_active = 0 WHERE id = ?', [floorId]);
        await recordAudit({ actorId: user.id, action: 'store_org.floor.deactivated', entityType: 'mall_floor', entityId: floorId, ip });
        return { ok: true };
    }
    // ------------------------------------------------------------------ Departments
    static async listDepartments(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        if (filters.floorId)
            await assertFloorAccess(user, filters.floorId);
        const allowed = await allowedLocationIds(user);
        const { floorIds, departmentIds } = await structuralScope(user);
        const clauses = [];
        const params = [];
        if (!filters.includeInactive)
            clauses.push('d.is_active = 1');
        if (filters.locationId) {
            clauses.push('(d.location_id = ? OR d.location_id IS NULL)');
            params.push(filters.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return [];
            clauses.push(`(d.location_id IS NULL OR d.location_id IN (${allowed.map(() => '?').join(',')}))`);
            params.push(...allowed);
        }
        if (filters.floorId) {
            clauses.push('d.floor_id = ?');
            params.push(filters.floorId);
        }
        else if (floorIds !== null) {
            clauses.push(`(d.floor_id IS NULL OR d.floor_id IN (${floorIds.map(() => '?').join(',')}))`);
            params.push(...floorIds);
        }
        if (departmentIds !== null) {
            clauses.push(`d.id IN (${departmentIds.map(() => '?').join(',')})`);
            params.push(...departmentIds);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const rows = await query(`SELECT d.id, d.name, d.code, d.location_id, l.name AS location_name, l.code AS location_code,
              d.floor_id, f.name AS floor_name, d.parent_id, d.head_employee_id,
              h.full_name AS head_name, h.employee_code AS head_code,
              d.description, d.is_active,
              (SELECT COUNT(*) FROM mall_sections s WHERE s.department_id = d.id AND s.is_active = 1) AS section_count,
              (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.status = 'active') AS employee_count,
              (SELECT GROUP_CONCAT(DISTINCT g.title ORDER BY g.title SEPARATOR '||')
               FROM employees e2
               JOIN designations g ON g.id = e2.designation_id
               WHERE e2.department_id = d.id AND e2.status = 'active') AS active_designations,
              (SELECT GROUP_CONCAT(DISTINCT g2.title ORDER BY g2.title SEPARATOR '||')
               FROM designations g2
               WHERE g2.department_id = d.id AND g2.is_active = 1) AS linked_designations
       FROM departments d
       LEFT JOIN locations l ON l.id = d.location_id
       LEFT JOIN mall_floors f ON f.id = d.floor_id
       LEFT JOIN employees h ON h.id = d.head_employee_id
       ${where}
       ORDER BY l.name ASC, f.sort_order ASC, d.name ASC`, params);
        return rows.map((r) => {
            const merged = new Set();
            for (const raw of [r.active_designations, r.linked_designations]) {
                if (raw) {
                    for (const title of String(raw).split('||')) {
                        if (title.trim())
                            merged.add(title.trim());
                    }
                }
            }
            return {
                id: Number(r.id),
                name: String(r.name),
                code: String(r.code),
                locationId: r.location_id ? Number(r.location_id) : null,
                locationName: r.location_name ? String(r.location_name) : null,
                locationCode: r.location_code ? String(r.location_code) : null,
                floorId: r.floor_id ? Number(r.floor_id) : null,
                floorName: r.floor_name ? String(r.floor_name) : null,
                parentId: r.parent_id ? Number(r.parent_id) : null,
                headEmployeeId: r.head_employee_id ? Number(r.head_employee_id) : null,
                headName: r.head_name ? String(r.head_name) : null,
                headCode: r.head_code ? String(r.head_code) : null,
                description: r.description ? String(r.description) : null,
                isActive: Boolean(r.is_active),
                sectionCount: Number(r.section_count ?? 0),
                employeeCount: Number(r.employee_count ?? 0),
                assignedDesignations: [...merged],
            };
        });
    }
    static async createDepartment(user, input, ip) {
        assertOrgAdmin(user);
        if (input.locationId)
            await assertLocationAccess(user, input.locationId);
        if (input.floorId) {
            await this.assertFloorInLocation(input.floorId, input.locationId ?? null);
        }
        if (input.headEmployeeId) {
            await this.assertValidActiveEmployee(input.headEmployeeId, input.locationId ?? undefined);
        }
        const code = input.code.trim().toUpperCase();
        const dup = await queryOne('SELECT id FROM departments WHERE code = ?', [code]);
        if (dup)
            throw ApiError.conflict(`Department code "${code}" already exists.`);
        const dupName = await queryOne('SELECT id FROM departments WHERE LOWER(name) = LOWER(?) AND COALESCE(location_id, 0) = COALESCE(?, 0)', [input.name.trim(), input.locationId ?? null]);
        if (dupName)
            throw ApiError.conflict(`Department "${input.name.trim()}" already exists for this location.`);
        const res = await execute('INSERT INTO departments (name, code, location_id, floor_id, head_employee_id, description, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)', [input.name.trim(), code, input.locationId ?? null, input.floorId ?? null, input.headEmployeeId ?? null, input.description ?? null]);
        await recordAudit({ actorId: user.id, action: 'store_org.department.created', entityType: 'department', entityId: res.insertId, after: input, ip });
        return { id: res.insertId };
    }
    static async updateDepartment(user, departmentId, input, ip) {
        assertOrgAdmin(user);
        await assertDepartmentAccess(user, departmentId);
        const existing = await queryOne('SELECT id, location_id FROM departments WHERE id = ?', [departmentId]);
        if (!existing)
            throw ApiError.notFound('Department not found.');
        const targetLoc = input.locationId !== undefined ? input.locationId : existing.location_id;
        if (targetLoc)
            await assertLocationAccess(user, targetLoc);
        if (input.floorId)
            await this.assertFloorInLocation(input.floorId, targetLoc);
        if (input.headEmployeeId)
            await this.assertValidActiveEmployee(input.headEmployeeId, targetLoc ?? undefined);
        if (input.code) {
            const code = input.code.trim().toUpperCase();
            const dup = await queryOne('SELECT id FROM departments WHERE code = ? AND id <> ?', [code, departmentId]);
            if (dup)
                throw ApiError.conflict(`Department code "${code}" already exists.`);
        }
        if (input.name !== undefined) {
            const dupName = await queryOne('SELECT id FROM departments WHERE LOWER(name) = LOWER(?) AND COALESCE(location_id, 0) = COALESCE(?, 0) AND id <> ?', [input.name.trim(), targetLoc ?? null, departmentId]);
            if (dupName)
                throw ApiError.conflict(`Department "${input.name.trim()}" already exists for this location.`);
        }
        const sets = [];
        const params = [];
        if (input.name !== undefined) {
            sets.push('name = ?');
            params.push(input.name.trim());
        }
        if (input.code !== undefined) {
            sets.push('code = ?');
            params.push(input.code.trim().toUpperCase());
        }
        if (input.locationId !== undefined) {
            sets.push('location_id = ?');
            params.push(input.locationId);
        }
        if (input.floorId !== undefined) {
            sets.push('floor_id = ?');
            params.push(input.floorId);
        }
        if (input.headEmployeeId !== undefined) {
            sets.push('head_employee_id = ?');
            params.push(input.headEmployeeId);
        }
        if (input.description !== undefined) {
            sets.push('description = ?');
            params.push(input.description);
        }
        if (input.isActive !== undefined) {
            sets.push('is_active = ?');
            params.push(Number(input.isActive));
        }
        if (sets.length === 0)
            return { ok: true };
        params.push(departmentId);
        await execute(`UPDATE departments SET ${sets.join(', ')} WHERE id = ?`, params);
        await recordAudit({ actorId: user.id, action: 'store_org.department.updated', entityType: 'department', entityId: departmentId, after: input, ip });
        return { ok: true };
    }
    static async deleteDepartment(user, departmentId, ip) {
        assertOrgAdmin(user);
        await assertDepartmentAccess(user, departmentId);
        const activeEmp = await queryOne("SELECT COUNT(*) AS cnt FROM employees WHERE department_id = ? AND status = 'active'", [departmentId]);
        if (Number(activeEmp?.cnt ?? 0) > 0) {
            throw ApiError.conflict('Cannot deactivate a department that still has active employees assigned.');
        }
        await execute('UPDATE departments SET is_active = 0 WHERE id = ?', [departmentId]);
        await recordAudit({ actorId: user.id, action: 'store_org.department.deactivated', entityType: 'department', entityId: departmentId, ip });
        return { ok: true };
    }
    // ------------------------------------------------------------------ Sections
    static async listSections(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        if (filters.floorId)
            await assertFloorAccess(user, filters.floorId);
        if (filters.departmentId)
            await assertDepartmentAccess(user, filters.departmentId);
        const allowed = await allowedLocationIds(user);
        const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
        const clauses = [];
        const params = [];
        if (!filters.includeInactive)
            clauses.push('s.is_active = 1');
        if (filters.locationId) {
            clauses.push('COALESCE(s.location_id, f.location_id) = ?');
            params.push(filters.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return [];
            clauses.push(`COALESCE(s.location_id, f.location_id) IN (${allowed.map(() => '?').join(',')})`);
            params.push(...allowed);
        }
        if (filters.floorId) {
            clauses.push('s.floor_id = ?');
            params.push(filters.floorId);
        }
        else if (floorIds !== null) {
            clauses.push(`s.floor_id IN (${floorIds.map(() => '?').join(',')})`);
            params.push(...floorIds);
        }
        if (filters.departmentId) {
            clauses.push('s.department_id = ?');
            params.push(filters.departmentId);
        }
        else if (departmentIds !== null) {
            clauses.push(`s.department_id IN (${departmentIds.map(() => '?').join(',')})`);
            params.push(...departmentIds);
        }
        if (sectionIds !== null) {
            clauses.push(`s.id IN (${sectionIds.map(() => '?').join(',')})`);
            params.push(...sectionIds);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const rows = await query(`SELECT s.id, COALESCE(s.location_id, f.location_id) AS location_id,
              l.name AS location_name, l.code AS location_code,
              s.floor_id, f.name AS floor_name,
              s.department_id, d.name AS department_name,
              s.name, s.code, s.is_active, s.supervisor_employee_id,
              sup.full_name AS supervisor_name, sup.employee_code AS supervisor_code,
              (SELECT COUNT(*) FROM employees e WHERE e.section_id = s.id AND e.status = 'active') AS employee_count
       FROM mall_sections s
       LEFT JOIN mall_floors f ON f.id = s.floor_id
       LEFT JOIN locations l ON l.id = COALESCE(s.location_id, f.location_id)
       LEFT JOIN departments d ON d.id = s.department_id
       LEFT JOIN employees sup ON sup.id = s.supervisor_employee_id
       ${where}
       ORDER BY l.name ASC, f.sort_order ASC, d.name ASC, s.name ASC`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            locationId: r.location_id ? Number(r.location_id) : null,
            locationName: r.location_name ? String(r.location_name) : null,
            locationCode: r.location_code ? String(r.location_code) : null,
            floorId: r.floor_id ? Number(r.floor_id) : null,
            floorName: r.floor_name ? String(r.floor_name) : null,
            departmentId: r.department_id ? Number(r.department_id) : null,
            departmentName: r.department_name ? String(r.department_name) : null,
            name: String(r.name),
            code: String(r.code),
            isActive: Boolean(r.is_active),
            supervisorEmployeeId: r.supervisor_employee_id ? Number(r.supervisor_employee_id) : null,
            supervisorName: r.supervisor_name ? String(r.supervisor_name) : null,
            supervisorCode: r.supervisor_code ? String(r.supervisor_code) : null,
            employeeCount: Number(r.employee_count ?? 0),
        }));
    }
    static async createSection(user, input, ip) {
        assertOrgAdmin(user);
        const floor = await queryOne('SELECT id, location_id FROM mall_floors WHERE id = ?', [input.floorId]);
        if (!floor)
            throw ApiError.notFound('Floor not found.');
        const resolvedLocationId = input.locationId ?? (floor.location_id ? Number(floor.location_id) : null);
        if (resolvedLocationId) {
            await assertLocationAccess(user, resolvedLocationId);
            if (floor.location_id && Number(floor.location_id) !== resolvedLocationId) {
                throw ApiError.badRequest('Selected floor does not belong to the selected store location.');
            }
        }
        if (input.departmentId) {
            await this.assertDepartmentInLocation(input.departmentId, resolvedLocationId);
        }
        if (input.supervisorEmployeeId) {
            await this.assertValidActiveEmployee(input.supervisorEmployeeId, resolvedLocationId ?? undefined);
        }
        const code = input.code.trim().toUpperCase();
        const dup = await queryOne('SELECT id FROM mall_sections WHERE code = ?', [code]);
        if (dup)
            throw ApiError.conflict(`Section code "${code}" already exists.`);
        const res = await execute('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, supervisor_employee_id, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)', [resolvedLocationId, input.floorId, input.departmentId ?? null, input.name.trim(), code, input.supervisorEmployeeId ?? null]);
        await recordAudit({ actorId: user.id, action: 'store_org.section.created', entityType: 'mall_section', entityId: res.insertId, after: input, ip });
        return { id: res.insertId };
    }
    static async updateSection(user, sectionId, input, ip) {
        assertOrgAdmin(user);
        await assertSectionAccess(user, sectionId);
        const existing = await queryOne(`SELECT s.id, COALESCE(s.location_id, f.location_id) AS location_id, s.floor_id
       FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id WHERE s.id = ?`, [sectionId]);
        if (!existing)
            throw ApiError.notFound('Section not found.');
        if (input.floorId)
            await this.assertFloorInLocation(input.floorId, existing.location_id);
        if (input.departmentId)
            await this.assertDepartmentInLocation(input.departmentId, existing.location_id);
        if (input.supervisorEmployeeId)
            await this.assertValidActiveEmployee(input.supervisorEmployeeId, existing.location_id ?? undefined);
        if (input.code) {
            const code = input.code.trim().toUpperCase();
            const dup = await queryOne('SELECT id FROM mall_sections WHERE code = ? AND id <> ?', [code, sectionId]);
            if (dup)
                throw ApiError.conflict(`Section code "${code}" already exists.`);
        }
        const sets = [];
        const params = [];
        if (input.floorId !== undefined) {
            sets.push('floor_id = ?');
            params.push(input.floorId);
        }
        if (input.departmentId !== undefined) {
            sets.push('department_id = ?');
            params.push(input.departmentId);
        }
        if (input.name !== undefined) {
            sets.push('name = ?');
            params.push(input.name.trim());
        }
        if (input.code !== undefined) {
            sets.push('code = ?');
            params.push(input.code.trim().toUpperCase());
        }
        if (input.supervisorEmployeeId !== undefined) {
            sets.push('supervisor_employee_id = ?');
            params.push(input.supervisorEmployeeId);
        }
        if (input.isActive !== undefined) {
            sets.push('is_active = ?');
            params.push(Number(input.isActive));
        }
        if (sets.length === 0)
            return { ok: true };
        params.push(sectionId);
        await execute(`UPDATE mall_sections SET ${sets.join(', ')} WHERE id = ?`, params);
        await recordAudit({ actorId: user.id, action: 'store_org.section.updated', entityType: 'mall_section', entityId: sectionId, after: input, ip });
        return { ok: true };
    }
    static async deleteSection(user, sectionId, ip) {
        assertOrgAdmin(user);
        await assertSectionAccess(user, sectionId);
        const activeEmp = await queryOne("SELECT COUNT(*) AS cnt FROM employees WHERE section_id = ? AND status = 'active'", [sectionId]);
        if (Number(activeEmp?.cnt ?? 0) > 0) {
            throw ApiError.conflict('Cannot deactivate a section that still has active employees assigned.');
        }
        await execute('UPDATE mall_sections SET is_active = 0 WHERE id = ?', [sectionId]);
        await recordAudit({ actorId: user.id, action: 'store_org.section.deactivated', entityType: 'mall_section', entityId: sectionId, ip });
        return { ok: true };
    }
    // ------------------------------------------------------------------ Roles
    static async listRoles() {
        const rows = await query(`SELECT r.id, r.name, r.slug, r.category, r.level, r.description, r.is_system,
              (SELECT COUNT(*) FROM employees e WHERE e.role_id = r.id AND e.status = 'active') AS employee_count
       FROM roles r
       ORDER BY r.level DESC, r.name ASC`);
        return rows.map((r) => ({
            id: Number(r.id),
            name: String(r.name),
            slug: String(r.slug),
            category: String(r.category),
            level: Number(r.level),
            description: r.description ? String(r.description) : null,
            isSystem: Boolean(r.is_system),
            employeeCount: Number(r.employee_count ?? 0),
        }));
    }
    // ------------------------------------------------------------------ Supervisor Assignments
    static async listSupervisors(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const allowed = await allowedLocationIds(user);
        const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
        const clauses = ['sa.is_active = 1'];
        const params = [];
        if (filters.locationId) {
            clauses.push('sa.location_id = ?');
            params.push(filters.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return [];
            clauses.push(`sa.location_id IN (${allowed.map(() => '?').join(',')})`);
            params.push(...allowed);
        }
        if (filters.scopeType) {
            clauses.push('sa.scope_type = ?');
            params.push(filters.scopeType);
        }
        if (filters.employeeId) {
            clauses.push('sa.employee_id = ?');
            params.push(filters.employeeId);
        }
        if (floorIds !== null) {
            clauses.push(`(sa.floor_id IS NULL OR sa.floor_id IN (${floorIds.map(() => '?').join(',')}))`);
            params.push(...floorIds);
        }
        if (departmentIds !== null) {
            clauses.push(`(sa.department_id IS NULL OR sa.department_id IN (${departmentIds.map(() => '?').join(',')}))`);
            params.push(...departmentIds);
        }
        if (sectionIds !== null) {
            clauses.push(`(sa.section_id IS NULL OR sa.section_id IN (${sectionIds.map(() => '?').join(',')}))`);
            params.push(...sectionIds);
        }
        const rows = await query(`SELECT sa.id, sa.employee_id, e.employee_code, e.full_name AS employee_name, e.status AS employee_status,
              sa.location_id, l.name AS location_name, l.code AS location_code,
              sa.scope_type, sa.floor_id, f.name AS floor_name,
              sa.department_id, d.name AS department_name,
              sa.section_id, s.name AS section_name,
              sa.role_id, r.name AS role_name, r.slug AS role_slug,
              sa.is_primary, sa.created_at
       FROM supervisor_assignments sa
       JOIN employees e ON e.id = sa.employee_id
       JOIN locations l ON l.id = sa.location_id
       LEFT JOIN mall_floors f ON f.id = sa.floor_id
       LEFT JOIN departments d ON d.id = sa.department_id
       LEFT JOIN mall_sections s ON s.id = sa.section_id
       LEFT JOIN roles r ON r.id = sa.role_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY l.name ASC, sa.scope_type ASC, e.full_name ASC`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            employeeId: Number(r.employee_id),
            employeeCode: String(r.employee_code),
            employeeName: String(r.employee_name),
            employeeStatus: String(r.employee_status),
            locationId: Number(r.location_id),
            locationName: String(r.location_name),
            locationCode: String(r.location_code),
            scopeType: String(r.scope_type),
            floorId: r.floor_id ? Number(r.floor_id) : null,
            floorName: r.floor_name ? String(r.floor_name) : null,
            departmentId: r.department_id ? Number(r.department_id) : null,
            departmentName: r.department_name ? String(r.department_name) : null,
            sectionId: r.section_id ? Number(r.section_id) : null,
            sectionName: r.section_name ? String(r.section_name) : null,
            roleId: r.role_id ? Number(r.role_id) : null,
            roleName: r.role_name ? String(r.role_name) : null,
            roleSlug: r.role_slug ? String(r.role_slug) : null,
            isPrimary: Boolean(r.is_primary),
        }));
    }
    static async assignSupervisor(user, input, ip) {
        assertMappingAdmin(user);
        await assertLocationAccess(user, input.locationId);
        const emp = await this.assertValidActiveEmployee(input.employeeId, input.locationId);
        const floorId = input.floorId ?? null;
        const departmentId = input.departmentId ?? null;
        const sectionId = input.sectionId ?? null;
        if (input.scopeType === 'floor' && !floorId)
            throw ApiError.badRequest('floorId is required for floor supervisor assignment.');
        if (input.scopeType === 'department' && !departmentId)
            throw ApiError.badRequest('departmentId is required for department supervisor assignment.');
        if (input.scopeType === 'section' && !sectionId)
            throw ApiError.badRequest('sectionId is required for section supervisor assignment.');
        if (floorId)
            await this.assertFloorInLocation(floorId, input.locationId);
        if (departmentId)
            await this.assertDepartmentInLocation(departmentId, input.locationId);
        if (sectionId)
            await this.assertSectionHierarchy(sectionId, input.locationId, floorId, departmentId);
        const dup = await queryOne(`SELECT id FROM supervisor_assignments
       WHERE employee_id = ? AND location_id = ? AND scope_type = ?
         AND IFNULL(floor_id, 0) = IFNULL(?, 0)
         AND IFNULL(department_id, 0) = IFNULL(?, 0)
         AND IFNULL(section_id, 0) = IFNULL(?, 0)
         AND is_active = 1`, [input.employeeId, input.locationId, input.scopeType, floorId, departmentId, sectionId]);
        if (dup)
            throw ApiError.conflict('This supervisor assignment already exists.');
        const roleId = input.roleId ?? emp.roleId;
        const isPrimary = input.isPrimary !== false;
        const assignmentId = await transaction(async (conn) => {
            const [res] = await conn.execute(`INSERT INTO supervisor_assignments
         (employee_id, location_id, scope_type, floor_id, department_id, section_id, role_id, is_primary, is_active, assigned_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`, [input.employeeId, input.locationId, input.scopeType, floorId, departmentId, sectionId, roleId, Number(isPrimary), user.id]);
            await conn.execute('INSERT IGNORE INTO employee_locations (employee_id, location_id) VALUES (?, ?)', [
                input.employeeId,
                input.locationId,
            ]);
            if (input.scopeType === 'floor' && floorId) {
                await conn.execute('INSERT IGNORE INTO employee_floor_access (employee_id, floor_id, granted_by) VALUES (?, ?, ?)', [input.employeeId, floorId, user.id]);
                if (isPrimary) {
                    await conn.execute('UPDATE mall_floors SET supervisor_employee_id = ? WHERE id = ?', [input.employeeId, floorId]);
                }
            }
            else if (input.scopeType === 'department' && departmentId) {
                await conn.execute('INSERT IGNORE INTO employee_department_access (employee_id, department_id, granted_by) VALUES (?, ?, ?)', [input.employeeId, departmentId, user.id]);
                if (isPrimary) {
                    await conn.execute('UPDATE departments SET head_employee_id = ? WHERE id = ?', [input.employeeId, departmentId]);
                }
            }
            else if (input.scopeType === 'section' && sectionId) {
                await conn.execute('INSERT IGNORE INTO employee_section_access (employee_id, section_id, granted_by) VALUES (?, ?, ?)', [input.employeeId, sectionId, user.id]);
                if (isPrimary) {
                    await conn.execute('UPDATE mall_sections SET supervisor_employee_id = ? WHERE id = ?', [input.employeeId, sectionId]);
                }
            }
            return Number(res.insertId);
        });
        await recordAudit({
            actorId: user.id,
            action: 'store_org.supervisor.assigned',
            entityType: 'supervisor_assignment',
            entityId: assignmentId,
            after: input,
            ip,
        });
        return { id: assignmentId };
    }
    static async removeSupervisor(user, assignmentId, ip) {
        assertMappingAdmin(user);
        const existing = await queryOne('SELECT id, employee_id, location_id, scope_type, floor_id, department_id, section_id FROM supervisor_assignments WHERE id = ? AND is_active = 1', [assignmentId]);
        if (!existing)
            throw ApiError.notFound('Supervisor assignment not found.');
        await assertLocationAccess(user, Number(existing.location_id));
        await transaction(async (conn) => {
            await conn.execute('UPDATE supervisor_assignments SET is_active = 0 WHERE id = ?', [assignmentId]);
            if (existing.scope_type === 'floor' && existing.floor_id) {
                const [other] = await conn.query("SELECT id FROM supervisor_assignments WHERE employee_id = ? AND floor_id = ? AND scope_type = 'floor' AND is_active = 1 LIMIT 1", [existing.employee_id, existing.floor_id]);
                if (other.length === 0) {
                    await conn.execute('DELETE FROM employee_floor_access WHERE employee_id = ? AND floor_id = ?', [existing.employee_id, existing.floor_id]);
                }
                await conn.execute('UPDATE mall_floors SET supervisor_employee_id = NULL WHERE id = ? AND supervisor_employee_id = ?', [
                    existing.floor_id,
                    existing.employee_id,
                ]);
            }
            else if (existing.scope_type === 'department' && existing.department_id) {
                const [other] = await conn.query("SELECT id FROM supervisor_assignments WHERE employee_id = ? AND department_id = ? AND scope_type = 'department' AND is_active = 1 LIMIT 1", [existing.employee_id, existing.department_id]);
                if (other.length === 0) {
                    await conn.execute('DELETE FROM employee_department_access WHERE employee_id = ? AND department_id = ?', [
                        existing.employee_id,
                        existing.department_id,
                    ]);
                }
                await conn.execute('UPDATE departments SET head_employee_id = NULL WHERE id = ? AND head_employee_id = ?', [
                    existing.department_id,
                    existing.employee_id,
                ]);
            }
            else if (existing.scope_type === 'section' && existing.section_id) {
                const [other] = await conn.query("SELECT id FROM supervisor_assignments WHERE employee_id = ? AND section_id = ? AND scope_type = 'section' AND is_active = 1 LIMIT 1", [existing.employee_id, existing.section_id]);
                if (other.length === 0) {
                    await conn.execute('DELETE FROM employee_section_access WHERE employee_id = ? AND section_id = ?', [
                        existing.employee_id,
                        existing.section_id,
                    ]);
                }
                await conn.execute('UPDATE mall_sections SET supervisor_employee_id = NULL WHERE id = ? AND supervisor_employee_id = ?', [
                    existing.section_id,
                    existing.employee_id,
                ]);
            }
        });
        await recordAudit({
            actorId: user.id,
            action: 'store_org.supervisor.removed',
            entityType: 'supervisor_assignment',
            entityId: assignmentId,
            before: existing,
            ip,
        });
        return { ok: true };
    }
    // ------------------------------------------------------------------ Employee Mapping
    static async listEmployeeMappings(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        if (filters.floorId)
            await assertFloorAccess(user, filters.floorId);
        if (filters.departmentId)
            await assertDepartmentAccess(user, filters.departmentId);
        if (filters.sectionId)
            await assertSectionAccess(user, filters.sectionId);
        const allowed = await allowedLocationIds(user);
        const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
        const clauses = ['1 = 1'];
        const params = [];
        if (filters.locationId) {
            clauses.push('e.location_id = ?');
            params.push(filters.locationId);
        }
        else if (allowed !== null) {
            if (allowed.length === 0)
                return [];
            clauses.push(`e.location_id IN (${allowed.map(() => '?').join(',')})`);
            params.push(...allowed);
        }
        if (filters.floorId) {
            clauses.push('e.floor_id = ?');
            params.push(filters.floorId);
        }
        else if (floorIds !== null) {
            clauses.push(`e.floor_id IN (${floorIds.map(() => '?').join(',')})`);
            params.push(...floorIds);
        }
        if (filters.departmentId) {
            clauses.push('e.department_id = ?');
            params.push(filters.departmentId);
        }
        else if (departmentIds !== null) {
            clauses.push(`e.department_id IN (${departmentIds.map(() => '?').join(',')})`);
            params.push(...departmentIds);
        }
        if (filters.sectionId) {
            clauses.push('e.section_id = ?');
            params.push(filters.sectionId);
        }
        else if (sectionIds !== null) {
            clauses.push(`e.section_id IN (${sectionIds.map(() => '?').join(',')})`);
            params.push(...sectionIds);
        }
        if (filters.status) {
            clauses.push('e.status = ?');
            params.push(filters.status);
        }
        if (filters.search) {
            const q = `%${filters.search.trim()}%`;
            clauses.push('(e.full_name LIKE ? OR e.employee_code LIKE ? OR e.email LIKE ?)');
            params.push(q, q, q);
        }
        const rows = await query(`SELECT e.id, e.employee_code, e.full_name, e.email, e.status,
              e.location_id, l.name AS location_name, l.code AS location_code,
              e.floor_id, f.name AS floor_name,
              e.department_id, d.name AS department_name,
              e.section_id, s.name AS section_name,
              e.designation_id, dg.title AS designation_title,
              e.role_id, r.name AS role_name, r.slug AS role_slug,
              e.manager_id, m.full_name AS manager_name,
              e.assigned_supervisor_id, sup.full_name AS supervisor_name
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN mall_floors f ON f.id = e.floor_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN mall_sections s ON s.id = e.section_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN employees m ON m.id = e.manager_id
       LEFT JOIN employees sup ON sup.id = e.assigned_supervisor_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY e.full_name ASC`, params);
        return rows.map((r) => ({
            id: Number(r.id),
            employeeCode: String(r.employee_code),
            fullName: String(r.full_name),
            email: String(r.email),
            status: String(r.status),
            locationId: r.location_id ? Number(r.location_id) : null,
            locationName: r.location_name ? String(r.location_name) : null,
            locationCode: r.location_code ? String(r.location_code) : null,
            floorId: r.floor_id ? Number(r.floor_id) : null,
            floorName: r.floor_name ? String(r.floor_name) : null,
            departmentId: r.department_id ? Number(r.department_id) : null,
            departmentName: r.department_name ? String(r.department_name) : null,
            sectionId: r.section_id ? Number(r.section_id) : null,
            sectionName: r.section_name ? String(r.section_name) : null,
            designationId: r.designation_id ? Number(r.designation_id) : null,
            designationTitle: r.designation_title ? String(r.designation_title) : null,
            roleId: Number(r.role_id),
            roleName: String(r.role_name),
            roleSlug: String(r.role_slug),
            managerId: r.manager_id ? Number(r.manager_id) : null,
            managerName: r.manager_name ? String(r.manager_name) : null,
            assignedSupervisorId: r.assigned_supervisor_id ? Number(r.assigned_supervisor_id) : null,
            supervisorName: r.supervisor_name ? String(r.supervisor_name) : null,
        }));
    }
    static async updateEmployeeMapping(user, employeeId, input, ip) {
        assertMappingAdmin(user);
        await assertLocationAccess(user, input.locationId);
        const existing = await queryOne('SELECT id, location_id, status FROM employees WHERE id = ?', [employeeId]);
        if (!existing)
            throw ApiError.notFound('Employee not found.');
        if (existing.location_id)
            await assertLocationAccess(user, Number(existing.location_id));
        if (input.floorId)
            await this.assertFloorInLocation(input.floorId, input.locationId);
        if (input.departmentId)
            await this.assertDepartmentInLocation(input.departmentId, input.locationId);
        if (input.sectionId) {
            await this.assertSectionHierarchy(input.sectionId, input.locationId, input.floorId ?? null, input.departmentId ?? null);
        }
        if (input.managerId) {
            if (input.managerId === employeeId)
                throw ApiError.badRequest('An employee cannot be their own reporting manager.');
            await this.assertValidActiveEmployee(input.managerId);
        }
        if (input.assignedSupervisorId) {
            if (input.assignedSupervisorId === employeeId)
                throw ApiError.badRequest('An employee cannot be their own assigned supervisor.');
            await this.assertValidActiveEmployee(input.assignedSupervisorId, input.locationId);
        }
        await transaction(async (conn) => {
            const sets = [
                'location_id = ?',
                'floor_id = ?',
                'department_id = ?',
                'section_id = ?',
                'designation_id = ?',
                'manager_id = ?',
                'assigned_supervisor_id = ?',
            ];
            const params = [
                input.locationId,
                input.floorId ?? null,
                input.departmentId ?? null,
                input.sectionId ?? null,
                input.designationId ?? null,
                input.managerId ?? null,
                input.assignedSupervisorId ?? null,
            ];
            if (input.roleId !== undefined) {
                sets.push('role_id = ?');
                params.push(input.roleId);
            }
            if (input.status !== undefined) {
                sets.push('status = ?');
                params.push(input.status);
                sets.push(input.status === 'inactive' ? 'deactivated_at = NOW(3)' : 'deactivated_at = NULL');
            }
            params.push(employeeId);
            await conn.execute(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, params);
            await conn.execute('INSERT IGNORE INTO employee_locations (employee_id, location_id) VALUES (?, ?)', [
                employeeId,
                input.locationId,
            ]);
        });
        await recordAudit({
            actorId: user.id,
            action: 'store_org.employee_mapping.updated',
            entityType: 'employee',
            entityId: employeeId,
            before: existing,
            after: input,
            ip,
        });
        return { ok: true };
    }
    // ------------------------------------------------------------------ Organizational Hierarchy View
    static async getHierarchy(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const [locations, floors, departments, sections, supervisors, employees] = await Promise.all([
            this.listLocations(user),
            this.listFloors(user, { locationId: filters.locationId }),
            this.listDepartments(user, { locationId: filters.locationId }),
            this.listSections(user, { locationId: filters.locationId }),
            this.listSupervisors(user, { locationId: filters.locationId }),
            this.listEmployeeMappings(user, { locationId: filters.locationId, status: 'active' }),
        ]);
        const filteredLocations = filters.locationId ? locations.filter((l) => l.id === filters.locationId) : locations;
        return {
            locations: filteredLocations.map((loc) => ({
                ...loc,
                storeSupervisors: supervisors.filter((s) => s.locationId === loc.id && s.scopeType === 'store'),
                floors: floors
                    .filter((f) => f.locationId === loc.id)
                    .map((floor) => ({
                    ...floor,
                    supervisors: supervisors.filter((s) => s.floorId === floor.id && s.scopeType === 'floor'),
                    departments: departments
                        .filter((d) => (d.locationId === loc.id || d.locationId === null) && (d.floorId === floor.id || d.floorId === null))
                        .filter((d) => d.floorId === floor.id || sections.some((sec) => sec.floorId === floor.id && sec.departmentId === d.id))
                        .map((dept) => ({
                        ...dept,
                        supervisors: supervisors.filter((s) => s.departmentId === dept.id && s.scopeType === 'department'),
                        sections: sections
                            .filter((sec) => sec.floorId === floor.id && sec.departmentId === dept.id)
                            .map((sec) => ({
                            ...sec,
                            supervisors: supervisors.filter((s) => s.sectionId === sec.id && s.scopeType === 'section'),
                            employees: employees.filter((e) => e.sectionId === sec.id),
                        })),
                    })),
                })),
            })),
        };
    }
    // ------------------------------------------------------------------ Validation Helpers
    static async assertValidActiveEmployee(employeeId, expectedLocationId) {
        const emp = await queryOne('SELECT id, status, location_id, role_id FROM employees WHERE id = ?', [employeeId]);
        if (!emp)
            throw ApiError.notFound('Employee not found.');
        if (emp.status !== 'active') {
            throw ApiError.badRequest('Inactive employees cannot be assigned as supervisors or managers.');
        }
        if (expectedLocationId && emp.location_id && Number(emp.location_id) !== expectedLocationId) {
            const multi = await queryOne('SELECT location_id FROM employee_locations WHERE employee_id = ? AND location_id = ?', [employeeId, expectedLocationId]);
            if (!multi) {
                throw ApiError.badRequest('Employee belongs to a different store location.');
            }
        }
        return { id: Number(emp.id), roleId: Number(emp.role_id) };
    }
    static async assertFloorInLocation(floorId, locationId) {
        const floor = await queryOne('SELECT id, location_id, is_active FROM mall_floors WHERE id = ?', [floorId]);
        if (!floor || !floor.is_active)
            throw ApiError.badRequest('Selected floor is invalid or inactive.');
        if (locationId && floor.location_id && Number(floor.location_id) !== locationId) {
            throw ApiError.badRequest('Selected floor does not belong to the selected store location.');
        }
    }
    static async assertDepartmentInLocation(departmentId, locationId) {
        const dept = await queryOne('SELECT id, location_id, is_active FROM departments WHERE id = ?', [departmentId]);
        if (!dept || !dept.is_active)
            throw ApiError.badRequest('Selected department is invalid or inactive.');
        if (locationId && dept.location_id && Number(dept.location_id) !== locationId) {
            throw ApiError.badRequest('Selected department does not belong to the selected store location.');
        }
    }
    static async assertSectionHierarchy(sectionId, locationId, floorId, departmentId) {
        const sec = await queryOne(`SELECT s.id, COALESCE(s.location_id, f.location_id) AS location_id, s.floor_id, s.department_id, s.is_active
       FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id WHERE s.id = ?`, [sectionId]);
        if (!sec || !sec.is_active)
            throw ApiError.badRequest('Selected section is invalid or inactive.');
        if (locationId && sec.location_id && Number(sec.location_id) !== locationId) {
            throw ApiError.badRequest('Selected section does not belong to the selected store location.');
        }
        if (floorId && sec.floor_id && Number(sec.floor_id) !== floorId) {
            throw ApiError.badRequest('Selected section does not belong to the selected floor.');
        }
        if (departmentId && sec.department_id && Number(sec.department_id) !== departmentId) {
            throw ApiError.badRequest('Selected section does not belong to the selected department.');
        }
    }
}
//# sourceMappingURL=StoreOrgService.js.map