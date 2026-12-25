import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertDepartmentAccess, assertFloorAccess, assertLocationAccess, assertSectionAccess, rawAllowedLocationIds, structuralScope, } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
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
/** Tells open clients (Employee Master dropdowns, structure pages) to reload master data. */
function structureChanged(kind, id) {
    broadcastEvent('org:structure-updated', { kind, id });
}
export class StoreOrgService {
    // ------------------------------------------------------------------ Locations
    static async listLocations(user, options = {}) {
        const allowed = await rawAllowedLocationIds(user);
        const clauses = [];
        // Archived (deleted) locations keep a "~id" suffix on their code and stay hidden.
        clauses.push(options.includeInactive ? "l.code NOT LIKE '%~%'" : 'l.is_active = 1');
        if (allowed !== null) {
            clauses.push(allowed.length > 0 ? `l.id IN (${allowed.map(() => '?').join(',')})` : '1 = 0');
        }
        const where = `WHERE ${clauses.join(' AND ')}`;
        const rows = await query(`SELECT l.id, l.name, l.code, l.city, l.state, l.address, l.is_active, l.updated_at,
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
            address: r.address ? String(r.address) : null,
            isActive: Boolean(r.is_active),
            updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : null,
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
        const location = await queryOne('SELECT is_active FROM locations WHERE id = ?', [input.locationId]);
        if (!location)
            throw ApiError.notFound('Location not found.');
        if (!Number(location.is_active))
            throw ApiError.badRequest('Activate this location before adding floors to it.');
        const code = input.code.trim().toUpperCase();
        const dup = await queryOne('SELECT id FROM mall_floors WHERE location_id = ? AND code = ?', [input.locationId, code]);
        if (dup)
            throw ApiError.conflict(`Floor code "${code}" already exists in this store.`);
        await this.assertUniqueFloorName(input.locationId, input.name, null);
        if (input.supervisorEmployeeId) {
            await this.assertValidActiveEmployee(input.supervisorEmployeeId, input.locationId);
        }
        const res = await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, supervisor_employee_id, is_active) VALUES (?, ?, ?, ?, ?, 1)', [input.locationId, input.name.trim(), code, input.sortOrder ?? 1, input.supervisorEmployeeId ?? null]);
        await recordAudit({ actorId: user.id, action: 'store_org.floor.created', entityType: 'mall_floor', entityId: res.insertId, after: input, ip });
        structureChanged('floor', res.insertId);
        return { id: res.insertId };
    }
    static async updateFloor(user, floorId, input, ip) {
        assertOrgAdmin(user);
        await assertFloorAccess(user, floorId);
        const existing = await queryOne('SELECT id, location_id, code, is_active FROM mall_floors WHERE id = ?', [floorId]);
        if (!existing)
            throw ApiError.notFound('Floor not found.');
        if (input.name !== undefined)
            await this.assertUniqueFloorName(existing.location_id, input.name, floorId);
        // Deactivating through PATCH must obey the same rules as DELETE unless force is requested.
        if (input.isActive === false && Number(existing.is_active) && !input.force)
            await this.assertFloorCanDeactivate(floorId);
        if (input.isActive === true && !Number(existing.is_active) && existing.location_id) {
            const loc = await queryOne('SELECT is_active FROM locations WHERE id = ?', [existing.location_id]);
            if (!loc || !Number(loc.is_active))
                throw ApiError.badRequest('Activate the floor\'s location first.');
        }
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
        if (input.isActive === false && input.force) {
            await transaction(async (conn) => {
                await conn.execute('UPDATE employees SET floor_id = NULL, section_id = NULL WHERE floor_id = ?', [floorId]);
                await conn.execute('UPDATE mall_sections SET is_active = 0 WHERE floor_id = ?', [floorId]);
                await conn.execute(`UPDATE mall_floors SET ${sets.join(', ')} WHERE id = ?`, params);
            });
            broadcastEvent('employees:updated', { floorId });
        }
        else {
            await execute(`UPDATE mall_floors SET ${sets.join(', ')} WHERE id = ?`, params);
        }
        const action = input.isActive === false
            ? 'store_org.floor.deactivated'
            : input.isActive === true && !Number(existing.is_active) ? 'store_org.floor.activated' : 'store_org.floor.updated';
        await recordAudit({ actorId: user.id, action, entityType: 'mall_floor', entityId: floorId, before: existing, after: input, ip });
        structureChanged('floor', floorId);
        return { ok: true };
    }
    static async deleteFloor(user, floorId, ip, force = false) {
        assertOrgAdmin(user);
        await assertFloorAccess(user, floorId);
        if (!force) {
            await this.assertFloorCanDeactivate(floorId);
        }
        const outcome = await transaction(async (conn) => {
            if (force) {
                await conn.execute('UPDATE employees SET floor_id = NULL, section_id = NULL WHERE floor_id = ?', [floorId]);
                await conn.execute('UPDATE mall_sections SET is_active = 0 WHERE floor_id = ?', [floorId]);
            }
            else {
                await conn.execute('UPDATE employees SET floor_id = NULL WHERE floor_id = ? AND status <> \'active\'', [floorId]);
            }
            try {
                await conn.query('SAVEPOINT before_floor_delete');
                await conn.execute('DELETE FROM mall_floors WHERE id = ?', [floorId]);
                return 'removed';
            }
            catch (err) {
                const code = err.code;
                if (code !== 'ER_ROW_IS_REFERENCED_2' && code !== 'ER_ROW_IS_REFERENCED')
                    throw err;
                await conn.query('ROLLBACK TO SAVEPOINT before_floor_delete');
                await conn.execute('UPDATE mall_floors SET is_active = 0 WHERE id = ?', [floorId]);
                return 'archived';
            }
        });
        if (force)
            broadcastEvent('employees:updated', { floorId });
        await recordAudit({ actorId: user.id, action: 'store_org.floor.deleted', entityType: 'mall_floor', entityId: floorId, after: { force, outcome }, ip });
        structureChanged('floor', floorId);
        return { ok: true, outcome };
    }
    static async assertFloorCanDeactivate(floorId) {
        const activeEmp = await queryOne("SELECT COUNT(*) AS cnt FROM employees WHERE floor_id = ? AND status = 'active'", [floorId]);
        if (Number(activeEmp?.cnt ?? 0) > 0) {
            throw ApiError.conflict(`${activeEmp?.cnt} active employee(s) are assigned to this floor. Move them before deactivating it.`);
        }
        const activeSections = await queryOne('SELECT COUNT(*) AS cnt FROM mall_sections WHERE floor_id = ? AND is_active = 1', [floorId]);
        if (Number(activeSections?.cnt ?? 0) > 0) {
            throw ApiError.conflict(`This floor still has ${activeSections?.cnt} active section(s). Deactivate or move them first.`);
        }
    }
    static async assertUniqueFloorName(locationId, name, excludeId) {
        const dup = await queryOne('SELECT id FROM mall_floors WHERE COALESCE(location_id, 0) = COALESCE(?, 0) AND LOWER(name) = LOWER(?) AND id <> ?', [locationId, name.trim(), excludeId ?? 0]);
        if (dup)
            throw ApiError.conflict(`A floor named "${name.trim()}" already exists in this store.`);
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
        structureChanged('department', res.insertId);
        return { id: res.insertId };
    }
    static async updateDepartment(user, departmentId, input, ip) {
        assertOrgAdmin(user);
        await assertDepartmentAccess(user, departmentId);
        const existing = await queryOne('SELECT id, location_id, is_active FROM departments WHERE id = ?', [departmentId]);
        if (!existing)
            throw ApiError.notFound('Department not found.');
        if (input.isActive === false && Number(existing.is_active))
            await this.assertDepartmentCanDeactivate(departmentId);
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
        const action = input.isActive === false
            ? 'store_org.department.deactivated'
            : input.isActive === true && !Number(existing.is_active) ? 'store_org.department.activated' : 'store_org.department.updated';
        await recordAudit({ actorId: user.id, action, entityType: 'department', entityId: departmentId, before: existing, after: input, ip });
        structureChanged('department', departmentId);
        return { ok: true };
    }
    static async deleteDepartment(user, departmentId, ip, force = false) {
        assertOrgAdmin(user);
        await assertDepartmentAccess(user, departmentId);
        if (!force) {
            await this.assertDepartmentCanDeactivate(departmentId);
        }
        const outcome = await transaction(async (conn) => {
            if (force) {
                await conn.execute('UPDATE employees SET department_id = NULL WHERE department_id = ?', [departmentId]);
                await conn.execute('UPDATE mall_sections SET department_id = NULL WHERE department_id = ?', [departmentId]);
            }
            else {
                await conn.execute('UPDATE employees SET department_id = NULL WHERE department_id = ? AND status <> \'active\'', [departmentId]);
            }
            try {
                await conn.query('SAVEPOINT before_dept_delete');
                await conn.execute('DELETE FROM departments WHERE id = ?', [departmentId]);
                return 'removed';
            }
            catch (err) {
                const code = err.code;
                if (code !== 'ER_ROW_IS_REFERENCED_2' && code !== 'ER_ROW_IS_REFERENCED')
                    throw err;
                await conn.query('ROLLBACK TO SAVEPOINT before_dept_delete');
                await conn.execute('UPDATE departments SET is_active = 0 WHERE id = ?', [departmentId]);
                return 'archived';
            }
        });
        if (force) {
            broadcastEvent('employees:updated', { departmentId });
            broadcastEvent('departments:updated', { departmentId });
        }
        await recordAudit({ actorId: user.id, action: 'store_org.department.deleted', entityType: 'department', entityId: departmentId, after: { force, outcome }, ip });
        structureChanged('department', departmentId);
        return { ok: true, outcome };
    }
    static async assertDepartmentCanDeactivate(departmentId) {
        const activeEmp = await queryOne("SELECT COUNT(*) AS cnt FROM employees WHERE department_id = ? AND status = 'active'", [departmentId]);
        if (Number(activeEmp?.cnt ?? 0) > 0) {
            throw ApiError.conflict('Cannot deactivate a department that still has active employees assigned.');
        }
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
        const floor = await queryOne('SELECT id, location_id, is_active FROM mall_floors WHERE id = ?', [input.floorId]);
        if (!floor)
            throw ApiError.notFound('Floor not found.');
        if (!Number(floor.is_active))
            throw ApiError.badRequest('Sections can only be added to an active floor.');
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
            throw ApiError.conflict(`Section code "${code}" is already used. Section codes are unique across all stores; prefix it with the store code, e.g. BEL-${code}.`);
        await this.assertUniqueSectionName(input.floorId, input.name, null);
        const res = await execute('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, supervisor_employee_id, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)', [resolvedLocationId, input.floorId, input.departmentId ?? null, input.name.trim(), code, input.supervisorEmployeeId ?? null]);
        await recordAudit({ actorId: user.id, action: 'store_org.section.created', entityType: 'mall_section', entityId: res.insertId, after: input, ip });
        structureChanged('section', res.insertId);
        return { id: res.insertId };
    }
    static async updateSection(user, sectionId, input, ip) {
        assertOrgAdmin(user);
        await assertSectionAccess(user, sectionId);
        const existing = await queryOne(`SELECT s.id, COALESCE(s.location_id, f.location_id) AS location_id, s.floor_id, s.is_active, s.name
       FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id WHERE s.id = ?`, [sectionId]);
        if (!existing)
            throw ApiError.notFound('Section not found.');
        const targetFloorId = input.floorId ?? (existing.floor_id ? Number(existing.floor_id) : null);
        if (input.isActive === false && Number(existing.is_active))
            await this.assertSectionCanDeactivate(sectionId);
        if (input.isActive === true && !Number(existing.is_active) && targetFloorId) {
            const floor = await queryOne('SELECT is_active FROM mall_floors WHERE id = ?', [targetFloorId]);
            if (!floor || !Number(floor.is_active))
                throw ApiError.badRequest('Activate the section\'s floor first.');
        }
        if ((input.name !== undefined || input.floorId !== undefined) && targetFloorId) {
            await this.assertUniqueSectionName(targetFloorId, input.name ?? existing.name, sectionId);
        }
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
                throw ApiError.conflict(`Section code "${code}" is already used. Section codes are unique across all stores.`);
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
        const floorMoved = input.floorId !== undefined && Number(input.floorId) !== Number(existing.floor_id ?? 0);
        const movedEmployeeIds = await transaction(async (conn) => {
            await conn.execute(`UPDATE mall_sections SET ${sets.join(', ')} WHERE id = ?`, params);
            if (!floorMoved)
                return [];
            // Employees follow their section to its new floor so floor and section never disagree.
            const [rows] = await conn.query('SELECT id FROM employees WHERE section_id = ?', [sectionId]);
            const ids = rows.map((r) => Number(r.id));
            if (ids.length)
                await conn.execute('UPDATE employees SET floor_id = ? WHERE section_id = ?', [input.floorId, sectionId]);
            return ids;
        });
        const action = input.isActive === false
            ? 'store_org.section.deactivated'
            : input.isActive === true && !Number(existing.is_active) ? 'store_org.section.activated' : 'store_org.section.updated';
        await recordAudit({
            actorId: user.id,
            action,
            entityType: 'mall_section',
            entityId: sectionId,
            before: existing,
            after: floorMoved ? { ...input, employeesMovedToFloor: movedEmployeeIds } : input,
            ip,
        });
        structureChanged('section', sectionId);
        if (movedEmployeeIds.length)
            broadcastEvent('employees:updated', { sectionId, movedCount: movedEmployeeIds.length });
        return { ok: true, employeesMoved: movedEmployeeIds.length };
    }
    static async deleteSection(user, sectionId, ip, force = false) {
        assertOrgAdmin(user);
        await assertSectionAccess(user, sectionId);
        if (!force) {
            await this.assertSectionCanDeactivate(sectionId);
        }
        const outcome = await transaction(async (conn) => {
            if (force) {
                await conn.execute('UPDATE employees SET section_id = NULL WHERE section_id = ?', [sectionId]);
            }
            else {
                await conn.execute('UPDATE employees SET section_id = NULL WHERE section_id = ? AND status <> \'active\'', [sectionId]);
            }
            try {
                await conn.query('SAVEPOINT before_section_delete');
                await conn.execute('DELETE FROM mall_sections WHERE id = ?', [sectionId]);
                return 'removed';
            }
            catch (err) {
                const code = err.code;
                if (code !== 'ER_ROW_IS_REFERENCED_2' && code !== 'ER_ROW_IS_REFERENCED')
                    throw err;
                await conn.query('ROLLBACK TO SAVEPOINT before_section_delete');
                await conn.execute('UPDATE mall_sections SET is_active = 0 WHERE id = ?', [sectionId]);
                return 'archived';
            }
        });
        if (force)
            broadcastEvent('employees:updated', { sectionId });
        await recordAudit({ actorId: user.id, action: 'store_org.section.deleted', entityType: 'mall_section', entityId: sectionId, after: { force, outcome }, ip });
        structureChanged('section', sectionId);
        return { ok: true, outcome };
    }
    static async assertSectionCanDeactivate(sectionId) {
        const activeEmp = await queryOne("SELECT COUNT(*) AS cnt FROM employees WHERE section_id = ? AND status = 'active'", [sectionId]);
        if (Number(activeEmp?.cnt ?? 0) > 0) {
            throw ApiError.conflict('Cannot deactivate a section that still has active employees assigned.');
        }
    }
    static async assertUniqueSectionName(floorId, name, excludeId) {
        const dup = await queryOne('SELECT id FROM mall_sections WHERE floor_id = ? AND LOWER(name) = LOWER(?) AND id <> ?', [floorId, name.trim(), excludeId ?? 0]);
        if (dup)
            throw ApiError.conflict(`A section named "${name.trim()}" already exists on this floor.`);
    }
    static async importSections(user, input, ip) {
        assertOrgAdmin(user);
        let resolvedLocationId = input.locationId ?? null;
        let singleFloor = null;
        if (input.floorId) {
            const floor = await queryOne('SELECT id, location_id, name, code, is_active FROM mall_floors WHERE id = ?', [input.floorId]);
            if (!floor || !Number(floor.is_active))
                throw ApiError.badRequest('Select an active floor.');
            singleFloor = floor;
            resolvedLocationId = resolvedLocationId ?? (floor.location_id ? Number(floor.location_id) : null);
        }
        if (resolvedLocationId) {
            await assertLocationAccess(user, resolvedLocationId);
            if (input.floorId)
                await this.assertFloorInLocation(input.floorId, resolvedLocationId);
        }
        if (input.departmentId) {
            await this.assertDepartmentInLocation(input.departmentId, resolvedLocationId);
        }
        const activeFloors = singleFloor
            ? [singleFloor]
            : await query(resolvedLocationId
                ? 'SELECT id, location_id, name, code FROM mall_floors WHERE location_id = ? AND is_active = 1 ORDER BY sort_order, id'
                : 'SELECT id, location_id, name, code FROM mall_floors WHERE is_active = 1 ORDER BY sort_order, id', resolvedLocationId ? [resolvedLocationId] : []);
        if (activeFloors.length === 0) {
            throw ApiError.badRequest('No active floors found for the selected location. Add at least one floor first.');
        }
        const locRow = resolvedLocationId
            ? await queryOne('SELECT code FROM locations WHERE id = ?', [resolvedLocationId])
            : null;
        const locPrefix = (locRow?.code || 'STR').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 4);
        const created = [];
        const skipped = [];
        for (const raw of input.items) {
            const name = raw.name?.trim();
            if (!name || name.length < 2) {
                if (name)
                    skipped.push({ name, reason: 'Name too short' });
                continue;
            }
            let targetFloors = activeFloors;
            if (!singleFloor && raw.floor?.trim()) {
                const fKey = raw.floor.trim().toLowerCase();
                const matched = activeFloors.filter((f) => f.name.toLowerCase() === fKey || f.code.toLowerCase() === fKey);
                if (matched.length > 0)
                    targetFloors = matched;
            }
            for (const fl of targetFloors) {
                const existingByName = await queryOne('SELECT id FROM mall_sections WHERE floor_id = ? AND LOWER(name) = LOWER(?)', [fl.id, name]);
                if (existingByName) {
                    skipped.push({ name, reason: 'Already exists on this floor' });
                    continue;
                }
                let code = (raw.code || '')
                    .trim()
                    .toUpperCase()
                    .replace(/[^A-Z0-9_-]/g, '');
                if (!code) {
                    const slug = name
                        .toUpperCase()
                        .replace(/[^A-Z0-9]+/g, '-')
                        .replace(/^-+|-+$/g, '')
                        .slice(0, 14);
                    code = `${locPrefix}-${slug || 'SEC'}`.slice(0, 24);
                }
                let uniqueCode = code;
                let suffix = 1;
                while (await queryOne('SELECT id FROM mall_sections WHERE code = ?', [uniqueCode])) {
                    const tag = `-${suffix++}`;
                    uniqueCode = `${code.slice(0, 24 - tag.length)}${tag}`;
                }
                const secLocId = resolvedLocationId ?? (fl.location_id ? Number(fl.location_id) : null);
                const res = await execute(`INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, is_active)
           VALUES (?, ?, ?, ?, ?, 1)`, [secLocId, fl.id, input.departmentId ?? null, name.slice(0, 120), uniqueCode]);
                created.push({ id: res.insertId, name, code: uniqueCode });
            }
        }
        if (created.length > 0) {
            await recordAudit({
                actorId: user.id,
                action: 'store_org.section.imported',
                entityType: 'mall_section',
                entityId: created[0].id,
                after: { floorId: input.floorId ?? null, allFloors: Boolean(input.allFloors || !input.floorId), createdCount: created.length, skippedCount: skipped.length },
                ip,
            });
            structureChanged('section', created[0].id);
        }
        return {
            ok: true,
            createdCount: created.length,
            skippedCount: skipped.length,
            created,
            skipped,
        };
    }
    static async importSectionsFromFile(user, buffer, options, ip) {
        const ExcelJS = (await import('exceljs')).default;
        const wb = new ExcelJS.Workbook();
        try {
            await wb.xlsx.load(buffer);
        }
        catch {
            // Fallback: parse as UTF-8 CSV
            const text = buffer.toString('utf8');
            const lines = text
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean);
            const items = [];
            for (let i = 0; i < lines.length; i++) {
                const parts = lines[i].split(',').map((p) => p.replace(/^"|"$/g, '').trim());
                const name = parts[0] || '';
                if (i === 0 && /^(name|section|section name)$/i.test(name))
                    continue;
                if (name)
                    items.push({ name, code: parts[1] || undefined, floor: parts[2] || undefined });
            }
            return this.importSections(user, { ...options, items }, ip);
        }
        const ws = wb.worksheets[0];
        if (!ws)
            throw ApiError.badRequest('Uploaded workbook has no sheets.');
        const cellText = (val) => {
            if (val === null || val === undefined)
                return '';
            if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean')
                return String(val).trim();
            if (typeof val === 'object') {
                const obj = val;
                if (Array.isArray(obj.richText))
                    return obj.richText.map((r) => r.text ?? '').join('').trim();
                if (typeof obj.text === 'string')
                    return obj.text.trim();
                if (obj.result !== undefined)
                    return cellText(obj.result);
            }
            return '';
        };
        const headerRow = ws.getRow(1);
        let nameCol = 0;
        let codeCol = 0;
        let floorCol = 0;
        let hasHeader = false;
        headerRow.eachCell((cell, colNumber) => {
            const val = cellText(cell.value).toLowerCase();
            if (['name', 'section', 'sections', 'section name', 'section_name', 'sectionname', 'title'].includes(val)) {
                nameCol = colNumber;
                hasHeader = true;
            }
            else if (['code', 'section code', 'section_code', 'sectioncode'].includes(val)) {
                codeCol = colNumber;
                hasHeader = true;
            }
            else if (['floor', 'floors', 'floor name', 'floor_name', 'floor code', 'floor_code'].includes(val)) {
                floorCol = colNumber;
                hasHeader = true;
            }
        });
        if (!nameCol) {
            // Fallback when header is missing or non-standard: if col 1 is serial numbers and col 2 has text, use col 2.
            const r1c1 = cellText(ws.getRow(1).getCell(1).value);
            const r2c1 = cellText(ws.getRow(2).getCell(1).value);
            const r2c2 = cellText(ws.getRow(2).getCell(2).value);
            if (/^(s\.?no\.?|sl\.?|#|sr\.?\s*no\.?)$/i.test(r1c1) || (/^\d+$/.test(r2c1) && r2c2 && !/^\d+$/.test(r2c2))) {
                nameCol = 2;
                if (/^(s\.?no\.?|sl\.?|#|sr\.?\s*no\.?)$/i.test(r1c1))
                    hasHeader = true;
            }
            else {
                nameCol = 1;
            }
        }
        const items = [];
        ws.eachRow((row, rowNumber) => {
            if (hasHeader && rowNumber === 1)
                return;
            const name = cellText(row.getCell(nameCol).value);
            const code = codeCol > 0 ? cellText(row.getCell(codeCol).value) : '';
            const floor = floorCol > 0 ? cellText(row.getCell(floorCol).value) : '';
            if (name && !/^(name|section|sections|section name)$/i.test(name)) {
                items.push({ name, code: code || undefined, floor: floor || undefined });
            }
        });
        if (items.length === 0)
            throw ApiError.badRequest('No section names found in the uploaded file.');
        return this.importSections(user, { ...options, items }, ip);
    }
    static extractCellText(val) {
        if (val === null || val === undefined)
            return '';
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean')
            return String(val).trim();
        if (typeof val === 'object') {
            const obj = val;
            if (Array.isArray(obj.richText))
                return obj.richText.map((r) => r.text ?? '').join('').trim();
            if (typeof obj.text === 'string')
                return obj.text.trim();
            if (obj.result !== undefined)
                return this.extractCellText(obj.result);
        }
        return '';
    }
    static async parseSpreadsheetItems(buffer, nameHeaders, codeHeaders) {
        const ExcelJS = (await import('exceljs')).default;
        const wb = new ExcelJS.Workbook();
        try {
            await wb.xlsx.load(buffer);
        }
        catch {
            const text = buffer.toString('utf8');
            const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            const items = [];
            for (let i = 0; i < lines.length; i++) {
                const parts = lines[i].split(',').map((p) => p.replace(/^"|"$/g, '').trim());
                const name = parts[0] || '';
                if (i === 0 && nameHeaders.includes(name.toLowerCase()))
                    continue;
                if (name)
                    items.push({ name, code: parts[1] || undefined });
            }
            return items;
        }
        const ws = wb.worksheets[0];
        if (!ws)
            throw ApiError.badRequest('Uploaded workbook has no sheets.');
        const headerRow = ws.getRow(1);
        let nameCol = 0;
        let codeCol = 0;
        let hasHeader = false;
        headerRow.eachCell((cell, colNumber) => {
            const val = this.extractCellText(cell.value).toLowerCase();
            if (nameHeaders.includes(val)) {
                nameCol = colNumber;
                hasHeader = true;
            }
            else if (codeHeaders.includes(val)) {
                codeCol = colNumber;
                hasHeader = true;
            }
        });
        if (!nameCol) {
            const r1c1 = this.extractCellText(ws.getRow(1).getCell(1).value);
            const r2c1 = this.extractCellText(ws.getRow(2).getCell(1).value);
            const r2c2 = this.extractCellText(ws.getRow(2).getCell(2).value);
            if (/^(s\.?no\.?|sl\.?|#|sr\.?\s*no\.?)$/i.test(r1c1) || (/^\d+$/.test(r2c1) && r2c2 && !/^\d+$/.test(r2c2))) {
                nameCol = 2;
                if (/^(s\.?no\.?|sl\.?|#|sr\.?\s*no\.?)$/i.test(r1c1))
                    hasHeader = true;
            }
            else {
                nameCol = 1;
            }
        }
        const items = [];
        ws.eachRow((row, rowNumber) => {
            if (hasHeader && rowNumber === 1)
                return;
            const name = this.extractCellText(row.getCell(nameCol).value);
            const code = codeCol > 0 ? this.extractCellText(row.getCell(codeCol).value) : '';
            if (name && !nameHeaders.includes(name.toLowerCase())) {
                items.push({ name, code: code || undefined });
            }
        });
        return items;
    }
    static async importFloors(user, input, ip) {
        assertOrgAdmin(user);
        const targetLocs = input.locationId
            ? await query('SELECT id, code FROM locations WHERE id = ? AND is_active = 1', [input.locationId])
            : await query('SELECT id, code FROM locations WHERE is_active = 1 ORDER BY id');
        if (targetLocs.length === 0)
            throw ApiError.badRequest('No active store location found.');
        const created = [];
        const skipped = [];
        for (const loc of targetLocs) {
            await assertLocationAccess(user, loc.id);
            let order = 1;
            for (const raw of input.items) {
                const name = raw.name?.trim();
                if (!name || name.length < 2)
                    continue;
                const dup = await queryOne('SELECT id FROM mall_floors WHERE location_id = ? AND LOWER(name) = LOWER(?)', [loc.id, name]);
                if (dup) {
                    skipped.push({ name, reason: `Already exists in ${loc.code}` });
                    continue;
                }
                let code = (raw.code || '')
                    .trim()
                    .toUpperCase()
                    .replace(/[^A-Z0-9_-]/g, '');
                if (!code) {
                    code = name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8) || `FL${order}`;
                }
                let uniqueCode = code.slice(0, 24);
                let s = 1;
                while (await queryOne('SELECT id FROM mall_floors WHERE location_id = ? AND code = ?', [loc.id, uniqueCode])) {
                    const tag = `${s++}`;
                    uniqueCode = `${code.slice(0, 24 - tag.length)}${tag}`;
                }
                const res = await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, ?, 1)', [loc.id, name.slice(0, 120), uniqueCode, order++]);
                created.push({ id: res.insertId, name, code: uniqueCode });
            }
        }
        if (created.length > 0) {
            await recordAudit({ actorId: user.id, action: 'store_org.floor.imported', entityType: 'mall_floor', entityId: created[0].id, after: { createdCount: created.length }, ip });
            structureChanged('floor', created[0].id);
        }
        return { ok: true, createdCount: created.length, skippedCount: skipped.length, created, skipped };
    }
    static async importFloorsFromFile(user, buffer, locationId, ip) {
        const items = await this.parseSpreadsheetItems(buffer, ['name', 'floor', 'floors', 'floor name', 'floor_name', 'title'], ['code', 'floor code', 'floor_code']);
        if (items.length === 0)
            throw ApiError.badRequest('No floor names found in the uploaded file.');
        return this.importFloors(user, { locationId, items }, ip);
    }
    static async importDepartments(user, input, ip) {
        assertOrgAdmin(user);
        if (input.locationId)
            await assertLocationAccess(user, input.locationId);
        const locRow = input.locationId
            ? await queryOne('SELECT code FROM locations WHERE id = ?', [input.locationId])
            : null;
        const prefix = (locRow?.code || 'DEPT').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 4);
        const created = [];
        const skipped = [];
        for (const raw of input.items) {
            const name = raw.name?.trim();
            if (!name || name.length < 2)
                continue;
            const dup = input.locationId
                ? await queryOne('SELECT id FROM departments WHERE location_id = ? AND LOWER(name) = LOWER(?)', [input.locationId, name])
                : await queryOne('SELECT id FROM departments WHERE location_id IS NULL AND LOWER(name) = LOWER(?)', [name]);
            if (dup) {
                skipped.push({ name, reason: 'Already exists' });
                continue;
            }
            let code = (raw.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
            if (!code) {
                const slug = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 14);
                code = `${prefix}-${slug || 'DEPT'}`.slice(0, 24);
            }
            let uniqueCode = code;
            let s = 1;
            while (await queryOne('SELECT id FROM departments WHERE code = ?', [uniqueCode])) {
                const tag = `-${s++}`;
                uniqueCode = `${code.slice(0, 24 - tag.length)}${tag}`;
            }
            const res = await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [name.slice(0, 120), uniqueCode, input.locationId ?? null]);
            created.push({ id: res.insertId, name, code: uniqueCode });
        }
        if (created.length > 0) {
            await recordAudit({ actorId: user.id, action: 'store_org.department.imported', entityType: 'department', entityId: created[0].id, after: { createdCount: created.length }, ip });
            structureChanged('department', created[0].id);
        }
        return { ok: true, createdCount: created.length, skippedCount: skipped.length, created, skipped };
    }
    static async importDepartmentsFromFile(user, buffer, locationId, ip) {
        const items = await this.parseSpreadsheetItems(buffer, ['name', 'department', 'departments', 'department name', 'department_name', 'title'], ['code', 'department code', 'department_code', 'dept code']);
        if (items.length === 0)
            throw ApiError.badRequest('No department names found in the uploaded file.');
        return this.importDepartments(user, { locationId, items }, ip);
    }
    static async importDesignations(user, input, ip) {
        if (!user.permissions.includes('org.manage') && user.roleSlug !== 'super_admin' && (user.roleLevel ?? 0) < 90) {
            throw ApiError.forbidden('You do not have permission to import designations.');
        }
        const created = [];
        const skipped = [];
        for (const raw of input.items) {
            const title = raw.name?.trim();
            if (!title || title.length < 2)
                continue;
            const dup = await queryOne('SELECT id FROM designations WHERE LOWER(title) = LOWER(?)', [title]);
            if (dup) {
                skipped.push({ name: title, reason: 'Already exists' });
                continue;
            }
            let code = (raw.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
            if (!code) {
                code = `DES-${title.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 14)}`.slice(0, 24);
            }
            let uniqueCode = code;
            let s = 1;
            while (await queryOne('SELECT id FROM designations WHERE code = ?', [uniqueCode])) {
                const tag = `-${s++}`;
                uniqueCode = `${code.slice(0, 24 - tag.length)}${tag}`;
            }
            const res = await execute('INSERT INTO designations (title, code, level, is_active) VALUES (?, ?, 5, 1)', [title.slice(0, 120), uniqueCode]);
            created.push({ id: res.insertId, name: title, code: uniqueCode });
        }
        if (created.length > 0) {
            await recordAudit({ actorId: user.id, action: 'designation.imported', entityType: 'designation', entityId: created[0].id, after: { createdCount: created.length }, ip });
            broadcastEvent('org:structure-updated', { kind: 'designation', id: created[0].id });
        }
        return { ok: true, createdCount: created.length, skippedCount: skipped.length, created, skipped };
    }
    static async importDesignationsFromFile(user, buffer, ip) {
        const items = await this.parseSpreadsheetItems(buffer, ['name', 'title', 'designation', 'designations', 'designation title', 'designation_name'], ['code', 'designation code', 'designation_code']);
        if (items.length === 0)
            throw ApiError.badRequest('No designation names found in the uploaded file.');
        return this.importDesignations(user, { items }, ip);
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
                    // Sections not tied to a department used to vanish from this view.
                    unassignedSections: sections
                        .filter((sec) => sec.floorId === floor.id && sec.departmentId === null)
                        .map((sec) => ({
                        ...sec,
                        supervisors: supervisors.filter((s) => s.sectionId === sec.id && s.scopeType === 'section'),
                        employees: employees.filter((e) => e.sectionId === sec.id),
                    })),
                })),
            })),
        };
    }
    // ------------------------------------------------------------------ Designations
    /** Designations usable in the user's permitted locations (unlinked ones apply everywhere). */
    static async listDesignations(user, options = {}) {
        const allowed = await allowedLocationIds(user);
        const clauses = [];
        const params = [];
        if (!options.includeInactive)
            clauses.push('g.is_active = 1');
        if (allowed !== null) {
            const marks = allowed.length ? allowed.map(() => '?').join(',') : 'NULL';
            clauses.push(`(NOT EXISTS (SELECT 1 FROM designation_locations dl WHERE dl.designation_id = g.id)
                     OR EXISTS (SELECT 1 FROM designation_locations dl WHERE dl.designation_id = g.id AND dl.location_id IN (${marks})))`);
            params.push(...allowed);
        }
        const empScope = allowed === null ? '' : allowed.length ? `AND e.location_id IN (${allowed.map(() => '?').join(',')})` : 'AND 1 = 0';
        const rows = await query(`SELECT g.id, g.title, g.code, g.level, g.employment_category, g.description, g.is_active, g.updated_at,
              g.department_id, d.name AS department_name,
              (SELECT GROUP_CONCAT(dl.location_id) FROM designation_locations dl WHERE dl.designation_id = g.id) AS location_ids,
              (SELECT COUNT(*) FROM employees e WHERE e.designation_id = g.id AND e.status = 'active' ${empScope}) AS employee_count
       FROM designations g
       LEFT JOIN departments d ON d.id = g.department_id
       ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
       ORDER BY g.is_active DESC, g.level DESC, g.title ASC`, [...(allowed ?? []), ...params]);
        return rows.map((r) => ({
            id: Number(r.id),
            title: String(r.title),
            code: r.code ? String(r.code) : null,
            level: Number(r.level ?? 1),
            employmentCategory: r.employment_category ? String(r.employment_category) : null,
            description: r.description ? String(r.description) : null,
            isActive: Boolean(r.is_active),
            departmentId: r.department_id ? Number(r.department_id) : null,
            departmentName: r.department_name ? String(r.department_name) : null,
            locationIds: r.location_ids ? String(r.location_ids).split(',').map(Number) : [],
            employeeCount: Number(r.employee_count ?? 0),
            updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : null,
        }));
    }
    // ------------------------------------------------------------------ Management dashboard
    /**
     * Counts and the Location → Floor → Section tree for the Floor & Section
     * Management overview, limited to the user's permitted locations.
     */
    static async getManagementSummary(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const [allLocations, floors, sections, departments, designations] = await Promise.all([
            this.listLocations(user, { includeInactive: true }),
            this.listFloors(user, { locationId: filters.locationId, includeInactive: true }),
            this.listSections(user, { locationId: filters.locationId, includeInactive: true }),
            this.listDepartments(user, { locationId: filters.locationId }),
            this.listDesignations(user),
        ]);
        const locations = filters.locationId ? allLocations.filter((l) => l.id === filters.locationId) : allLocations;
        const locationIds = locations.map((l) => l.id);
        const allowed = await allowedLocationIds(user);
        const empClauses = ["e.status = 'active'"];
        const empParams = [];
        if (filters.locationId) {
            empClauses.push('e.location_id = ?');
            empParams.push(filters.locationId);
        }
        else if (allowed !== null) {
            empClauses.push(locationIds.length ? `e.location_id IN (${locationIds.map(() => '?').join(',')})` : '1 = 0');
            empParams.push(...locationIds);
        }
        const where = empClauses.join(' AND ');
        const [byLocation, byFloor] = await Promise.all([
            query(`SELECT e.location_id, COUNT(*) AS total,
                SUM(CASE WHEN e.floor_id IS NULL THEN 1 ELSE 0 END) AS no_floor,
                SUM(CASE WHEN e.section_id IS NULL THEN 1 ELSE 0 END) AS no_section
         FROM employees e WHERE ${where} GROUP BY e.location_id`, empParams),
            query(`SELECT e.floor_id, COUNT(*) AS no_section
         FROM employees e WHERE ${where} AND e.floor_id IS NOT NULL AND e.section_id IS NULL GROUP BY e.floor_id`, empParams),
        ]);
        const locStats = new Map(byLocation.map((r) => [r.location_id === null ? 0 : Number(r.location_id), r]));
        const floorNoSection = new Map(byFloor.map((r) => [Number(r.floor_id), Number(r.no_section)]));
        const sum = (key) => byLocation.reduce((acc, r) => acc + Number(r[key] ?? 0), 0);
        return {
            totals: {
                locations: locations.filter((l) => l.isActive).length,
                inactiveLocations: locations.filter((l) => !l.isActive).length,
                floors: floors.filter((f) => f.isActive).length,
                sections: sections.filter((s) => s.isActive).length,
                departments: departments.length,
                designations: designations.length,
                activeEmployees: sum('total'),
                withoutFloor: sum('no_floor'),
                withoutSection: sum('no_section'),
                withoutLocation: Number(locStats.get(0)?.total ?? 0),
            },
            locations: locations.map((loc) => {
                const stats = locStats.get(loc.id);
                return {
                    id: loc.id,
                    code: loc.code,
                    name: loc.name,
                    city: loc.city,
                    isActive: loc.isActive,
                    activeEmployees: Number(stats?.total ?? 0),
                    withoutFloor: Number(stats?.no_floor ?? 0),
                    withoutSection: Number(stats?.no_section ?? 0),
                    floors: floors
                        .filter((f) => f.locationId === loc.id)
                        .map((floor) => ({
                        id: floor.id,
                        code: floor.code,
                        name: floor.name,
                        sortOrder: floor.sortOrder,
                        isActive: floor.isActive,
                        employeeCount: floor.employeeCount,
                        withoutSection: floorNoSection.get(floor.id) ?? 0,
                        sections: sections
                            .filter((s) => s.floorId === floor.id)
                            .map((s) => ({
                            id: s.id,
                            code: s.code,
                            name: s.name,
                            isActive: s.isActive,
                            departmentName: s.departmentName,
                            employeeCount: s.employeeCount,
                        })),
                    })),
                };
            }),
        };
    }
    // ------------------------------------------------------------------ Master data change log
    /** Who created, edited, activated or deactivated structure records, limited to permitted locations. */
    static async listChangeLog(user, filters = {}) {
        const perms = user.permissions ?? [];
        const canView = user.roleSlug === 'super_admin' || ['*', 'org.manage', 'locations.manage', 'hierarchy.manage', 'employees.manage', 'audit.view']
            .some((p) => perms.includes(p));
        if (!canView)
            throw ApiError.forbidden('You do not have permission to view the master data change log.');
        const types = ['location', 'mall_floor', 'mall_section', 'department', 'designation'];
        const entityTypes = filters.entityType && types.includes(filters.entityType) ? [filters.entityType] : types;
        const clauses = [`a.entity_type IN (${entityTypes.map(() => '?').join(',')})`];
        const params = [...entityTypes];
        const allowed = await rawAllowedLocationIds(user);
        if (allowed !== null) {
            const marks = allowed.length ? allowed.map(() => '?').join(',') : 'NULL';
            clauses.push(`(
        (a.entity_type = 'location' AND a.entity_id IN (${marks}))
        OR (a.entity_type = 'mall_floor' AND a.entity_id IN (SELECT id FROM mall_floors WHERE location_id IN (${marks})))
        OR (a.entity_type = 'mall_section' AND a.entity_id IN (
              SELECT s.id FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
              WHERE COALESCE(s.location_id, f.location_id) IN (${marks})))
        OR (a.entity_type = 'department' AND a.entity_id IN (SELECT id FROM departments WHERE location_id IS NULL OR location_id IN (${marks})))
        OR a.entity_type = 'designation'
      )`);
            for (let i = 0; i < 4; i += 1)
                params.push(...allowed);
        }
        if (filters.search?.trim()) {
            clauses.push('(a.action LIKE ? OR e.full_name LIKE ? OR CAST(a.after_data AS CHAR) LIKE ?)');
            const q = `%${filters.search.trim()}%`;
            params.push(q, q, q);
        }
        const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
        const page = Math.max(1, filters.page ?? 1);
        const where = clauses.join(' AND ');
        const [countRow, rows] = await Promise.all([
            queryOne(`SELECT COUNT(*) AS total FROM audit_logs a LEFT JOIN employees e ON e.id = a.actor_id WHERE ${where}`, params),
            query(`SELECT a.id, a.action, a.entity_type, a.entity_id, a.before_data, a.after_data, a.created_at,
                a.actor_id, e.full_name AS actor_name, e.employee_code AS actor_code
         FROM audit_logs a LEFT JOIN employees e ON e.id = a.actor_id
         WHERE ${where}
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params),
        ]);
        const parse = (raw) => {
            if (raw === null || raw === undefined)
                return null;
            if (typeof raw === 'object')
                return raw;
            try {
                return JSON.parse(String(raw));
            }
            catch {
                return null;
            }
        };
        return {
            total: Number(countRow?.total ?? 0),
            page,
            pageSize,
            items: rows.map((r) => ({
                id: Number(r.id),
                action: String(r.action),
                entityType: String(r.entity_type),
                entityId: r.entity_id ? Number(r.entity_id) : null,
                before: parse(r.before_data),
                after: parse(r.after_data),
                actorId: r.actor_id ? Number(r.actor_id) : null,
                actorName: r.actor_name ? String(r.actor_name) : null,
                actorCode: r.actor_code ? String(r.actor_code) : null,
                createdAt: new Date(String(r.created_at)).toISOString(),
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