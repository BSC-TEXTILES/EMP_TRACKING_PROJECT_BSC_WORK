import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertLocationAccess, storeManagerIds } from '../lib/scope.js';
import { sopAppliesSql } from '../lib/sopAudience.js';
import { broadcastEvent, emitToEmployee } from '../realtime/io.js';
import { AuthService, type AuthUser } from './AuthService.js';
import { HEAD_REMOVED_REASON, HierarchyService, LINE_REASON } from './HierarchyService.js';
import { NotificationService } from './NotificationService.js';
import { OrgAssignmentService, type AssignmentTargetFields } from './OrgAssignmentService.js';
import { StoreOrgService } from './StoreOrgService.js';

export type HeadScope = 'department' | 'section';

/**
 * Roles that can be given to a section or department head from the Heads screen.
 * All are store supervisor roles below store-management level, so this screen can
 * never be used to hand out manager, HR or administrator access.
 */
export const HEAD_ROLE_SLUGS = [
  'section_supervisor',
  'saree_department_head',
  'saree_section_supervisor',
  'kids_supervisor',
  'ladies_supervisor',
  'mens_supervisor',
  'billing_supervisor',
  'cashier_supervisor',
  'packing_supervisor',
  'housekeeping_supervisor',
  'stock_inward_outward_manager',
  'floor_maintenance_supervisor',
  'junior_admin_manager',
  'ground_floor_supervisor',
  'first_floor_supervisor',
];

