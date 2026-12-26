import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertLocationAccess } from '../lib/scope.js';
import { sopAppliesSql } from '../lib/sopAudience.js';
import { broadcastEvent, emitToEmployee } from '../realtime/io.js';
import { AuthService, type AuthUser } from './AuthService.js';
import { OrgAssignmentService, type AssignmentTargetFields } from './OrgAssignmentService.js';
import { StoreOrgService } from './StoreOrgService.js';

export type HeadScope = 'department' | 'section';

/**
 * Roles that can be given to a section or department head from the Heads screen.
 * All are store supervisor roles below store-management level, so this screen can
 * never be used to hand out manager, HR or administrator access.
 */
const HEAD_ROLE_SLUGS = [
  'section_supervisor',
  'saree_department_head',
  'saree_section_supervisor',
  'kids_supervisor',
  'ladies_supervisor',
  'mens_supervisor',
  'billing_supervisor',
  'cashier_supervisor',
  'packing_supervisor',
  'stock_inward_outward_manager',
  'floor_maintenance_supervisor',
  'junior_admin_manager',
  'ground_floor_supervisor',
  'first_floor_supervisor',
];

interface HeadRow {
  id: number;
  employee_id: number;
  location_id: number;
  scope_type: HeadScope;
  department_id: number | null;
  section_id: number | null;
  previous_role_id: number | null;
  role_id: number | null;
}

function assertHeadAdmin(user: AuthUser): void {
  const perms = user.permissions ?? [];
  if (user.roleSlug === 'super_admin' || ['*', 'org.manage', 'employees.manage', 'hierarchy.manage'].some((p) => perms.includes(p))) return;
  throw ApiError.forbidden('You do not have permission to assign section or department heads.');
}

/** The same checks the attendance and stock services make, so "ready" always means it will work. */
function readiness(permissions: string[], roleLevel: number): { attendance: boolean; stock: boolean } {
  const any = permissions.includes('*');
  return {
    attendance: any || permissions.includes('attendance.manage') || roleLevel >= 50,
    stock: any || permissions.includes('stock.manage') || permissions.includes('org.manage') || roleLevel >= 30,
  };
}

export class SectionHeadService {
  static async roles() {
    const marks = HEAD_ROLE_SLUGS.map(() => '?').join(',');
    const rows = await query<{ id: number; slug: string; name: string; sops: number }>(
      `SELECT r.id, r.slug, r.name,
              (SELECT COUNT(*) FROM role_sop_targets g JOIN role_sop_templates t ON t.id = g.template_id
                WHERE g.target_type = 'role' AND g.target_id = r.id AND t.audience = 'targeted' AND t.is_active = 1) AS sops
       FROM roles r WHERE r.slug IN (${marks}) ORDER BY FIELD(r.slug, ${marks})`,
      [...HEAD_ROLE_SLUGS, ...HEAD_ROLE_SLUGS],
    );
    return rows.map((r) => ({ id: Number(r.id), slug: r.slug, name: r.name, sopCount: Number(r.sops) }));
  }

