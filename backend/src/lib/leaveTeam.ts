import { query } from '../db/index.js';
import type { AuthUser } from '../services/AuthService.js';
import { allowedLocationIds, rawAllowedLocationIds } from './scope.js';

/**
 * Whose leave somebody may answer at the first step without being the one reporting manager:
 *  - every head of the section or department the employee works in, so two or three heads share the work;
 *  - the Store Manager and every Assistant Store Manager, for the people and the heads of their store;
 *  - the Junior Admin Manager, for the employees of the store who lead nobody.
 * HR still gives the second answer. Nobody answers for a head of the same unit, or for somebody above them.
 */

/** Pairs of a head and an employee of their unit; an employee allocated to the other head of the unit belongs to that one. */
const HEAD_PAIRS = `
  SELECT DISTINCT sa.employee_id AS head_id, sa.scope_type, e.id AS employee_id
  FROM supervisor_assignments sa
  JOIN employees h ON h.id = sa.employee_id AND h.status = 'active'
  JOIN employees e ON e.status = 'active' AND e.location_id = sa.location_id AND e.id <> sa.employee_id
    AND ((sa.scope_type = 'section' AND e.section_id = sa.section_id) OR (sa.scope_type = 'department' AND e.department_id = sa.department_id))
  JOIN roles r ON r.id = e.role_id AND r.level < 40
  WHERE sa.is_active = 1 AND sa.scope_type IN ('department','section')
    AND NOT EXISTS (SELECT 1 FROM supervisor_assignments own WHERE own.employee_id = e.id AND own.is_active = 1 AND own.location_id = sa.location_id
      AND (own.scope_type = 'department' OR (own.scope_type = 'section' AND sa.scope_type = 'section')))
    AND NOT EXISTS (SELECT 1 FROM supervisor_assignments o WHERE o.employee_id = e.assigned_supervisor_id AND o.employee_id <> sa.employee_id AND o.is_active = 1
      AND o.scope_type = sa.scope_type AND o.section_id <=> sa.section_id AND o.department_id <=> sa.department_id)`;

const LEADS_NOBODY = "r.level < 30 AND NOT EXISTS (SELECT 1 FROM supervisor_assignments own WHERE own.employee_id = e.id AND own.is_active = 1)";
const STORE_ROLES: Record<string, string> = {
  store_manager: "(r.level < 40 OR r.slug IN ('department_head','floor_operations_manager','assistant_store_manager'))",
  assistant_store_manager: "(r.level < 40 OR r.slug IN ('department_head','floor_operations_manager'))",
  junior_admin_manager: LEADS_NOBODY,
};

/** `everyStore` ignores the store chosen at the top of the page, which only narrows lists. */
export async function leaveTeamIds(user: AuthUser, everyStore = false): Promise<Set<number>> {
  if (!user.permissions.includes('leave.approve.manager')) return new Set();
  const stores = everyStore ? await rawAllowedLocationIds(user) : await allowedLocationIds(user);
  const inStore = stores === null ? '' : ' AND e.location_id IN (?)';
  const ids = stores === null ? [] : [[0, ...stores]];
  const whole = STORE_ROLES[user.roleSlug];
  const [team, store] = await Promise.all([
    query<{ employee_id: number }>(`${HEAD_PAIRS} AND sa.employee_id = ?${inStore}`, [user.id, ...ids]),
    whole ? query<{ employee_id: number }>(`SELECT e.id AS employee_id FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.status = 'active' AND e.id <> ? AND ${whole}${inStore}`, [user.id, ...ids]) : [],
  ]);
  return new Set([...team, ...store].map((r) => Number(r.employee_id)));
}

/** Who else is told about a new leave request: the heads of the unit, and the Junior Admin Managers of the store. */
export async function leaveAnswererIds(employeeId: number): Promise<number[]> {
  const [heads, juniors] = await Promise.all([
    query<{ head_id: number; scope_type: string }>(`${HEAD_PAIRS} AND e.id = ?`, [employeeId]),
    query<{ id: number }>(
      `SELECT j.id FROM employees j JOIN roles jr ON jr.id = j.role_id AND jr.slug = 'junior_admin_manager'
       JOIN employees e ON e.id = ? JOIN roles r ON r.id = e.role_id
       WHERE j.status = 'active' AND j.id <> e.id AND ${LEADS_NOBODY}
         AND (j.location_id = e.location_id OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = j.id AND el.location_id = e.location_id))`, [employeeId]),
  ]);
  // The department heads come after the section heads, so they are not called when the section has a head.
  const near = heads.some((h) => h.scope_type === 'section') ? heads.filter((h) => h.scope_type === 'section') : heads;
  return [...new Set([...near.map((h) => Number(h.head_id)), ...juniors.map((j) => Number(j.id))])];
}
