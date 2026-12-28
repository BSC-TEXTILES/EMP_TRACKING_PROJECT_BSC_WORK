import type { PoolConnection } from 'mysql2/promise';
import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { localTime, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertDepartmentAccess, assertLocationAccess, rawAllowedLocationIds, structuralScope } from '../lib/scope.js';
import { SOP_TARGET_TYPES, previewSopAudience, sopAppliesSql, type SopAudience, type SopTarget, type SopTargetType } from '../lib/sopAudience.js';
import type { AuthUser } from './AuthService.js';

export type SopExecStatus = 'pending' | 'completed' | 'not_completed' | 'not_applicable';
export type SopShift = 'morning' | 'evening' | 'night' | 'both';

function assertSopAdmin(user: AuthUser): void {
  const perms = user.permissions ?? [];
  if (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('sop.manage') ||
    perms.includes('org.manage') ||
    perms.includes('roles.manage')
  ) {
    return;
  }
  throw ApiError.forbidden('You do not have permission to configure SOP templates.');
}

function assertSopVerifier(user: AuthUser): void {
  const perms = user.permissions ?? [];
  if (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('sop.verify') ||
    ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager'].includes(user.roleSlug) ||
    (user.roleLevel ?? 0) >= 45
  ) {
    return;
  }
  throw ApiError.forbidden('You do not have permission to verify SOP submissions.');
}

interface AudienceInput {
  audience: SopAudience;
  targets?: SopTarget[];
}

interface NamedTarget extends SopTarget {
  name: string;
  /** Store the target belongs to; null for roles, designations and shared units. */
  locationId: number | null;
  locationName: string | null;
}

/** Target types that tie an SOP to particular stores. */
const STORE_TYPES: SopTargetType[] = ['location', 'floor', 'department', 'section'];

async function nameTargets(where: string, params: unknown[], source = 'role_sop_targets'): Promise<(NamedTarget & { templateId: number })[]> {
  const rows = await query<{ template_id: number; target_type: SopTargetType; target_id: number; name: string | null; store_id: number | null; store_name: string | null }>(
    `SELECT x.*, st.name AS store_name FROM (
       SELECT g.template_id, g.target_type, g.target_id,
              COALESCE(l.name, f.name, d.name, s.name, dg.title, r.name, e.full_name) AS name,
              CASE g.target_type WHEN 'location' THEN l.id WHEN 'floor' THEN f.location_id WHEN 'department' THEN d.location_id
                WHEN 'section' THEN COALESCE(s.location_id, sf.location_id) WHEN 'employee' THEN e.location_id END AS store_id
       FROM ${source} g
       LEFT JOIN locations l ON g.target_type = 'location' AND l.id = g.target_id
       LEFT JOIN mall_floors f ON g.target_type = 'floor' AND f.id = g.target_id
       LEFT JOIN departments d ON g.target_type = 'department' AND d.id = g.target_id
       LEFT JOIN mall_sections s ON g.target_type = 'section' AND s.id = g.target_id
       LEFT JOIN mall_floors sf ON sf.id = s.floor_id
       LEFT JOIN designations dg ON g.target_type = 'designation' AND dg.id = g.target_id
       LEFT JOIN roles r ON g.target_type = 'role' AND r.id = g.target_id
       LEFT JOIN employees e ON g.target_type = 'employee' AND e.id = g.target_id
       WHERE ${where}
     ) x LEFT JOIN locations st ON st.id = x.store_id
     ORDER BY x.template_id, x.name`,
    params,
  );
  return rows.map((r) => ({
    templateId: Number(r.template_id),
    type: r.target_type,
    id: Number(r.target_id),
    name: r.name ?? '',
    locationId: r.store_id ? Number(r.store_id) : null,
    locationName: r.store_name,
  }));
}

async function loadTargets(templateIds: number[]): Promise<Map<number, NamedTarget[]>> {
  const map = new Map<number, NamedTarget[]>();
  if (templateIds.length === 0) return map;
  for (const { templateId, ...t } of await nameTargets(`g.template_id IN (${templateIds.map(() => '?').join(',')})`, templateIds)) {
    map.set(templateId, [...(map.get(templateId) ?? []), { ...t, name: t.name || 'Removed' }]);
  }
  return map;
}

