import { query, queryOne } from '../db/index.js';
import { ApiError } from './http.js';
import { getSelectedLocationId } from './locationContext.js';
import type { AuthUser } from '../services/AuthService.js';

/** All employee ids in the reporting subtree rooted at the given manager (inclusive). */
export async function subtreeIds(rootId: number): Promise<number[]> {
  const rows = await query<{ id: number }>(
    `WITH RECURSIVE subtree AS (
       SELECT id FROM employees WHERE id = ?
       UNION
       SELECT e.id FROM employees e JOIN subtree s ON e.manager_id = s.id
     )
     SELECT id FROM subtree`,
    [rootId],
  );
  return rows.map((r) => Number(r.id));
}

export async function isInSubtree(managerId: number, employeeId: number): Promise<boolean> {
  const ids = await subtreeIds(managerId);
  return ids.includes(employeeId);
}

export type Visibility = 'own' | 'team' | 'all';

/**
 * Pages where a section or department head sees the people placed in their unit, whoever
 * those people report to. Salary, documents, activity and the rest follow the reporting line.
 */
const HEAD_MODULES = new Set(['employees', 'attendance']);

/** Everyone active in the sections and departments this person heads, and themselves. null = not a head. */
export async function headUnitEmployeeIds(user: AuthUser): Promise<number[] | null> {
  const units = await query<{ id: number }>(
    "SELECT id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 AND scope_type IN ('department','section')",
    [user.id],
  );
  if (units.length === 0) return null;
  const locations = await allowedLocationIds(user);
  const rows = locations !== null && locations.length === 0 ? [] : await query<{ id: number }>(
    `SELECT DISTINCT e.id FROM supervisor_assignments sa
     JOIN employees e ON e.location_id = sa.location_id AND e.status = 'active'
      AND ((sa.scope_type = 'section' AND e.section_id = sa.section_id)
        OR (sa.scope_type = 'department' AND e.department_id = sa.department_id))
     WHERE sa.employee_id = ? AND sa.is_active = 1${locations ? ' AND e.location_id IN (?)' : ''}`,
    locations ? [user.id, locations] : [user.id],
  );
  return [...new Set([user.id, ...rows.map((row) => Number(row.id))])];
}

/** Asserts the actor may open this employee: the same people their Employees and Attendance pages list. */
export async function assertCanViewEmployee(user: AuthUser, targetId: number, module: 'employees' | 'attendance'): Promise<void> {
  if (targetId === user.id) return;
  if (!canViewAll(user, module) && user.permissions.includes(`${module}.view.team`)) {
    const visible = await visibleEmployeeIds(user, module);
    if (visible === null || visible.includes(targetId)) return;
    throw ApiError.forbidden('You do not have access to this employee record');
  }
  await assertEmployeeAccess(user, targetId, module);
}

/**
 * Resolves the effective employee visibility for a module from the permission set.
 * Returns `null` for unrestricted (organisation-wide) visibility.
 */
export async function visibleEmployeeIds(user: AuthUser, module: string): Promise<number[] | null> {
  if (user.permissions.includes(`${module}.view.all`)) return locationEmployeeIds(user);
  if (HEAD_MODULES.has(module) && user.permissions.includes(`${module}.view.team`)) {
    const unit = await headUnitEmployeeIds(user);
    if (unit !== null) return unit;
  }
  // A Junior Admin Manager keeps the records of the store, whoever the people report to.
  if (module === 'employees' && user.roleSlug === 'junior_admin_manager' && user.permissions.includes('attendance.view.all')) return locationEmployeeIds(user);
  if (user.permissions.includes(`${module}.view.team`)) return restrictEmployeeIds(user, await subtreeIds(user.id));
  return [user.id];
}

/**
 * Narrows a candidate employee list to the actor's permitted locations, floors
 * and sections. Managers keep their reporting tree, but never employees from a
 * location, floor or section they are not assigned to.
 */