  static async list(user: AuthUser, locationId?: number) {
    assertHeadAdmin(user);
    if (locationId) await assertLocationAccess(user, locationId);
    const allowed = locationId ? [locationId] : await allowedLocationIds(user);
    if (allowed !== null && allowed.length === 0) return { heads: [], roles: await this.roles() };
    const rows = await query<Record<string, unknown>>(
      `SELECT sa.id, sa.employee_id, e.full_name, e.employee_code, e.photo_url, e.status, sa.location_id, l.name AS location_name,
              sa.scope_type, sa.department_id, d.name AS department_name, sa.section_id, s.name AS section_name,
              s.department_id AS section_department_id, e.role_id, r.name AS role_name, r.level AS role_level,
              (SELECT COUNT(*) FROM employees t WHERE t.status = 'active' AND t.id <> sa.employee_id AND t.location_id = sa.location_id
                 AND ((sa.scope_type = 'section' AND t.section_id = sa.section_id)
                   OR (sa.scope_type = 'department' AND t.department_id = sa.department_id))) AS team_count,
              (SELECT COUNT(*) FROM role_sop_templates t WHERE t.is_active = 1 AND ${sopAppliesSql()}) AS sop_count
       FROM supervisor_assignments sa
       JOIN employees e ON e.id = sa.employee_id
       JOIN roles r ON r.id = e.role_id
       JOIN locations l ON l.id = sa.location_id
       LEFT JOIN departments d ON d.id = sa.department_id
       LEFT JOIN mall_sections s ON s.id = sa.section_id
       WHERE sa.is_active = 1 AND sa.scope_type IN ('department','section')
         ${allowed ? `AND sa.location_id IN (${allowed.map(() => '?').join(',')})` : ''}
       ORDER BY l.name, sa.scope_type, COALESCE(s.name, d.name), e.full_name`,
      allowed ?? [],
    );
    const heads = await Promise.all(
      rows.map(async (r) => ({
        id: Number(r.id),
        employeeId: Number(r.employee_id),
        fullName: String(r.full_name),
        employeeCode: String(r.employee_code),
        photoUrl: r.photo_url ? String(r.photo_url) : null,
        isActive: r.status === 'active',
        locationId: Number(r.location_id),
        locationName: String(r.location_name),
        scopeType: String(r.scope_type) as HeadScope,
        departmentId: r.department_id ? Number(r.department_id) : null,
        sectionId: r.section_id ? Number(r.section_id) : null,
        unitName: String((r.scope_type === 'section' ? r.section_name : r.department_name) ?? 'Removed'),
        hasStockDepartment: r.scope_type === 'department' || Boolean(r.section_department_id),
        roleId: Number(r.role_id),
        roleName: String(r.role_name),
        teamCount: Number(r.team_count),
        sopCount: Number(r.sop_count),
        ready: readiness(await AuthService.permissionsFor(Number(r.employee_id), Number(r.role_id)), Number(r.role_level)),
      })),
    );
    return { heads, roles: await this.roles() };
  }

  static async assign(
    user: AuthUser,
    input: { employeeId: number; locationId: number; scopeType: HeadScope; departmentId?: number | null; sectionId?: number | null; roleId?: number | null },
    ip?: string,
  ) {
    assertHeadAdmin(user);
    // Department and section access narrow each other, so a person holding both kinds
    // would see nobody. Several of the same kind is fine.
    const mixed = await queryOne<{ id: number }>(
      "SELECT id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 AND scope_type <> ? AND scope_type IN ('department','section') LIMIT 1",
      [input.employeeId, input.scopeType],
    );
    if (mixed) {
      const other = input.scopeType === 'section' ? 'department' : 'section';
      throw ApiError.conflict(`This person is already a ${other} head. Remove that first, or choose someone else.`);
    }
    const { id } = await StoreOrgService.assignSupervisor(
      user,
      {
        employeeId: input.employeeId,
        locationId: input.locationId,
        scopeType: input.scopeType,
        departmentId: input.scopeType === 'department' ? input.departmentId : null,
        sectionId: input.scopeType === 'section' ? input.sectionId : null,
        isPrimary: true,
      },
      ip,
    );
    await this.placeInUnit(input.employeeId, id);
    if (input.roleId) await this.setRole(user, id, input.roleId, ip);
    else emitToEmployee(input.employeeId, 'permissions:updated', { employeeId: input.employeeId });
    broadcastEvent('org:structure-updated', { kind: 'head', id });
    return { id };
  }

  /** Fills in the head's own section / department only where it is still empty (section SOPs depend on it). */
  private static async placeInUnit(employeeId: number, assignmentId: number) {
    await execute(
      `UPDATE employees e JOIN supervisor_assignments sa ON sa.id = ? AND sa.employee_id = e.id
       LEFT JOIN mall_sections s ON s.id = sa.section_id
       SET e.section_id = COALESCE(e.section_id, sa.section_id),
           e.department_id = COALESCE(e.department_id, sa.department_id, s.department_id),
           e.floor_id = COALESCE(e.floor_id, s.floor_id)
       WHERE e.id = ?`,
      [assignmentId, employeeId],
    );
  }