/** Could anyone in these stores get the SOP? Used to list and filter, not to decide who gets it. */
function reachesStores(audience: SopAudience, targets: NamedTarget[], stores: number[]): boolean {
  if (audience === 'everyone') return true;
  const inside = (t: NamedTarget) => t.locationId === null || stores.includes(t.locationId);
  if (targets.some((t) => t.type === 'employee' && t.locationId !== null && stores.includes(t.locationId))) return true;
  const groups = targets.filter((t) => t.type !== 'employee');
  if (groups.length === 0) return false;
  return STORE_TYPES.every((type) => {
    const used = groups.filter((t) => t.type === type);
    return used.length === 0 || used.some(inside);
  });
}

/** Why someone limited to `allowed` stores may not hand out this audience; null when they may. */
function scopeProblem(audience: SopAudience, targets: NamedTarget[], allowed: number[] | null): string | null {
  if (allowed === null) return null;
  if (audience === 'everyone') return 'You can assign SOPs only inside your own stores. Choose your store instead of Everyone.';
  const outside = targets.find((t) => (t.type === 'employee' && t.locationId === null) || (t.locationId !== null && !allowed.includes(t.locationId)));
  if (outside) return `${outside.name || 'One of the choices'} is outside the stores you can access.`;
  const groups = targets.filter((t) => t.type !== 'employee');
  const tiedToStore = STORE_TYPES.some((type) => {
    const used = groups.filter((t) => t.type === type);
    return used.length > 0 && used.every((t) => t.locationId !== null);
  });
  if (groups.length > 0 && !tiedToStore) return 'Choose your store as well, so this SOP does not reach people in other stores.';
  return null;
}

/** Validates an audience for saving or previewing and returns it without duplicates. */
async function checkAudience(user: AuthUser, input: AudienceInput): Promise<{ audience: SopAudience; targets: SopTarget[] }> {
  if (input.audience === 'everyone' && input.targets?.length) throw ApiError.badRequest('Choose either Everyone or particular people, not both.');
  const targets = [...new Map((input.targets ?? []).map((t) => [`${t.type}:${t.id}`, { type: t.type, id: t.id }])).values()];
  if (input.audience === 'targeted' && targets.length === 0) throw ApiError.badRequest('Choose who should do this SOP.');
  const named = targets.length
    ? await nameTargets('1 = 1', [], `(${targets.map((t) => `SELECT 0 AS template_id, '${SOP_TARGET_TYPES[SOP_TARGET_TYPES.indexOf(t.type)]}' AS target_type, ${Number(t.id)} AS target_id`).join(' UNION ALL ')})`)
    : [];
  const missing = named.find((t) => !t.name);
  if (missing) throw ApiError.badRequest(`A chosen ${missing.type === 'location' ? 'store' : missing.type} no longer exists. Remove it and try again.`);
  const problem = scopeProblem(input.audience, named, await rawAllowedLocationIds(user));
  if (problem) throw ApiError.forbidden(problem);
  return { audience: input.audience, targets };
}

/** A store-level manager may change an SOP only when all of it stays inside their stores. */
async function assertCanEditTemplate(user: AuthUser, templateId: number) {
  const tpl = await queryOne<{ id: number; title: string; audience: SopAudience; is_active: number; created_by: number | null }>(
    'SELECT id, title, audience, is_active, created_by FROM role_sop_templates WHERE id = ?', [templateId]);
  if (!tpl) throw ApiError.notFound('SOP template not found.');
  const targets = (await loadTargets([templateId])).get(templateId) ?? [];
  const allowed = await rawAllowedLocationIds(user);
  const orphan = allowed !== null && tpl.audience === 'targeted' && targets.length === 0 && Number(tpl.created_by) !== user.id;
  if (orphan || scopeProblem(tpl.audience, targets, allowed)) {
    throw ApiError.forbidden('This SOP is also used outside your stores. Duplicate it for your own store instead.');
  }
  return { title: tpl.title, audience: tpl.audience, isActive: Boolean(tpl.is_active), targets: targets.map((t) => ({ type: t.type, id: t.id })) };
}

