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
 * Resolves the effective employee visibility for a module from the permission set.
 * Returns `null` for unrestricted (organisation-wide) visibility.
 */
export async function visibleEmployeeIds(user: AuthUser, module: string): Promise<number[] | null> {
  if (user.permissions.includes(`${module}.view.all`)) return locationEmployeeIds(user);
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
  const { floorIds, sectionIds } = await structuralScope(user);
  if (locations === null && floorIds === null && sectionIds === null) return ids;
  const where: string[] = [`id IN (${ids.map(() => '?').join(',')})`];
  const params: unknown[] = [...ids];
  if (locations !== null) {
    if (locations.length === 0) return [user.id];
    where.push(`location_id IN (${locations.map(() => '?').join(',')})`);
    params.push(...locations);
  }
  if (floorIds) { where.push(`floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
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
  // Floor and section assignments narrow the location scope. A floor manager
  // assigned to DAV First Floor cannot select another DAV floor or location.
  const [floorRows, sectionRows] = await Promise.all([
    query<{ location_id: number | null }>('SELECT f.location_id FROM employee_floor_access a JOIN mall_floors f ON f.id = a.floor_id WHERE a.employee_id = ?', [user.id]).catch(() => []),
    query<{ location_id: number | null }>('SELECT f.location_id FROM employee_section_access a JOIN mall_sections s ON s.id = a.section_id JOIN mall_floors f ON f.id = s.floor_id WHERE a.employee_id = ?', [user.id]).catch(() => []),
  ]);
  const narrowed = [...new Set([...floorRows, ...sectionRows].map((r) => Number(r.location_id)).filter((n) => Number.isInteger(n) && n > 0))];
  if (narrowed.length > 0) return narrowed;
  return [...ids];
}

/** Floor/section ids granted to a user, or null when not restricted at that level. */
async function structuralScope(user: AuthUser): Promise<{ floorIds: number[] | null; sectionIds: number[] | null }> {
  if (user.permissions.includes('*') || user.permissions.includes('locations.view.all')) return { floorIds: null, sectionIds: null };
  const [floors, sections] = await Promise.all([
    query<{ floor_id: number }>('SELECT floor_id FROM employee_floor_access WHERE employee_id = ?', [user.id]).catch(() => []),
    query<{ section_id: number }>('SELECT section_id FROM employee_section_access WHERE employee_id = ?', [user.id]).catch(() => []),
  ]);
  return {
    floorIds: floors.length ? floors.map((r) => Number(r.floor_id)) : null,
    sectionIds: sections.length ? sections.map((r) => Number(r.section_id)) : null,
  };
}

export async function structuralEmployeeIds(user: AuthUser): Promise<number[] | null> {
  const { floorIds, sectionIds } = await structuralScope(user);
  if (floorIds === null && sectionIds === null) return null;
  const where: string[] = [];
  const params: unknown[] = [];
  if (floorIds) { where.push(`e.floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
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
  const { floorIds, sectionIds } = await structuralScope(user);
  if (ids === null && floorIds === null && sectionIds === null) return { clause: '1 = 1', params: [] };
  if (ids !== null && ids.length === 0) return { clause: `${column} = ?`, params: [user.id] };
  const where: string[] = [];
  const params: unknown[] = [];
  if (ids !== null) { where.push(`le.location_id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
  if (floorIds) { where.push(`le.floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
  if (sectionIds) { where.push(`le.section_id IN (${sectionIds.map(() => '?').join(',')})`); params.push(...sectionIds); }
  return {
    clause: `${column} IN (SELECT le.id FROM employees le WHERE ${where.join(' AND ')})`,
    params,
  };
}

/** Employee ids inside the user's permitted locations (null = unrestricted). */
export async function locationEmployeeIds(user: AuthUser): Promise<number[] | null> {
  const ids = await allowedLocationIds(user);
  const { floorIds, sectionIds } = await structuralScope(user);
  if (ids === null && floorIds === null && sectionIds === null) return null;
  if (ids !== null && ids.length === 0) return getSelectedLocationId() !== null ? [] : [user.id];
  const where: string[] = [];
  const params: unknown[] = [];
  if (ids !== null) { where.push(`location_id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
  if (floorIds) { where.push(`floor_id IN (${floorIds.map(() => '?').join(',')})`); params.push(...floorIds); }
  if (sectionIds) { where.push(`section_id IN (${sectionIds.map(() => '?').join(',')})`); params.push(...sectionIds); }
  const rows = await query<{ id: number }>(`SELECT id FROM employees WHERE ${where.join(' AND ')}`, params);
  const empIds = rows.map((row) => Number(row.id));
  if (getSelectedLocationId() !== null) return empIds;
  return [...new Set([user.id, ...empIds])];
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