  static async setRole(user: AuthUser, assignmentId: number, roleId: number, ip?: string) {
    assertHeadAdmin(user);
    const head = await this.load(user, assignmentId);
    const [role, current] = await Promise.all([
      queryOne<{ id: number; slug: string; name: string }>('SELECT id, slug, name FROM roles WHERE id = ?', [roleId]),
      queryOne<{ role_id: number; level: number; slug: string; name: string }>(
        'SELECT e.role_id, r.level, r.slug, r.name FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ?',
        [head.employee_id],
      ),
    ]);
    if (!role || !HEAD_ROLE_SLUGS.includes(role.slug)) throw ApiError.badRequest('Choose one of the listed head roles.');
    if (!current) throw ApiError.notFound('Employee not found.');
    if (Number(current.role_id) === roleId) return { ok: true };
    if (head.employee_id === user.id) throw ApiError.badRequest('You cannot change your own role.');
    if (Number(current.level) >= 40) {
      throw ApiError.badRequest(`${current.name} is already a higher role. Keep it as it is, or change it under Roles & Access.`);
    }
    // Keep the first "before" role when the head role is changed more than once.
    const before = await queryOne<{ previous_role_id: number | null }>(
      'SELECT previous_role_id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 AND previous_role_id IS NOT NULL ORDER BY id LIMIT 1',
      [head.employee_id],
    );
    await execute('UPDATE supervisor_assignments SET previous_role_id = ? WHERE id = ?', [before?.previous_role_id ?? current.role_id, assignmentId]);
    await execute('UPDATE supervisor_assignments SET role_id = ? WHERE employee_id = ? AND is_active = 1', [roleId, head.employee_id]);
    await execute('UPDATE employees SET role_id = ? WHERE id = ?', [roleId, head.employee_id]);
    await recordAudit({
      actorId: user.id, action: 'store_org.head.role_set', entityType: 'employee', entityId: head.employee_id,
      before: { roleId: Number(current.role_id), role: current.slug }, after: { roleId, role: role.slug }, ip,
    });
    emitToEmployee(head.employee_id, 'permissions:updated', { employeeId: head.employee_id });
    return { ok: true };
  }

  static async remove(user: AuthUser, assignmentId: number, ip?: string) {
    assertHeadAdmin(user);
    const head = await this.load(user, assignmentId);
    await StoreOrgService.removeSupervisor(user, assignmentId, ip);
    const unit = head.scope_type === 'section' ? 'section_id' : 'department_id';
    await execute(`UPDATE employees SET assigned_supervisor_id = NULL WHERE assigned_supervisor_id = ? AND ${unit} = ?`, [
      head.employee_id, head.section_id ?? head.department_id,
    ]);

    // Last assignment gone: give back the role held before, unless someone changed it since.
    const remaining = await query<{ id: number; previous_role_id: number | null }>(
      'SELECT id, previous_role_id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1', [head.employee_id]);
    let roleRestored = false;
    if (head.previous_role_id && remaining.length > 0) {
      if (!remaining.some((r) => r.previous_role_id)) {
        await execute('UPDATE supervisor_assignments SET previous_role_id = ? WHERE id = ?', [head.previous_role_id, remaining[0].id]);
      }
    } else if (head.previous_role_id && head.role_id) {
      const res = await execute('UPDATE employees SET role_id = ? WHERE id = ? AND role_id = ?', [head.previous_role_id, head.employee_id, head.role_id]);
      roleRestored = res.affectedRows > 0;
      if (roleRestored) {
        await recordAudit({
          actorId: user.id, action: 'store_org.head.role_restored', entityType: 'employee', entityId: head.employee_id,
          before: { roleId: head.role_id }, after: { roleId: head.previous_role_id }, ip,
        });
      }
    }
    emitToEmployee(head.employee_id, 'permissions:updated', { employeeId: head.employee_id });
    broadcastEvent('org:structure-updated', { kind: 'head', id: assignmentId });
    return { ok: true, roleRestored };
  }