/** Makes the saved targets equal to `targets`. Submissions are never touched. */
async function saveTargets(conn: PoolConnection, templateId: number, targets: SopTarget[]): Promise<void> {
  const [rows] = await conn.query<any[]>('SELECT id, target_type, target_id FROM role_sop_targets WHERE template_id = ?', [templateId]);
  const wanted = new Set(targets.map((t) => `${t.type}:${t.id}`));
  const gone = rows.filter((r) => !wanted.has(`${r.target_type}:${Number(r.target_id)}`)).map((r) => Number(r.id));
  if (gone.length) await conn.query('DELETE FROM role_sop_targets WHERE id IN (?)', [gone]);
  if (targets.length) {
    await conn.query('INSERT IGNORE INTO role_sop_targets (template_id, target_type, target_id) VALUES ?', [targets.map((t) => [templateId, t.type, t.id])]);
  }
}

export class RoleSopService {
  // ------------------------------------------------------------------ Template Configuration
  static async listTemplates(
    user: AuthUser,
    filters: {
      search?: string;
      locationId?: number;
      sectionId?: number;
      roleId?: number;
      category?: string;
      shift?: string;
      includeInactive?: boolean;
    } = {},
  ) {
    assertSopAdmin(user);
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (!filters.includeInactive) clauses.push('t.is_active = 1');
    if (filters.category) { clauses.push('t.category = ?'); params.push(filters.category); }
    if (filters.shift && filters.shift !== 'all') { clauses.push("(t.shift = ? OR t.shift = 'both')"); params.push(filters.shift); }
    if (filters.search?.trim()) {
      const term = `%${filters.search.trim()}%`;
      clauses.push('(t.title LIKE ? OR t.code LIKE ? OR t.category LIKE ? OR t.description LIKE ?)');
      params.push(term, term, term, term);
    }

    const rows = await query<Record<string, unknown>>(
      `SELECT t.* FROM role_sop_templates t ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
       ORDER BY t.is_active DESC, t.category ASC, t.sort_order ASC, t.title ASC`,
      params,
    );
    const [targets, allowed] = await Promise.all([loadTargets(rows.map((r) => Number(r.id))), rawAllowedLocationIds(user)]);

    const { locationId, sectionId, roleId } = filters;
    return rows
      .map((r) => ({ row: r, audience: String(r.audience) as SopAudience, targets: targets.get(Number(r.id)) ?? [] }))
      .filter((x) => allowed === null || reachesStores(x.audience, x.targets, allowed) || Number(x.row.created_by) === user.id)
      .filter((x) => !locationId || reachesStores(x.audience, x.targets, [locationId]))
      .filter((x) => !sectionId || x.targets.some((g) => g.type === 'section' && g.id === sectionId))
      .filter((x) => !roleId || x.targets.some((g) => g.type === 'role' && g.id === roleId))
      .map(({ row: r, audience, targets: all }) => {
        // People of other stores are counted, never named, for someone limited to their own stores.
        const shown = all.filter((g) => allowed === null || g.type !== 'employee' || (g.locationId !== null && allowed.includes(g.locationId)));
        return {
          id: Number(r.id),
          code: String(r.code),
          title: String(r.title),
          description: r.description ? String(r.description) : null,
          category: String(r.category),
          audience,
          targets: shown,
          hiddenTargets: all.length - shown.length,
          canEdit: scopeProblem(audience, all, allowed) === null && (all.length > 0 || audience === 'everyone' || allowed === null || Number(r.created_by) === user.id),
          shift: String(r.shift) as SopShift,
          timeSlot: r.time_slot ? String(r.time_slot) : null,
          deadlineTime: r.deadline_time ? String(r.deadline_time) : null,
          sortOrder: Number(r.sort_order),
          isActive: Boolean(r.is_active),
        };
      });
  }