export async function restrictEmployeeIds(user: AuthUser, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const locations = await allowedLocationIds(user);
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  if (locations === null && floorIds === null && departmentIds === null && sectionIds === null) return ids;
  const where: string[] = [`id IN (${ids.map(() => '?').join(',')})`];
  const params: unknown[] = [...ids];
  if (locations !== null) {
    if (locations.length === 0) return [user.id];
    where.push(`location_id IN (${locations.map(() => '?').join(',')})`);
    params.push(...locations);
  }
  if (floorIds) { where.push(`floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
  if (departmentIds) { where.push(`department_id IN (${departmentIds.map(() => '?').join(',')})`); params.push(...departmentIds); }
  if (sectionIds) { where.push(`section_id IN (${sectionIds.map(() => '?').join(',')})`); params.push(...sectionIds); }
  const rows = await query<{ id: number }>(`SELECT id FROM employees WHERE ${where.join(' AND ')}`, params);
  return rows.map((row) => Number(row.id));
}

export function canViewAll(user: AuthUser, module: string): boolean {
  const perms = user.permissions ?? [];
  return (
    user.roleSlug === 'super_admin' ||
    (user.roleLevel ?? 0) >= 100 ||
    perms.includes(`${module}.view.all`) ||
    perms.includes('*') ||
    (module === 'employees' && perms.includes('employees.manage'))
  );
}

/**
 * Asserts the actor may act on the target employee's data. Managers are limited
 * to their own reporting subtree unless they hold organisation-wide permission.
 */
export async function assertEmployeeAccess(user: AuthUser, targetId: number, module = 'employees'): Promise<void> {
  if (targetId === user.id) return;
  const perms = user.permissions ?? [];
  if (canViewAll(user, module)) {
    const ids = await locationEmployeeIds(user);
    if (ids === null || ids.includes(targetId)) return;
    throw ApiError.forbidden('This employee belongs to a location outside your access.');
  }
  if (perms.includes(`${module}.view.team`)) {
    const visible = await restrictEmployeeIds(user, await subtreeIds(user.id));
    if (visible.includes(targetId)) return;
  }
  throw ApiError.forbidden('You do not have access to this employee record');
}

/** Managers may allocate work only inside their authorised reporting structure. */
export async function assertCanAllocateTo(user: AuthUser, targetId: number): Promise<void> {
  const locations = await locationEmployeeIds(user);
  if (locations !== null && !locations.includes(targetId)) throw ApiError.forbidden('This employee is outside your assigned locations.');
  if (user.permissions.includes('tasks.view.all') && user.permissions.includes('tasks.assign')) return;
  if (!user.permissions.includes('tasks.assign')) throw ApiError.forbidden('You cannot allocate tasks');
  if (targetId === user.id) return;
  if (user.headView && (await headUnitEmployeeIds(user))?.includes(targetId)) return;
  if (await isInSubtree(user.id, targetId)) return;
  throw ApiError.forbidden('You can only allocate work within your reporting structure');
}

export function idsFilterSql(ids: number[] | null, column: string): { clause: string; params: unknown[] } {
  if (ids === null) return { clause: '', params: [] };
  if (ids.length === 0) return { clause: ' AND 1 = 0', params: [] };
  return { clause: ` AND ${column} IN (${ids.map(() => '?').join(',')})`, params: ids };
}

// ------------------------------ Location scope ------------------------------

/**
 * True permitted locations for the user from DB/permissions, ignoring any
 * request-level active location selection header (`X-Location-Id`).
 * Use this for location-switcher dropdowns and validating header values.
 */
export async function rawAllowedLocationIds(user: AuthUser): Promise<number[] | null> {
  if (user.permissions.includes('locations.view.all') || user.permissions.includes('*')) return null;
  const profile = await queryOne<{ all_locations: number; full_project_access: number }>(
    'SELECT all_locations, full_project_access FROM user_access_profiles WHERE employee_id = ?',
    [user.id],
  ).catch(() => null);
  if (profile?.all_locations || profile?.full_project_access) return null;
  if (user.locationId) {
    const loc = await queryOne<{ code: string }>('SELECT code FROM locations WHERE id = ?', [user.locationId]);
    if (loc?.code === 'ALL') return null;
  }
  const rows = await query<{ location_id: number }>(
    `SELECT location_id FROM employee_locations WHERE employee_id = ?
     UNION SELECT location_id FROM location_hr_assignments WHERE employee_id = ?`,
    [user.id, user.id],
  );
  const ids = new Set(rows.map((row) => Number(row.location_id)));
  if (user.locationId) ids.add(Number(user.locationId));
  // Floor, department and section assignments narrow the location scope.
  const [floorRows, deptRows, sectionRows, supRows] = await Promise.all([
    query<{ location_id: number | null }>('SELECT f.location_id FROM employee_floor_access a JOIN mall_floors f ON f.id = a.floor_id WHERE a.employee_id = ?', [user.id]).catch(() => []),
    query<{ location_id: number | null }>('SELECT d.location_id FROM employee_department_access a JOIN departments d ON d.id = a.department_id WHERE a.employee_id = ?', [user.id]).catch(() => []),
    query<{ location_id: number | null }>('SELECT COALESCE(s.location_id, f.location_id) AS location_id FROM employee_section_access a JOIN mall_sections s ON s.id = a.section_id LEFT JOIN mall_floors f ON f.id = s.floor_id WHERE a.employee_id = ?', [user.id]).catch(() => []),
    query<{ location_id: number | null }>('SELECT location_id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1', [user.id]).catch(() => []),
  ]);
  const narrowed = [...new Set([...floorRows, ...deptRows, ...sectionRows, ...supRows].map((r) => Number(r.location_id)).filter((n) => Number.isInteger(n) && n > 0))];
  if (narrowed.length > 0) return narrowed;
  return [...ids];
}

/** Floor/department/section ids granted to a user, or null when not restricted at that level. */
export async function structuralScope(user: AuthUser): Promise<{
  floorIds: number[] | null;
  departmentIds: number[] | null;
  sectionIds: number[] | null;
}> {
  if (user.roleSlug === 'super_admin' || user.permissions.includes('*') || user.permissions.includes('locations.view.all')) {
    return { floorIds: null, departmentIds: null, sectionIds: null };
  }
  const [floors, depts, sections, supAssignments] = await Promise.all([
    query<{ floor_id: number }>('SELECT floor_id FROM employee_floor_access WHERE employee_id = ?', [user.id]).catch(() => []),
    query<{ department_id: number }>('SELECT department_id FROM employee_department_access WHERE employee_id = ?', [user.id]).catch(() => []),
    query<{ section_id: number }>('SELECT section_id FROM employee_section_access WHERE employee_id = ?', [user.id]).catch(() => []),
    query<{ scope_type: string; floor_id: number | null; department_id: number | null; section_id: number | null }>(
      'SELECT scope_type, floor_id, department_id, section_id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1',
      [user.id],
    ).catch(() => []),
  ]);
  const floorSet = new Set(floors.map((r) => Number(r.floor_id)));
  const deptSet = new Set(depts.map((r) => Number(r.department_id)));
  const sectionSet = new Set(sections.map((r) => Number(r.section_id)));
  for (const sa of supAssignments) {
    if (sa.scope_type === 'floor' && sa.floor_id) floorSet.add(Number(sa.floor_id));
    if (sa.scope_type === 'department' && sa.department_id) deptSet.add(Number(sa.department_id));
    if (sa.scope_type === 'section' && sa.section_id) sectionSet.add(Number(sa.section_id));
  }
  return {
    floorIds: floorSet.size ? [...floorSet] : null,
    departmentIds: deptSet.size ? [...deptSet] : null,
    sectionIds: sectionSet.size ? [...sectionSet] : null,
  };
}

/** People who look after the whole store, even when they also head one of its departments. */
const STORE_WIDE_ROLES = new Set(['store_manager', 'assistant_store_manager', 'general_manager']);
export const isStoreWide = (user: AuthUser): boolean => STORE_WIDE_ROLES.has(user.roleSlug);

/** structuralScope for the reports heads send to their manager: store-wide roles see every department of their stores. */
export async function reportScope(user: AuthUser): ReturnType<typeof structuralScope> {
  return isStoreWide(user) ? { floorIds: null, departmentIds: null, sectionIds: null } : structuralScope(user);
}

/** Asserts access to a store and, except for store-wide roles, to the department and section. */
export async function assertReportAccess(user: AuthUser, place: { locationId?: number | null; departmentId?: number | null; sectionId?: number | null }): Promise<void> {
  if (place.locationId) await assertLocationAccess(user, place.locationId);
  if (isStoreWide(user)) {
    // The department or section must still belong to one of their stores.
    const homes = await query<{ location_id: number | null }>(
      `SELECT location_id FROM departments WHERE id = ?
       UNION SELECT COALESCE(s.location_id, f.location_id) FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id WHERE s.id = ?`,
      [place.departmentId ?? 0, place.sectionId ?? 0],
    );
    for (const home of homes) if (home.location_id) await assertLocationAccess(user, Number(home.location_id));
    return;
  }
  if (place.departmentId) await assertDepartmentAccess(user, place.departmentId);
  if (place.sectionId) await assertSectionAccess(user, place.sectionId);
}

/** The Assistant Store Managers of a store, the next role above its heads, then its Store Managers. */
export async function storeManagerIds(locationId: number): Promise<number[]> {
  const rows = await query<{ id: number }>(
    `SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id
     WHERE e.status = 'active' AND r.slug IN ('store_manager', 'assistant_store_manager')
       AND (e.location_id = ? OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?))
     ORDER BY r.slug = 'assistant_store_manager' DESC, (e.location_id = ?) DESC, e.id`,
    [locationId, locationId, locationId],
  );
  return rows.map((row) => Number(row.id));
}

export async function structuralEmployeeIds(user: AuthUser): Promise<number[] | null> {
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  if (floorIds === null && departmentIds === null && sectionIds === null) return null;
  const where: string[] = [];
  const params: unknown[] = [];
  if (floorIds) { where.push(`e.floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
  if (departmentIds) { where.push(`e.department_id IN (${departmentIds.map(() => '?').join(',')})`); params.push(...departmentIds); }
  if (sectionIds) { where.push(`e.section_id IN (${sectionIds.map(() => '?').join(',')})`); params.push(...sectionIds); }
  const rows = await query<{ id: number }>(`SELECT e.id FROM employees e WHERE ${where.join(' AND ')}`, params);
  return rows.map((r) => Number(r.id));
}

/**
 * Locations whose organisation-wide data the user may see for the current
 * request. When a valid `X-Location-Id` is active in the request context,
 * scope is narrowed strictly to that single location.
 */
export async function allowedLocationIds(user: AuthUser): Promise<number[] | null> {
  const allowed = await rawAllowedLocationIds(user);
  const selected = getSelectedLocationId();
  if (selected !== null) {
    if (allowed === null || allowed.includes(selected)) return [selected];
  }
  return allowed;
}

/**
 * SQL restricting an employee-id column to the user's permitted locations, for
 * "view all" permission holders. Without any location the user sees only
 * themselves, never the whole organisation.
 */
export async function locationEmployeeClause(user: AuthUser, column: string): Promise<{ clause: string; params: unknown[] }> {
  const ids = await allowedLocationIds(user);
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  if (ids === null && floorIds === null && departmentIds === null && sectionIds === null) return { clause: '1 = 1', params: [] };
  if (ids !== null && ids.length === 0) return { clause: `${column} = ?`, params: [user.id] };
  const where: string[] = [];
  const params: unknown[] = [];
  if (ids !== null) { where.push(`le.location_id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
  if (floorIds) { where.push(`le.floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
  if (departmentIds) { where.push(`le.department_id IN (${departmentIds.map(() => '?').join(',')})`); params.push(...departmentIds); }
  if (sectionIds) { where.push(`le.section_id IN (${sectionIds.map(() => '?').join(',')})`); params.push(...sectionIds); }
  return {
    clause: `${column} IN (SELECT le.id FROM employees le WHERE ${where.join(' AND ')})`,
    params,
  };
}

/** Employee ids inside the user's permitted locations (null = unrestricted). */
export async function locationEmployeeIds(user: AuthUser): Promise<number[] | null> {
  const ids = await allowedLocationIds(user);
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  if (ids === null && floorIds === null && departmentIds === null && sectionIds === null) return null;
  if (ids !== null && ids.length === 0) return getSelectedLocationId() !== null ? [] : [user.id];
  const where: string[] = [];
  const params: unknown[] = [];
  if (ids !== null) { where.push(`location_id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
  if (floorIds) { where.push(`floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
  if (departmentIds) { where.push(`department_id IN (${departmentIds.map(() => '?').join(',')})`); params.push(...departmentIds); }
  if (sectionIds) { where.push(`section_id IN (${sectionIds.map(() => '?').join(',')})`); params.push(...sectionIds); }
  const rows = await query<{ id: number }>(`SELECT id FROM employees WHERE ${where.join(' AND ')}`, params);
  const empIds = rows.map((row) => Number(row.id));
  if (getSelectedLocationId() !== null) return empIds;
  return [...new Set([user.id, ...empIds])];
}

/** Asserts the user has access to a specific location, floor, department, or section. */
export async function assertLocationAccess(user: AuthUser, locationId: number): Promise<void> {
  const allowed = await rawAllowedLocationIds(user);
  if (allowed !== null && !allowed.includes(locationId)) {
    throw ApiError.forbidden('You do not have access to this store location.');
  }
}

export async function assertFloorAccess(user: AuthUser, floorId: number): Promise<void> {
  const floor = await queryOne<{ location_id: number | null }>('SELECT location_id FROM mall_floors WHERE id = ?', [floorId]);
  if (!floor) throw ApiError.notFound('Floor not found.');
  if (floor.location_id) await assertLocationAccess(user, Number(floor.location_id));
  const { floorIds } = await structuralScope(user);
  if (floorIds !== null && !floorIds.includes(floorId)) {
    throw ApiError.forbidden('You do not have access to this floor.');
  }
}

export async function assertDepartmentAccess(user: AuthUser, departmentId: number): Promise<void> {
  const dept = await queryOne<{ location_id: number | null; floor_id: number | null }>(
    'SELECT location_id, floor_id FROM departments WHERE id = ?',
    [departmentId],
  );
  if (!dept) throw ApiError.notFound('Department not found.');
  if (dept.location_id) await assertLocationAccess(user, Number(dept.location_id));
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  // A section head may only use the department their section belongs to (or their own).
  if (departmentIds === null && sectionIds !== null) {
    const parents = await query<{ department_id: number | null }>(
      `SELECT DISTINCT department_id FROM mall_sections WHERE id IN (${sectionIds.map(() => '?').join(',')})`, sectionIds);
    const own = new Set([...parents.map((r) => Number(r.department_id)), Number(user.departmentId)].filter((n) => n > 0));
    if (own.size > 0 && !own.has(departmentId)) throw ApiError.forbidden('You do not have access to this department.');
  }
  if (floorIds !== null && dept.floor_id && !floorIds.includes(Number(dept.floor_id))) {
    throw ApiError.forbidden('You do not have access to this floor department.');
  }
  if (departmentIds !== null && !departmentIds.includes(departmentId)) {
    throw ApiError.forbidden('You do not have access to this department.');
  }
}

export async function assertSectionAccess(user: AuthUser, sectionId: number): Promise<void> {
  const sec = await queryOne<{ location_id: number | null; floor_id: number | null; department_id: number | null }>(
    `SELECT COALESCE(s.location_id, f.location_id) AS location_id, s.floor_id, s.department_id
     FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id WHERE s.id = ?`,
    [sectionId],
  );
  if (!sec) throw ApiError.notFound('Section not found.');
  if (sec.location_id) await assertLocationAccess(user, Number(sec.location_id));
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  if (floorIds !== null && sec.floor_id && !floorIds.includes(Number(sec.floor_id))) {
    throw ApiError.forbidden('You do not have access to this floor section.');
  }
  if (departmentIds !== null && sec.department_id && !departmentIds.includes(Number(sec.department_id))) {
    throw ApiError.forbidden('You do not have access to this department section.');
  }
  if (sectionIds !== null && !sectionIds.includes(sectionId)) {
    throw ApiError.forbidden('You do not have access to this section.');
  }
}

/**
 * Validates an explicit location filter (e.g. ?locationId=). Returns the id to
 * filter on, or null for "All Locations". Requesting a location outside the
 * user's scope is rejected rather than silently widened.
 */
export async function requestedLocation(user: AuthUser, raw: unknown): Promise<number | null> {
  if (raw === undefined || raw === null || raw === '' || raw === 'all') {
    return getSelectedLocationId();
  }
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw ApiError.badRequest('Invalid location filter.');
  const loc = await queryOne<{ code: string }>('SELECT code FROM locations WHERE id = ?', [id]);
  if (loc?.code === 'ALL') return getSelectedLocationId();
  const allowed = await rawAllowedLocationIds(user);
  if (allowed !== null && !allowed.includes(id)) throw ApiError.forbidden('You do not have access to that location.');
  return id;
}