  /** Everyone active in the head's store, marked with whether they are in this head's team. */
  static async team(user: AuthUser, assignmentId: number) {
    assertHeadAdmin(user);
    const head = await this.load(user, assignmentId);
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.full_name, e.employee_code, e.photo_url, e.section_id, s.name AS section_name, e.department_id, d.name AS department_name,
              dg.title AS designation_title, e.assigned_supervisor_id, h.full_name AS head_name
       FROM employees e
       LEFT JOIN mall_sections s ON s.id = e.section_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN employees h ON h.id = e.assigned_supervisor_id
       WHERE e.status = 'active' AND e.location_id = ? AND e.id <> ?
       ORDER BY e.full_name`,
      [head.location_id, head.employee_id],
    );
    const shared = await query<{ employee_id: number }>(
      `SELECT employee_id FROM supervisor_assignments
       WHERE is_active = 1 AND scope_type = ? AND employee_id <> ? AND ${head.scope_type === 'section' ? 'section_id' : 'department_id'} = ?`,
      [head.scope_type, head.employee_id, head.section_id ?? head.department_id],
    );
    const otherHeads = new Set(shared.map((r) => Number(r.employee_id)));
    const inUnit = (r: Record<string, unknown>) =>
      head.scope_type === 'section' ? Number(r.section_id) === head.section_id : Number(r.department_id) === head.department_id;
    return {
      employees: rows.map((r) => ({
        id: Number(r.id),
        fullName: String(r.full_name),
        employeeCode: String(r.employee_code),
        photoUrl: r.photo_url ? String(r.photo_url) : null,
        designationTitle: r.designation_title ? String(r.designation_title) : null,
        departmentName: r.department_name ? String(r.department_name) : null,
        sectionName: r.section_name ? String(r.section_name) : null,
        headId: r.assigned_supervisor_id ? Number(r.assigned_supervisor_id) : null,
        headName: r.head_name ? String(r.head_name) : null,
        // Two heads can share a section: people given to the other one are not in this team.
        inTeam: inUnit(r) && !otherHeads.has(Number(r.assigned_supervisor_id)),
      })),
    };
  }

  /** Moves the chosen employees into this head's section / department and makes them this head's team. */
  static async addToTeam(user: AuthUser, assignmentId: number, input: { employeeIds: number[]; makeManager: boolean }, ip?: string) {
    assertHeadAdmin(user);
    const head = await this.load(user, assignmentId);
    const ids = await this.storeEmployees(head, input.employeeIds);
    const manager = input.makeManager ? { managerId: head.employee_id } : {};
    const move = async (employeeIds: number[], target: AssignmentTargetFields) => {
      if (employeeIds.length > 0) {
        await OrgAssignmentService.executeAssignment(user, { match: { employeeIds }, target, reason: 'Allocated to section / department head' }, ip);
      }
    };
    if (head.scope_type === 'section') {
      const sec = await queryOne<{ department_id: number | null; floor_id: number | null }>('SELECT department_id, floor_id FROM mall_sections WHERE id = ?', [head.section_id]);
      await move(ids, {
        sectionId: head.section_id!,
        ...(sec?.department_id ? { departmentId: Number(sec.department_id) } : {}),
        ...(sec?.floor_id ? { floorId: Number(sec.floor_id) } : {}),
        ...manager,
      });
    } else {
      // A section that belongs to another department cannot stay with the employee.
      const foreign = (await query<{ id: number }>(
        `SELECT e.id FROM employees e JOIN mall_sections s ON s.id = e.section_id
         WHERE e.id IN (${ids.map(() => '?').join(',')}) AND s.department_id IS NOT NULL AND s.department_id <> ?`,
        [...ids, head.department_id],
      )).map((r) => Number(r.id));
      await move(ids.filter((id) => !foreign.includes(id)), { departmentId: head.department_id!, ...manager });
      await move(foreign, { departmentId: head.department_id!, sectionId: null, ...manager });
    }
    await execute(`UPDATE employees SET assigned_supervisor_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`, [head.employee_id, ...ids]);
    await recordAudit({
      actorId: user.id, action: 'store_org.head.team_added', entityType: 'supervisor_assignment', entityId: assignmentId,
      after: { headId: head.employee_id, employeeIds: ids, makeManager: input.makeManager }, ip,
    });
    broadcastEvent('employees:updated', { headId: head.employee_id });
    return { added: ids.length };
  }

  /** Takes employees out of this head's section / department. They stay active and can be allocated again. */
  static async removeFromTeam(user: AuthUser, assignmentId: number, employeeIds: number[], ip?: string) {
    assertHeadAdmin(user);
    const head = await this.load(user, assignmentId);
    const ids = await this.storeEmployees(head, employeeIds);
    const marks = ids.map(() => '?').join(',');
    const reporting = (await query<{ id: number }>(`SELECT id FROM employees WHERE manager_id = ? AND id IN (${marks})`, [head.employee_id, ...ids])).map((r) => Number(r.id));
    const up = await queryOne<{ manager_id: number | null }>('SELECT manager_id FROM employees WHERE id = ?', [head.employee_id]);
    const clear: AssignmentTargetFields = head.scope_type === 'section' ? { sectionId: null } : { departmentId: null, sectionId: null };
    const reason = 'Removed from section / department head';
    const rest = ids.filter((id) => !reporting.includes(id));
    if (rest.length > 0) await OrgAssignmentService.executeAssignment(user, { match: { employeeIds: rest }, target: clear, reason }, ip);
    // Reporting to a head they no longer work under would send their leave to the wrong person.
    if (reporting.length > 0) {
      await OrgAssignmentService.executeAssignment(user, {
        match: { employeeIds: reporting }, target: { ...clear, managerId: up?.manager_id ? Number(up.manager_id) : null }, reason,
      }, ip);
    }
    await execute(`UPDATE employees SET assigned_supervisor_id = NULL WHERE assigned_supervisor_id = ? AND id IN (${marks})`, [head.employee_id, ...ids]);
    await recordAudit({
      actorId: user.id, action: 'store_org.head.team_removed', entityType: 'supervisor_assignment', entityId: assignmentId,
      after: { headId: head.employee_id, employeeIds: ids }, ip,
    });
    broadcastEvent('employees:updated', { headId: head.employee_id });
    return { removed: ids.length };
  }

  private static async storeEmployees(head: HeadRow, employeeIds: number[]): Promise<number[]> {
    const ids = [...new Set(employeeIds)].filter((id) => id !== head.employee_id);
    if (ids.length === 0) throw ApiError.badRequest('Select at least one employee.');
    const rows = await query<{ id: number }>(
      `SELECT id FROM employees WHERE status = 'active' AND location_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [head.location_id, ...ids]);
    if (rows.length !== ids.length) throw ApiError.badRequest("Only active employees of this head's store can be allocated.");
    return ids;
  }

  /** What the signed-in head looks after. Used by the phone screens. */
  static async mine(user: AuthUser) {
    const rows = await query<Record<string, unknown>>(
      `SELECT sa.id, sa.scope_type, sa.location_id, l.name AS location_name, sa.section_id, s.name AS section_name,
              COALESCE(sa.department_id, s.department_id) AS department_id, d.name AS department_name, COALESCE(s.floor_id, d.floor_id) AS floor_id
       FROM supervisor_assignments sa
       JOIN locations l ON l.id = sa.location_id
       LEFT JOIN mall_sections s ON s.id = sa.section_id
       LEFT JOIN departments d ON d.id = COALESCE(sa.department_id, s.department_id)
       WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department','section')
       ORDER BY COALESCE(s.name, d.name)`,
      [user.id],
    );
    return {
      ready: readiness(user.permissions, user.roleLevel),
      units: rows.map((r) => ({
        id: Number(r.id),
        scopeType: String(r.scope_type) as HeadScope,
        name: String((r.scope_type === 'section' ? r.section_name : r.department_name) ?? 'Section'),
        locationId: Number(r.location_id),
        locationName: String(r.location_name),
        sectionId: r.section_id ? Number(r.section_id) : null,
        departmentId: r.department_id ? Number(r.department_id) : null,
        departmentName: r.department_name ? String(r.department_name) : null,
        floorId: r.floor_id ? Number(r.floor_id) : null,
      })),
    };
  }

  private static async load(user: AuthUser, assignmentId: number): Promise<HeadRow> {
    const row = await queryOne<HeadRow>(
      `SELECT id, employee_id, location_id, scope_type, department_id, section_id, previous_role_id, role_id
       FROM supervisor_assignments WHERE id = ? AND is_active = 1 AND scope_type IN ('department','section')`,
      [assignmentId],
    );
    if (!row) throw ApiError.notFound('This head assignment no longer exists. Refresh the page.');
    await assertLocationAccess(user, Number(row.location_id));
    const num = (v: number | null) => (v === null ? null : Number(v));
    return {
      ...row, id: Number(row.id), employee_id: Number(row.employee_id), location_id: Number(row.location_id),
      department_id: num(row.department_id), section_id: num(row.section_id), previous_role_id: num(row.previous_role_id), role_id: num(row.role_id),
    };
  }
}