  /** Everything the "Who should do this?" form offers, limited to the stores the user may manage. */
  static async audienceOptions(user: AuthUser) {
    assertSopAdmin(user);
    const allowed = await rawAllowedLocationIds(user);
    const inStores = (column: string, orShared: boolean) => {
      if (allowed === null) return '1 = 1';
      const own = allowed.length ? `${column} IN (${allowed.map(Number).join(',')})` : '1 = 0';
      return orShared ? `(${own} OR ${column} IS NULL)` : own;
    };
    const [locations, departments, sections, roles, employees, categories] = await Promise.all([
      query<{ id: number; name: string }>(`SELECT l.id, l.name FROM locations l WHERE l.is_active = 1 AND l.code <> 'ALL' AND ${inStores('l.id', false)} ORDER BY l.name`),
      query<{ id: number; name: string; location_id: number | null }>(
        `SELECT d.id, d.name, d.location_id FROM departments d WHERE d.is_active = 1 AND ${inStores('d.location_id', true)} ORDER BY d.name`),
      query<{ id: number; name: string; location_id: number | null; department_id: number | null }>(
        `SELECT s.id, s.name, COALESCE(s.location_id, f.location_id) AS location_id, s.department_id
         FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.is_active = 1 AND ${inStores('COALESCE(s.location_id, f.location_id)', true)} ORDER BY s.name`),
      query<{ id: number; name: string }>("SELECT id, name FROM roles WHERE slug <> 'super_admin' ORDER BY level DESC, name"),
      query<{ id: number; full_name: string; employee_code: string; location_id: number | null; department_id: number | null; section_id: number | null }>(
        `SELECT e.id, e.full_name, e.employee_code, e.location_id, e.department_id, e.section_id
         FROM employees e WHERE e.status = 'active' AND e.role_id NOT IN (SELECT id FROM roles WHERE slug = 'super_admin') AND ${inStores('e.location_id', false)} ORDER BY e.full_name`),
      query<{ category: string }>('SELECT DISTINCT category FROM role_sop_templates ORDER BY category'),
    ]);
    const num = (v: number | null) => (v ? Number(v) : null);
    return {
      canChooseEveryone: allowed === null,
      locations: locations.map((r) => ({ id: Number(r.id), name: r.name })),
      departments: departments.map((r) => ({ id: Number(r.id), name: r.name, locationId: num(r.location_id) })),
      sections: sections.map((r) => ({ id: Number(r.id), name: r.name, locationId: num(r.location_id), departmentId: num(r.department_id) })),
      roles: roles.map((r) => ({ id: Number(r.id), name: r.name })),
      employees: employees.map((r) => ({
        id: Number(r.id), name: r.full_name, code: r.employee_code,
        locationId: num(r.location_id), departmentId: num(r.department_id), sectionId: num(r.section_id),
      })),
      categories: categories.map((r) => r.category),
    };
  }

  /** Who would get an SOP with this audience, before it is saved. */
  static async previewAudience(user: AuthUser, input: AudienceInput) {
    assertSopAdmin(user);
    const { audience, targets } = await checkAudience(user, input);
    const people = await previewSopAudience(audience, targets);
    return {
      count: people.length,
      people: people.map((p) => ({ id: Number(p.id), name: p.full_name, code: p.employee_code, roleName: p.role_name, locationName: p.location_name })),
    };
  }