/** Kept on the reporting history, so removing a head can undo exactly what assigning them did. */
const REPORTING_REASON = 'Placed under section / department head';
const TEAM_REASON = 'Allocated to section / department head';
const REQUEST_REASON = 'Approved employee request';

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
      `SELECT sa.id, sa.employee_id, e.full_name, e.employee_code, e.photo_url, e.status, e.app_access, sa.location_id, l.name AS location_name,
              sa.scope_type, sa.department_id, d.name AS department_name, sa.section_id, s.name AS section_name,
              s.department_id AS section_department_id, e.role_id, r.name AS role_name, r.level AS role_level, m.full_name AS manager_name, mr.name AS manager_role,
              (SELECT COUNT(*) FROM employees t WHERE t.status = 'active' AND t.id <> sa.employee_id AND t.location_id = sa.location_id
                 AND ((sa.scope_type = 'section' AND t.section_id = sa.section_id)
                   OR (sa.scope_type = 'department' AND t.department_id = sa.department_id))) AS team_count,
              (SELECT COUNT(*) FROM role_sop_templates t WHERE t.is_active = 1 AND ${sopAppliesSql()}) AS sop_count
       FROM supervisor_assignments sa
       JOIN employees e ON e.id = sa.employee_id
       JOIN roles r ON r.id = e.role_id
       LEFT JOIN employees m ON m.id = e.manager_id
       LEFT JOIN roles mr ON mr.id = m.role_id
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
        canSignIn: Number(r.app_access) === 1,
        reportsTo: r.manager_name ? { name: String(r.manager_name), role: String(r.manager_role) } : null,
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
        /** People of this unit who report to nobody in particular and could report to this head. */
        toPlace: (await this.waitingForHead(this.toHeadRow(r as unknown as HeadRow))).length,
      })),
    );
    return { heads, roles: await this.roles() };
  }

  static async assign(
    user: AuthUser,
    input: {
      employeeId: number; locationId: number; scopeType: HeadScope;
      departmentId?: number | null; sectionId?: number | null;
      /** One person can look after several departments (or several sections) of a store. */
      unitIds?: number[];
      roleId?: number | null;
      /** Also put the unit's people under this head in the organisation. */
      placeTeam?: boolean;
    },
    ip?: string,
  ) {
    assertHeadAdmin(user);
    return this.makeHead(user, input, ip);
  }

  /** Saves the assignment; who may do it is checked by the caller. */
  private static async makeHead(user: AuthUser, input: Parameters<typeof SectionHeadService.assign>[1], ip?: string, approved = false) {
    await assertLocationAccess(user, input.locationId);
    const single = input.scopeType === 'department' ? input.departmentId : input.sectionId;
    const unitIds = [...new Set([...(input.unitIds ?? []), ...(single ? [single] : [])])];
    if (unitIds.length === 0) throw ApiError.badRequest(`Choose at least one ${input.scopeType}.`);
    // Everything is checked before the first one is saved, so nobody ends up head of only half the list.
    const table = input.scopeType === 'department' ? 'departments' : 'mall_sections';
    const units = await query<{ id: number; name: string; location_id: number | null; is_active: number }>(
      `SELECT id, name, location_id, is_active FROM ${table} WHERE id IN (${unitIds.map(() => '?').join(',')})`, unitIds);
    if (units.length !== unitIds.length) throw ApiError.badRequest(`A chosen ${input.scopeType} no longer exists. Refresh the page.`);
    const wrong = units.find((u) => !u.is_active || (u.location_id !== null && Number(u.location_id) !== input.locationId));
    if (wrong) throw ApiError.badRequest(`${wrong.name} is inactive or belongs to another store.`);
    if (input.roleId) await this.checkRole(user, input.employeeId, input.roleId);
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
    const column = input.scopeType === 'department' ? 'department_id' : 'section_id';
    const held = new Set((await query<{ unit: number }>(
      `SELECT ${column} AS unit FROM supervisor_assignments WHERE employee_id = ? AND location_id = ? AND scope_type = ? AND is_active = 1`,
      [input.employeeId, input.locationId, input.scopeType],
    )).map((r) => Number(r.unit)));
    const fresh = unitIds.filter((unitId) => !held.has(unitId));
    if (fresh.length === 0) throw ApiError.conflict(`This person is already head of ${unitIds.length === 1 ? `this ${input.scopeType}` : `these ${input.scopeType}s`}.`);

    const ids: number[] = [];
    for (const unitId of fresh) {
      const { id } = await StoreOrgService.assignSupervisor(
        user,
        {
          employeeId: input.employeeId,
          locationId: input.locationId,
          scopeType: input.scopeType,
          departmentId: input.scopeType === 'department' ? unitId : null,
          sectionId: input.scopeType === 'section' ? unitId : null,
          isPrimary: true,
        },
        ip,
        approved,
      );
      ids.push(id);
    }
    await this.placeInUnit(input.employeeId, ids[0]);
    if (input.roleId) await this.giveRole(user, ids[0], input.roleId, ip);
    else emitToEmployee(input.employeeId, 'permissions:updated', { employeeId: input.employeeId });
    let placed = 0;
    if (input.placeTeam) for (const id of ids) placed += (await this.placeTeam(user, id, ip)).placed;
    await this.updateLine(user);
    this.structureChanged(ids[0]);
    return { id: ids[0], ids, placed };
  }

  /** The head goes under the next role of the store, and people without a manager follow. */
  private static async updateLine(user: AuthUser) {
    await HierarchyService.ensureStructure(user.id).catch((error) => console.warn('[hierarchy] ensure failed', error));
  }

  /** Every open Organisation, Heads and Employees page refreshes itself. */
  private static structureChanged(id: number) {
    broadcastEvent('org:structure-updated', { kind: 'head', id });
    broadcastEvent('hierarchy:updated', { kind: 'head', id });
  }

  /**
   * People of the unit who can be put under its head: they report to nobody, to the Super Admin,
   * or to someone who left. For a section, also those reporting to the head of its department.
   * A reporting manager somebody chose is never replaced.
   */
  private static async waitingForHead(head: HeadRow): Promise<number[]> {
    const section = head.scope_type === 'section';
    const [rows, above] = await Promise.all([
      query<{ id: number }>(
        `SELECT e.id FROM employees e
         JOIN roles r ON r.id = e.role_id
         JOIN employees h ON h.id = ? AND h.status = 'active'
         JOIN roles hr ON hr.id = h.role_id
         LEFT JOIN employees m ON m.id = e.manager_id
         LEFT JOIN roles mr ON mr.id = m.role_id
         WHERE e.status = 'active' AND e.id <> h.id AND e.location_id = ? AND e.${section ? 'section_id' : 'department_id'} = ?
           AND r.level < 40 AND r.level <= hr.level
           AND (m.id IS NULL OR m.status <> 'active' OR mr.slug = 'super_admin'
             OR mr.slug IN ('store_manager','assistant_store_manager') AND EXISTS (SELECT 1 FROM reporting_assignments ra WHERE ra.employee_id = e.id AND ra.effective_to IS NULL AND ra.manager_id = e.manager_id AND ra.reason IN (?, ?))
             ${section ? `OR EXISTS (SELECT 1 FROM supervisor_assignments dh JOIN mall_sections s ON s.department_id = dh.department_id
                 WHERE s.id = e.section_id AND dh.employee_id = m.id AND dh.location_id = e.location_id AND dh.scope_type = 'department' AND dh.is_active = 1)` : ''})
           AND (e.assigned_supervisor_id IS NULL OR e.assigned_supervisor_id = h.id
             OR NOT EXISTS (SELECT 1 FROM supervisor_assignments o WHERE o.employee_id = e.assigned_supervisor_id AND o.is_active = 1))
           AND NOT EXISTS (SELECT 1 FROM supervisor_assignments own WHERE own.employee_id = e.id AND own.is_active = 1
             AND own.scope_type IN (${section ? "'department','section'" : "'department'"}))`,
        [head.employee_id, head.location_id, section ? head.section_id : head.department_id, LINE_REASON, HEAD_REMOVED_REASON],
      ),
      query<{ id: number }>(
        `WITH RECURSIVE up AS (SELECT id, manager_id FROM employees WHERE id = ? UNION SELECT e.id, e.manager_id FROM employees e JOIN up ON e.id = up.manager_id)
         SELECT id FROM up`, [head.employee_id]),
    ]);
    const chain = new Set(above.map((r) => Number(r.id)));
    return rows.map((r) => Number(r.id)).filter((id) => !chain.has(id));
  }

  /** Puts the unit's people under this head in the organisation. */
  static async placeTeam(user: AuthUser, assignmentId: number, ip?: string) {
    assertHeadAdmin(user);
    const head = await this.load(user, assignmentId);
    const employeeIds = await this.waitingForHead(head);
    if (employeeIds.length > 0) {
      await OrgAssignmentService.executeAssignment(user, { match: { employeeIds }, target: { managerId: head.employee_id }, reason: REPORTING_REASON }, ip);
    }
    return { placed: employeeIds.length };
  }

  /** People this screen put under the head go to the unit's other head, or one step up. */
  private static async releaseTeam(user: AuthUser, head: HeadRow, ip?: string, approved = false): Promise<number> {
    const section = head.scope_type === 'section';
    const employeeIds = (await query<{ id: number }>(
      `SELECT DISTINCT e.id FROM employees e
       JOIN reporting_assignments ra ON ra.employee_id = e.id AND ra.effective_to IS NULL AND ra.manager_id = e.manager_id AND ra.reason IN (?, ?, ?, ?)
       WHERE e.manager_id = ? AND e.location_id = ? AND e.${section ? 'section_id' : 'department_id'} = ?
         AND NOT EXISTS (SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = e.manager_id AND sa.is_active = 1 AND sa.location_id = e.location_id
           AND ((sa.scope_type = 'section' AND sa.section_id = e.section_id) OR (sa.scope_type = 'department' AND sa.department_id = e.department_id)))`,
      [REPORTING_REASON, TEAM_REASON, REQUEST_REASON, LINE_REASON, head.employee_id, head.location_id, section ? head.section_id : head.department_id],
    )).map((r) => Number(r.id));
    if (employeeIds.length === 0) return 0;
    const next = await queryOne<{ id: number }>(
      `SELECT sa.employee_id AS id FROM supervisor_assignments sa JOIN employees h ON h.id = sa.employee_id AND h.status = 'active'
       LEFT JOIN mall_sections s ON s.id = ?
       WHERE sa.is_active = 1 AND sa.location_id = ? AND sa.employee_id <> ?
         AND ((sa.scope_type = 'section' AND sa.section_id = ?) OR (sa.scope_type = 'department' AND sa.department_id = COALESCE(?, s.department_id)))
       ORDER BY sa.scope_type = 'section' DESC, sa.id LIMIT 1`,
      [head.section_id, head.location_id, head.employee_id, head.section_id, head.department_id],
    );
    const up = await queryOne<{ manager_id: number | null }>('SELECT manager_id FROM employees WHERE id = ?', [head.employee_id]);
    const above = up?.manager_id ? Number(up.manager_id) : null;
    const target = next ? Number(next.id) : above;
    // The other head may be one of these people, or report to one of them; those go one step up.
    const blocked = new Set<number>();
    if (next) {
      const chain = await query<{ id: number }>(
        `WITH RECURSIVE up AS (SELECT id, manager_id FROM employees WHERE id = ? UNION SELECT e.id, e.manager_id FROM employees e JOIN up ON e.id = up.manager_id)
         SELECT id FROM up`, [target]);
      chain.forEach((r) => blocked.add(Number(r.id)));
    }
    const move = async (ids: number[], managerId: number | null) => {
      if (ids.length > 0) await OrgAssignmentService.executeAssignment(user, { match: { employeeIds: ids }, target: { managerId }, reason: HEAD_REMOVED_REASON }, ip, approved);
    };
    await move(employeeIds.filter((id) => blocked.has(id)), above);
    await move(employeeIds.filter((id) => !blocked.has(id)), target);
    return employeeIds.length;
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
    return this.giveRole(user, assignmentId, roleId, ip);
  }

  private static async giveRole(user: AuthUser, assignmentId: number, roleId: number, ip?: string) {
    const head = await this.load(user, assignmentId);
    const { role, current } = await this.checkRole(user, head.employee_id, roleId);
    if (Number(current.role_id) === roleId) return { ok: true };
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

  /** Whether this person can be given this head role. */
  private static async checkRole(user: AuthUser, employeeId: number, roleId: number) {
    const [role, current] = await Promise.all([
      queryOne<{ id: number; slug: string; name: string }>('SELECT id, slug, name FROM roles WHERE id = ?', [roleId]),
      queryOne<{ role_id: number; level: number; slug: string; name: string }>(
        'SELECT e.role_id, r.level, r.slug, r.name FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ?',
        [employeeId],
      ),
    ]);
    if (!role || !HEAD_ROLE_SLUGS.includes(role.slug)) throw ApiError.badRequest('Choose one of the listed head roles.');
    if (!current) throw ApiError.notFound('Employee not found.');
    if (Number(current.role_id) !== roleId) {
      if (employeeId === user.id) throw ApiError.badRequest('You cannot change your own role.');
      if (Number(current.level) >= 40) {
        throw ApiError.badRequest(`${current.name} is already a higher role. Keep it as it is, or change it under Roles & Access.`);
      }
    }
    return { role, current };
  }

  static async remove(user: AuthUser, assignmentId: number, ip?: string) {
    assertHeadAdmin(user);
    return this.takeAway(user, assignmentId, ip);
  }

  private static async takeAway(user: AuthUser, assignmentId: number, ip?: string, approved = false) {
    const head = await this.load(user, assignmentId);
    await StoreOrgService.removeSupervisor(user, assignmentId, ip, approved);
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
    const released = await this.releaseTeam(user, head, ip, approved);
    await this.updateLine(user);
    emitToEmployee(head.employee_id, 'permissions:updated', { employeeId: head.employee_id });
    this.structureChanged(assignmentId);
    return { ok: true, roleRestored, released };
  }

  /** The section of a department this person runs as a whole, in the store they run it in. */
  private static async ownSection(user: AuthUser, unitId: number, sectionId: number) {
    const row = await queryOne<{ location_id: number; department_id: number; name: string }>(
      `SELECT sa.location_id, sa.department_id, s.name FROM supervisor_assignments sa JOIN mall_sections s ON s.id = ? AND s.is_active = 1 AND s.department_id = sa.department_id
         AND (s.location_id = sa.location_id OR s.location_id IS NULL)
       WHERE sa.id = ? AND sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type = 'department'`, [sectionId, unitId, user.id]);
    if (!row) throw ApiError.forbidden('Only the head of the whole department can choose the head of this section.');
    return { locationId: Number(row.location_id), departmentId: Number(row.department_id), name: row.name };
  }

  /**
   * A department head makes somebody of their own team head of a section of their department. The new
   * head gets the plain section role and looks after that section only. Whether the person can sign in
   * stays with the administrators, who are told.
   */
  static async assignInDepartment(user: AuthUser, unitId: number, sectionId: number, employeeId: number, ip?: string) {
    const section = await this.ownSection(user, unitId, sectionId);
    if (employeeId === user.id) throw ApiError.badRequest('You already look after the whole department.');
    const person = await queryOne<{ full_name: string; level: number; app_access: number }>(
      `SELECT e.full_name, r.level, e.app_access FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ? AND e.status = 'active' AND e.location_id = ? AND e.department_id = ?`,
      [employeeId, section.locationId, section.departmentId]);
    if (!person) throw ApiError.forbidden('Choose an active employee of your own department.');
    if (Number(person.level) >= 39) throw ApiError.forbidden('Managers are assigned by the administrators.');
    // Somebody who already has a supervisor role keeps it.
    const role = Number(person.level) >= 30 ? null : await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'section_supervisor'");
    const { id } = await this.makeHead(user, { employeeId, locationId: section.locationId, scopeType: 'section', sectionId, roleId: role ? Number(role.id) : null }, ip, true);
    const canSignIn = Number(person.app_access) === 1;
    const admins = (await query<{ id: number }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.status = 'active' AND r.slug = 'super_admin'")).map((r) => Number(r.id));
    const tell = (employeeIds: number[], title: string, body: string, link: string) => NotificationService.notify({ employeeIds: employeeIds.filter((e) => e !== user.id), type: 'employee', actorId: user.id, title, body, link });
    await tell([...new Set([...(await storeManagerIds(section.locationId)), ...admins])], `${person.full_name} is now head of ${section.name}`,
      `${user.fullName} chose them.${canSignIn ? '' : ' They cannot sign in yet: give them access under User Access.'}`, canSignIn ? '/heads-work' : '/admin/user-access');
    if (canSignIn) await tell([employeeId], `You are now head of ${section.name}`, 'Mark attendance, your checklist and your SOPs under My Section.', '/my-section');
    return { id, canSignIn };
  }

  /** Takes back a section head this department head chose; others are changed by the administrators. */
  static async removeInDepartment(user: AuthUser, unitId: number, sectionId: number, assignmentId: number, ip?: string) {
    const section = await this.ownSection(user, unitId, sectionId);
    const row = await queryOne<{ assigned_by: number | null }>(
      "SELECT assigned_by FROM supervisor_assignments WHERE id = ? AND section_id = ? AND location_id = ? AND scope_type = 'section' AND is_active = 1", [assignmentId, sectionId, section.locationId]);
    if (!row) throw ApiError.notFound('This person is no longer head of the section.');
    if (Number(row.assigned_by) !== user.id) throw ApiError.forbidden('This head was chosen by an administrator, who can also change it.');
    return this.takeAway(user, assignmentId, ip, true);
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
    return this.moveToHead(user, await this.load(user, assignmentId), input, TEAM_REASON, ip);
  }

  /**
   * Carries out an approved employee request. The caller has checked who approved it, so the
   * approver does not need the right to change the organisation.
   */
  static async moveApproved(user: AuthUser, input: { assignmentId: number; headId: number; employeeId: number }, ip?: string) {
    const head = await this.load(user, input.assignmentId).catch(() => null);
    if (!head || head.employee_id !== input.headId) throw ApiError.conflict('The person who asked no longer looks after this department. Do not approve this request.');
    // Somebody above the head cannot report to them; their manager then stays as it is.
    const above = await query<{ id: number }>(
      `WITH RECURSIVE up AS (SELECT id, manager_id FROM employees WHERE id = ? UNION SELECT e.id, e.manager_id FROM employees e JOIN up ON e.id = up.manager_id)
       SELECT id FROM up`, [head.employee_id]);
    const makeManager = !above.some((r) => Number(r.id) === input.employeeId);
    return this.moveToHead(user, head, { employeeIds: [input.employeeId], makeManager }, REQUEST_REASON, ip, true);
  }

  private static async moveToHead(user: AuthUser, head: HeadRow, input: { employeeIds: number[]; makeManager: boolean }, reason: string, ip?: string, approved = false) {
    const assignmentId = head.id;
    const ids = await this.storeEmployees(head, input.employeeIds);
    const manager = input.makeManager ? { managerId: head.employee_id } : {};
    const move = async (employeeIds: number[], target: AssignmentTargetFields) => {
      if (employeeIds.length > 0) {
        await OrgAssignmentService.executeAssignment(user, { match: { employeeIds }, target, reason }, ip, approved);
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
         WHERE e.id IN (${ids.map(() => '?').join(',')}) AND ${approved ? '1 = 1' : 's.department_id IS NOT NULL'} AND NOT (s.department_id <=> ?)`,
        [...ids, head.department_id],
      )).map((r) => Number(r.id));
      // Somebody from another floor now works on the floor of this department.
      const dept = approved ? await queryOne<{ floor_id: number | null }>('SELECT floor_id FROM departments WHERE id = ?', [head.department_id]) : null;
      const floor = dept?.floor_id ? { floorId: Number(dept.floor_id) } : {};
      await move(ids.filter((id) => !foreign.includes(id)), { departmentId: head.department_id!, ...floor, ...manager });
      await move(foreign, { departmentId: head.department_id!, sectionId: null, ...floor, ...manager });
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
    const around = rows.length === 0 ? [] : await query<Record<string, unknown>>(
      `SELECT sa.scope_type, sa.location_id, COALESCE(sa.section_id, sa.department_id) AS unit_id, h.full_name FROM supervisor_assignments sa JOIN employees h ON h.id = sa.employee_id AND h.status = 'active'
       WHERE sa.is_active = 1 AND sa.employee_id <> ? AND ((sa.scope_type = 'section' AND sa.section_id IN (?)) OR (sa.scope_type = 'department' AND sa.department_id IN (?))) ORDER BY h.full_name`,
      [user.id, [0, ...rows.map((r) => Number(r.section_id ?? 0))], [0, ...rows.map((r) => Number(r.department_id ?? 0))]]);
    return {
      ready: readiness(user.permissions, user.roleLevel),
      units: rows.map((r) => ({
        id: Number(r.id),
        /** The other heads of the same unit, and for a section the heads of its department. */
        sharedWith: around.filter((h) => h.scope_type === r.scope_type && Number(h.location_id) === Number(r.location_id) && Number(h.unit_id) === Number(r.scope_type === 'section' ? r.section_id : r.department_id)).map((h) => String(h.full_name)),
        departmentHeads: r.scope_type !== 'section' ? [] : around.filter((h) => h.scope_type === 'department' && Number(h.location_id) === Number(r.location_id) && Number(h.unit_id) === Number(r.department_id)).map((h) => String(h.full_name)),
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
    return this.toHeadRow(row);
  }

  private static toHeadRow(row: HeadRow): HeadRow {
    const num = (v: number | null) => (v === null ? null : Number(v));
    return {
      ...row, id: Number(row.id), employee_id: Number(row.employee_id), location_id: Number(row.location_id),
      department_id: num(row.department_id), section_id: num(row.section_id), previous_role_id: num(row.previous_role_id), role_id: num(row.role_id),
    };
  }
}