  static async createTemplate(
    user: AuthUser,
    input: AudienceInput & {
      code?: string;
      title: string;
      description?: string | null;
      category: string;
      shift?: SopShift;
      timeSlot?: string | null;
      deadlineTime?: string | null;
      sortOrder?: number;
    },
    ip?: string,
  ) {
    assertSopAdmin(user);
    const { audience, targets } = await checkAudience(user, input);
    const code = (input.code?.trim() || `SOP-${Date.now().toString().slice(-6)}`).toUpperCase();
    const dup = await queryOne<{ id: number }>('SELECT id FROM role_sop_templates WHERE code = ?', [code]);
    if (dup) throw ApiError.conflict(`SOP code "${code}" already exists.`);

    const id = await transaction(async (conn) => {
      const [res] = await conn.query<any>(
        `INSERT INTO role_sop_templates
         (code, title, description, category, audience, shift, time_slot, deadline_time, sort_order, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [
          code,
          input.title.trim(),
          input.description?.trim() || null,
          input.category.trim(),
          audience,
          input.shift ?? 'both',
          input.timeSlot ?? null,
          input.deadlineTime ?? null,
          input.sortOrder ?? 1,
          user.id,
        ],
      );
      await saveTargets(conn, Number(res.insertId), targets);
      return Number(res.insertId);
    });

    await recordAudit({
      actorId: user.id,
      action: 'role_sop.template.created',
      entityType: 'role_sop_template',
      entityId: id,
      after: { ...input, code },
      ip,
    });
    return { id, code };
  }

  static async updateTemplate(
    user: AuthUser,
    templateId: number,
    input: Partial<AudienceInput> & {
      title?: string;
      description?: string | null;
      category?: string;
      shift?: SopShift;
      timeSlot?: string | null;
      deadlineTime?: string | null;
      sortOrder?: number;
      isActive?: boolean;
    },
    ip?: string,
  ) {
    assertSopAdmin(user);
    const before = await assertCanEditTemplate(user, templateId);
    if (input.targets && !input.audience) throw ApiError.badRequest('Send the audience together with its targets.');
    const next = input.audience ? await checkAudience(user, { audience: input.audience, targets: input.targets }) : null;

    const sets: string[] = [];
    const params: unknown[] = [];
    if (input.title !== undefined) { sets.push('title = ?'); params.push(input.title.trim()); }
    if (input.description !== undefined) { sets.push('description = ?'); params.push(input.description?.trim() || null); }
    if (input.category !== undefined) { sets.push('category = ?'); params.push(input.category.trim()); }
    if (next) { sets.push('audience = ?'); params.push(next.audience); }
    if (input.shift !== undefined) { sets.push('shift = ?'); params.push(input.shift); }
    if (input.timeSlot !== undefined) { sets.push('time_slot = ?'); params.push(input.timeSlot); }
    if (input.deadlineTime !== undefined) { sets.push('deadline_time = ?'); params.push(input.deadlineTime); }
    if (input.sortOrder !== undefined) { sets.push('sort_order = ?'); params.push(input.sortOrder); }
    if (input.isActive !== undefined) { sets.push('is_active = ?'); params.push(Number(input.isActive)); }
    if (sets.length === 0) return { ok: true };

    await transaction(async (conn) => {
      await conn.query(`UPDATE role_sop_templates SET ${sets.join(', ')} WHERE id = ?`, [...params, templateId]);
      if (next) await saveTargets(conn, templateId, next.targets);
    });

    await recordAudit({
      actorId: user.id,
      action: 'role_sop.template.updated',
      entityType: 'role_sop_template',
      entityId: templateId,
      before,
      after: input,
      ip,
    });
    return { ok: true };
  }

  static async deleteTemplate(user: AuthUser, templateId: number, ip?: string) {
    assertSopAdmin(user);
    await assertCanEditTemplate(user, templateId);
    await execute('UPDATE role_sop_templates SET is_active = 0 WHERE id = ?', [templateId]);
    await recordAudit({
      actorId: user.id,
      action: 'role_sop.template.deactivated',
      entityType: 'role_sop_template',
      entityId: templateId,
      ip,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ Employee SOP Dashboard & Execution
  private static async getEmployeeProfile(employeeId: number) {
    return queryOne<{ id: number; location_id: number | null; floor_id: number | null; department_id: number | null; section_id: number | null }>(
      'SELECT id, location_id, floor_id, department_id, section_id FROM employees WHERE id = ?',
      [employeeId],
    );
  }

  static async getDashboard(user: AuthUser, filters: { date?: string; shift?: string } = {}) {
    const sopDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
    const emp = await this.getEmployeeProfile(user.id);
    if (!emp) throw ApiError.notFound('Employee profile not found.');

    const clauses: string[] = ['t.is_active = 1', sopAppliesSql()];
    const params: unknown[] = [];
    if (filters.shift && filters.shift !== 'all') {
      clauses.push("(t.shift = ? OR t.shift = 'both')");
      params.push(filters.shift);
    }

    const rows = await query<Record<string, unknown>>(
      `SELECT t.*, s.id AS submission_id, s.status AS exec_status, s.remarks, s.photo_evidence_url,
              s.completed_at, s.corrective_action, s.deadline_at,
              s.verification_status, s.verified_at, s.verification_note,
              vb.full_name AS verified_by_name
       FROM role_sop_templates t
       JOIN employees e ON e.id = ?
       LEFT JOIN role_sop_submissions s
         ON s.template_id = t.id AND s.sop_date = ? AND s.employee_id = e.id
       LEFT JOIN employees vb ON vb.id = s.verified_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY t.sort_order ASC, t.title ASC`,
      [user.id, sopDate, ...params],
    );

    const nowTime = localTime(); // store time, not the server's (hosting runs in UTC)
    const todayStr = today();

    const summary = {
      totalAssigned: rows.length,
      completed: 0,
      pending: 0,
      notCompleted: 0,
      notApplicable: 0,
      overdue: 0,
      completionPercent: 0,
    };

    const sops = rows.map((r) => {
      const status = (r.exec_status ? String(r.exec_status) : 'pending') as SopExecStatus;
      const deadlineTime = r.deadline_time && !user.biller ? String(r.deadline_time) : null;
      const isOverdue = !user.biller &&
        (status === 'pending' || status === 'not_completed') &&
        (sopDate < todayStr || (sopDate === todayStr && deadlineTime !== null && nowTime > deadlineTime));

      if (status === 'completed') summary.completed++;
      else if (status === 'not_completed') summary.notCompleted++;
      else if (status === 'not_applicable') summary.notApplicable++;
      else summary.pending++;
      if (isOverdue) summary.overdue++;

      return {
        templateId: Number(r.id),
        submissionId: r.submission_id ? Number(r.submission_id) : null,
        code: String(r.code),
        title: String(r.title),
        description: r.description ? String(r.description) : null,
        category: String(r.category),
        shift: String(r.shift),
        timeSlot: r.time_slot && !user.biller ? String(r.time_slot) : null,
        deadlineTime,
        status,
        isOverdue,
        remarks: r.remarks ? String(r.remarks) : null,
        photoEvidenceUrl: r.photo_evidence_url ? String(r.photo_evidence_url) : null,
        completedAt: r.completed_at ? String(r.completed_at) : null,
        correctiveAction: r.corrective_action ? String(r.corrective_action) : null,
        verificationStatus: r.verification_status ? String(r.verification_status) : 'pending',
        verifiedByName: r.verified_by_name ? String(r.verified_by_name) : null,
        verificationNote: r.verification_note ? String(r.verification_note) : null,
      };
    });

    const applicableTotal = summary.totalAssigned - summary.notApplicable;
    summary.completionPercent = applicableTotal > 0 ? Math.round((summary.completed / applicableTotal) * 1000) / 10 : 100;

    return { date: sopDate, summary, sops };
  }

  static async executeSop(
    user: AuthUser,
    input: {
      sopDate: string;
      templateId: number;
      status: SopExecStatus;
      remarks?: string | null;
      photoEvidenceUrl?: string | null;
      correctiveAction?: string | null;
    },
    ip?: string,
  ) {
    const emp = await this.getEmployeeProfile(user.id);
    if (!emp) throw ApiError.notFound('Employee profile not found.');

    const tpl = await queryOne<{ applies: number }>(
      `SELECT ${sopAppliesSql()} AS applies FROM role_sop_templates t JOIN employees e ON e.id = ? WHERE t.id = ? AND t.is_active = 1`,
      [user.id, input.templateId],
    );
    if (!tpl) throw ApiError.notFound('SOP template not found or inactive.');
    if (!tpl.applies) throw ApiError.forbidden('This SOP is not assigned to you.');

    const completedAtSql = input.status === 'completed' ? 'NOW(3)' : 'NULL';
    await execute(
      `INSERT INTO role_sop_submissions
       (sop_date, template_id, location_id, floor_id, department_id, section_id, employee_id,
        status, remarks, photo_evidence_url, completed_at, corrective_action)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${completedAtSql}, ?)
       ON DUPLICATE KEY UPDATE
         status = VALUES(status),
         remarks = VALUES(remarks),
         photo_evidence_url = VALUES(photo_evidence_url),
         completed_at = VALUES(completed_at),
         corrective_action = VALUES(corrective_action),
         verification_status = 'pending'`,
      [
        input.sopDate,
        input.templateId,
        emp.location_id,
        emp.floor_id,
        emp.department_id,
        emp.section_id,
        user.id,
        input.status,
        input.remarks ?? null,
        input.photoEvidenceUrl ?? null,
        input.correctiveAction ?? null,
      ],
    );

    await recordAudit({
      actorId: user.id,
      action: 'role_sop.executed',
      entityType: 'role_sop_submission',
      entityId: input.templateId,
      after: input,
      ip,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ Manager Monitoring & Verification
  static async getMonitor(
    user: AuthUser,
    filters: { date?: string; locationId?: number; departmentId?: number } = {},
  ) {
    assertSopVerifier(user);
    const sopDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    if (filters.departmentId) await assertDepartmentAccess(user, filters.departmentId);

    const allowedLocs = await allowedLocationIds(user);
    const struct = await structuralScope(user);

    const clauses: string[] = ['s.sop_date = ?'];
    const params: unknown[] = [sopDate];

    if (filters.locationId) {
      clauses.push('s.location_id = ?');
      params.push(filters.locationId);
    } else if (allowedLocs !== null) {
      if (allowedLocs.length === 0) return { date: sopDate, submissions: [] };
      clauses.push(`s.location_id IN (${allowedLocs.map(() => '?').join(',')})`);
      params.push(...allowedLocs);
    }
    if (filters.departmentId) {
      clauses.push('s.department_id = ?');
      params.push(filters.departmentId);
    } else if (struct.departmentIds) {
      clauses.push(`s.department_id IN (${struct.departmentIds.map(() => '?').join(',')})`);
      params.push(...struct.departmentIds);
    }

    const rows = await query<Record<string, unknown>>(
      `SELECT s.id, DATE_FORMAT(s.sop_date, '%Y-%m-%d') AS sop_date, s.status, s.remarks,
              s.photo_evidence_url, s.completed_at, s.corrective_action,
              s.verification_status, s.verification_note,
              t.title AS sop_title, t.category, t.time_slot,
              e.full_name AS employee_name, e.employee_code,
              l.name AS location_name, d.name AS department_name
       FROM role_sop_submissions s
       JOIN role_sop_templates t ON t.id = s.template_id
       JOIN employees e ON e.id = s.employee_id
       LEFT JOIN locations l ON l.id = s.location_id
       LEFT JOIN departments d ON d.id = s.department_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY s.updated_at DESC
       LIMIT 200`,
      params,
    );

    return {
      date: sopDate,
      submissions: rows.map((r) => ({
        id: Number(r.id),
        sopDate: String(r.sop_date),
        sopTitle: String(r.sop_title),
        category: String(r.category),
        timeSlot: r.time_slot ? String(r.time_slot) : null,
        employeeName: String(r.employee_name),
        employeeCode: String(r.employee_code),
        locationName: r.location_name ? String(r.location_name) : null,
        departmentName: r.department_name ? String(r.department_name) : null,
        status: String(r.status),
        remarks: r.remarks ? String(r.remarks) : null,
        photoEvidenceUrl: r.photo_evidence_url ? String(r.photo_evidence_url) : null,
        completedAt: r.completed_at ? String(r.completed_at) : null,
        correctiveAction: r.corrective_action ? String(r.corrective_action) : null,
        verificationStatus: String(r.verification_status),
        verificationNote: r.verification_note ? String(r.verification_note) : null,
      })),
    };
  }

  static async verifySubmission(
    user: AuthUser,
    submissionId: number,
    input: { verificationStatus: 'verified' | 'rejected'; verificationNote?: string | null },
    ip?: string,
  ) {
    assertSopVerifier(user);
    const sub = await queryOne<{ id: number; location_id: number | null; department_id: number | null }>(
      'SELECT id, location_id, department_id FROM role_sop_submissions WHERE id = ?',
      [submissionId],
    );
    if (!sub) throw ApiError.notFound('SOP submission not found.');
    if (sub.location_id) await assertLocationAccess(user, Number(sub.location_id));
    if (sub.department_id) await assertDepartmentAccess(user, Number(sub.department_id));

    await execute(
      'UPDATE role_sop_submissions SET verification_status = ?, verified_by = ?, verified_at = NOW(3), verification_note = ? WHERE id = ?',
      [input.verificationStatus, user.id, input.verificationNote ?? null, submissionId],
    );
    await recordAudit({
      actorId: user.id,
      action: `role_sop.submission.${input.verificationStatus}`,
      entityType: 'role_sop_submission',
      entityId: submissionId,
      after: input,
      ip,
    });
    return { ok: true };
  }
}
