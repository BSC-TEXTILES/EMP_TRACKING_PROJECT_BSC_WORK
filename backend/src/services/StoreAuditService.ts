import { execute, query, queryOne, transaction } from '../db/index.js';
import { ensureStoreAuditSchema } from '../db/ensureMallSchema.js';
import { recordAudit } from '../lib/audit.js';
import { addDays, formatDateDDMMYYYY, localDate, parseUtc, toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { getSelectedLocationId } from '../lib/locationContext.js';
import { AUDIT_CONDUCT, AUDIT_VERIFY } from '../lib/rbac.js';
import { allowedLocationIds, rawAllowedLocationIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import { AuthService, type AuthUser } from './AuthService.js';
import { NotificationService } from './NotificationService.js';
import {
  computeAuditSummary,
  formatAuditDate,
  renderAuditCsv,
  renderAuditExcel,
  renderAuditPdf,
  reportFileBase,
  shiftLabel,
  type AuditItemStatus,
  type AuditReportData,
} from './audit/auditReport.js';

export type AuditShift = 'morning' | 'night';
export type IssuePriority = 'low' | 'medium' | 'high' | 'critical';
export type ActionStatus = 'open' | 'in_progress' | 'pending_verification' | 'resolved' | 'reopened';

export interface AuditItemInput {
  sopTaskId: number;
  status: AuditItemStatus;
  notes?: string | null;
  naReason?: string | null;
  priority?: IssuePriority | null;
  assignedDepartment?: string | null;
  correctiveAction?: string | null;
  dueDate?: string | null;
  responsibleEmployeeId?: number | null;
}

export interface AuditContextInput {
  auditDate: string;
  floorId: number;
  shift: AuditShift;
  locationId?: number | null;
  managerId?: number | null;
  items: AuditItemInput[];
}

// ------------------------------------------------------------------- Scope

interface AuditScope {
  canConduct: boolean;
  canVerify: boolean;
  /** null = every location */
  locations: number[] | null;
  /** null = every floor */
  floors: number[] | null;
}

/** Roles that audit every store. Everyone else is kept to the stores they are permitted. */
const ALL_STORE_ROLES = ['super_admin', 'general_manager'];

/** The three store roles every store should have for its audits. */
const STORE_AUDIT_ROLES = [
  { slug: 'store_manager', name: 'Store Manager' },
  { slug: 'assistant_store_manager', name: 'Assistant Store Manager' },
  { slug: 'junior_admin_manager', name: 'Junior Admin Manager' },
];

function hasPerm(user: AuthUser, code: string): boolean {
  const perms = user.permissions ?? [];
  return user.roleSlug === 'super_admin' || perms.includes('*') || perms.includes(code);
}

async function auditScope(user: AuthUser): Promise<AuditScope> {
  const canConduct = hasPerm(user, AUDIT_CONDUCT);
  const canVerify = hasPerm(user, AUDIT_VERIFY);
  if (ALL_STORE_ROLES.includes(user.roleSlug)) {
    // The store switcher narrows people who can switch to every store; for a manager tied to
    // one store it is always set, and must not hide the others.
    const selected = getSelectedLocationId();
    const narrowed = selected !== null && (await rawAllowedLocationIds(user)) === null;
    return { canConduct, canVerify, locations: narrowed ? [selected] : null, floors: null };
  }
  const grantRows = await query<{ floor_id: number }>(
    'SELECT floor_id FROM employee_floor_access WHERE employee_id = ?',
    [user.id],
  ).catch(() => [] as { floor_id: number }[]);
  return {
    canConduct,
    canVerify,
    locations: await allowedLocationIds(user),
    // Explicit floor grants narrow a person to those floors.
    floors: grantRows.length > 0 ? grantRows.map((r) => Number(r.floor_id)) : null,
  };
}

function floorAllowed(scope: AuditScope, floorId: number): boolean {
  return scope.floors === null || scope.floors.includes(floorId);
}

/** Old audits saved without a store are visible only to people who see every store. */
function locationAllowed(scope: AuditScope, locationId: number | null): boolean {
  return scope.locations === null || (locationId !== null && scope.locations.includes(locationId));
}

function canView(scope: AuditScope): boolean {
  return scope.canConduct || scope.canVerify;
}

function assertCanView(scope: AuditScope): void {
  if (!canView(scope)) throw ApiError.forbidden('Store audits are for Store Managers, Assistant Store Managers and Junior Admin Managers.');
}

function assertCanConduct(scope: AuditScope): void {
  if (!scope.canConduct) throw ApiError.forbidden('You do not have permission to conduct store audits.');
}

function scopeSql(scope: AuditScope, alias = 'r'): { clause: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (scope.locations !== null) {
    if (scope.locations.length === 0) parts.push('1 = 0');
    else {
      parts.push(`${alias}.location_id IN (${scope.locations.map(() => '?').join(',')})`);
      params.push(...scope.locations);
    }
  }
  if (scope.floors !== null) {
    if (scope.floors.length === 0) parts.push('1 = 0');
    else {
      parts.push(`${alias}.floor_id IN (${scope.floors.map(() => '?').join(',')})`);
      params.push(...scope.floors);
    }
  }
  return { clause: parts.length ? parts.join(' AND ') : '1 = 1', params };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}
function strOrNull(v: unknown): string | null {
  return v === null || v === undefined || v === '' ? null : String(v);
}
function dateOnly(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

// --------------------------------------------------------------- Service

export class StoreAuditService {
  /** Floors, stores and people the user may pick when starting an audit. */
  static async getSetup(user: AuthUser) {
    await ensureStoreAuditSchema();
    const scope = await auditScope(user);
    assertCanView(scope);
    const floorRows = await query<{ id: number; name: string; code: string; location_id: number | null }>(
      'SELECT id, name, code, location_id FROM mall_floors WHERE is_active = 1 ORDER BY sort_order ASC, name ASC',
    );
    const floors = floorRows
      .filter((f) => floorAllowed(scope, Number(f.id)))
      .filter((f) => f.location_id === null || locationAllowed(scope, Number(f.location_id)))
      .map((f) => ({ id: Number(f.id), name: String(f.name), code: String(f.code), locationId: f.location_id ? Number(f.location_id) : null }));

    const locRows = await query<{ id: number; name: string; code: string }>(
      "SELECT id, name, code FROM locations WHERE is_active = 1 AND code <> 'ALL' ORDER BY name ASC",
    );
    const locations = locRows
      .filter((l) => scope.locations === null || scope.locations.includes(Number(l.id)))
      .map((l) => ({ id: Number(l.id), name: String(l.name), code: String(l.code) }));

    const deptRows = await query<{ department: string }>(
      'SELECT department, MIN(sort_order) AS o FROM sop_tasks WHERE is_active = 1 GROUP BY department ORDER BY o ASC',
    );
    return {
      floors,
      locations,
      departments: deptRows.map((d) => String(d.department)),
      defaultLocationId: user.locationId && (scope.locations === null || scope.locations.includes(Number(user.locationId))) ? Number(user.locationId) : (locations[0]?.id ?? null),
      canConduct: scope.canConduct,
      canVerify: scope.canVerify,
      canManageSop: scope.canVerify && hasPerm(user, 'checklist.manage'),
    };
  }

  /**
   * Who can audit, grouped by store, from the permissions people really hold (role plus any
   * personal change). Read-only: access is given by role. Someone in an audit role whose own
   * permissions were customised without it is listed too, marked as having no access.
   */
  static async whoCanAudit(user: AuthUser) {
    const scope = await auditScope(user);
    assertCanView(scope);
    const rows = await query<{ id: number; full_name: string; employee_code: string; location_id: number | null; role_id: number; slug: string; role_name: string; level: number }>(
      `SELECT e.id, e.full_name, e.employee_code, e.location_id, e.role_id, r.slug, r.name AS role_name, r.level
       FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.status = 'active' AND (
         r.slug IN (${STORE_AUDIT_ROLES.map(() => '?').join(',')})
         OR EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id AND p.code IN (?, ?))
         OR EXISTS (SELECT 1 FROM user_permissions up JOIN permissions p ON p.id = up.permission_id WHERE up.employee_id = e.id AND up.effect = 'grant' AND p.code IN (?, ?))
         OR EXISTS (SELECT 1 FROM user_access_profiles uap WHERE uap.employee_id = e.id AND (uap.full_project_access = 1 OR uap.permission_mode = 'full_access')))
       ORDER BY r.level DESC, e.full_name`,
      [...STORE_AUDIT_ROLES.map((r) => r.slug), AUDIT_CONDUCT, AUDIT_VERIFY, AUDIT_CONDUCT, AUDIT_VERIFY],
    );
    const people = await Promise.all(rows.map(async (r) => {
      const permissions = await AuthService.permissionsFor(Number(r.id), Number(r.role_id));
      const actor = { id: Number(r.id), permissions, roleSlug: r.slug, locationId: r.location_id ? Number(r.location_id) : null } as AuthUser;
      return {
        stores: ALL_STORE_ROLES.includes(r.slug) ? null : await rawAllowedLocationIds(actor),
        view: { id: actor.id, name: r.full_name, code: r.employee_code, roleSlug: r.slug, roleName: r.role_name, canConduct: hasPerm(actor, AUDIT_CONDUCT), canVerify: hasPerm(actor, AUDIT_VERIFY) },
      };
    }));
    const stores = (await query<{ id: number; name: string }>("SELECT id, name FROM locations WHERE is_active = 1 AND code <> 'ALL' ORDER BY name"))
      .filter((l) => locationAllowed(scope, Number(l.id)));
    return {
      allStores: people.filter((p) => p.stores === null).map((p) => p.view),
      stores: stores.map((l) => {
        const here = people.filter((p) => p.stores?.includes(Number(l.id))).map((p) => p.view);
        return {
          id: Number(l.id),
          name: l.name,
          people: here,
          missingRoles: STORE_AUDIT_ROLES.filter((r) => !here.some((p) => p.roleSlug === r.slug && p.canConduct)).map((r) => r.name),
        };
      }),
    };
  }

  /** People who can be assigned as floor in-charge or issue owner for a store. */
  static async listAssignees(user: AuthUser, locationId: number | null) {
    const scope = await auditScope(user);
    assertCanView(scope);
    if (locationId && !locationAllowed(scope, locationId)) throw ApiError.forbidden('You do not have access to this store.');
    const clauses = ["e.status = 'active'"];
    const params: unknown[] = [];
    if (locationId) { clauses.push('e.location_id = ?'); params.push(locationId); }
    else if (scope.locations !== null) {
      clauses.push(scope.locations.length ? `e.location_id IN (${scope.locations.map(() => '?').join(',')})` : '1 = 0');
      params.push(...scope.locations);
    }
    const rows = await query<{ id: number; full_name: string; employee_code: string; designation: string | null; floor_name: string | null }>(
      `SELECT e.id, e.full_name, e.employee_code, dg.title AS designation, mf.name AS floor_name
       FROM employees e
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN mall_floors mf ON mf.id = e.floor_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY e.full_name ASC
       LIMIT 2000`,
      params,
    );
    return rows.map((r) => ({
      id: Number(r.id),
      name: String(r.full_name),
      code: String(r.employee_code),
      designation: r.designation ? String(r.designation) : null,
      floorName: r.floor_name ? String(r.floor_name) : null,
    }));
  }

  private static async resolveContext(user: AuthUser, scope: AuditScope, p: { locationId?: number | null; floorId?: number | null }) {
    const locationId = p.locationId ?? (user.locationId ? Number(user.locationId) : null);
    if (locationId !== null) {
      const loc = await queryOne<{ code: string }>('SELECT code FROM locations WHERE id = ?', [locationId]);
      if (!loc) throw ApiError.badRequest('Selected store does not exist.');
      if (loc.code === 'ALL') throw ApiError.badRequest('Select a specific store for the audit, not "All Locations".');
    }
    if (!locationAllowed(scope, locationId)) throw ApiError.forbidden('You do not have access to this store.');

    let floorId = p.floorId ?? null;
    if (!floorId) {
      const candidates = await query<{ id: number }>(
        'SELECT id FROM mall_floors WHERE is_active = 1 AND (location_id IS NULL OR location_id = ?) ORDER BY sort_order ASC, id ASC', [locationId]);
      floorId = candidates.map((f) => Number(f.id)).find((id) => floorAllowed(scope, id)) ?? null;
    }
    if (!floorId) throw ApiError.badRequest('No floor is available for your account. Ask an administrator to assign a floor.');
    if (!floorAllowed(scope, floorId)) throw ApiError.forbidden('You do not have access to this floor.');
    const floor = await queryOne<{ id: number; name: string; code: string; location_id: number | null }>('SELECT id, name, code, location_id FROM mall_floors WHERE id = ?', [floorId]);
    if (!floor) throw ApiError.notFound('Selected floor not found.');
    if (floor.location_id !== null && !locationAllowed(scope, Number(floor.location_id))) throw ApiError.forbidden('This floor belongs to another store.');
    return { locationId, floor: { id: Number(floor.id), name: String(floor.name), code: String(floor.code) } };
  }

  private static async activeTasks(shift: AuditShift, floorId: number, locationId: number | null) {
    await ensureStoreAuditSchema();
    return query<Record<string, unknown>>(
      `SELECT * FROM sop_tasks
       WHERE is_active = 1 AND (shift = ? OR shift = 'both')
         AND (floor_id IS NULL OR floor_id = ?)
         AND (location_id IS NULL OR location_id = ?)
       ORDER BY sort_order ASC, id ASC`,
      [shift, floorId, locationId],
    );
  }

  private static async findReport(auditDate: string, floorId: number, shift: AuditShift, locationId: number | null) {
    return queryOne<Record<string, unknown>>(
      `SELECT r.*, m.full_name AS manager_name, sb.full_name AS submitted_by_name, vb.full_name AS verified_by_name
       FROM floor_audit_reports r
       LEFT JOIN employees m ON m.id = r.manager_id
       LEFT JOIN employees sb ON sb.id = r.submitted_by
       LEFT JOIN employees vb ON vb.id = r.verified_by
       WHERE r.audit_date = ? AND r.floor_id = ? AND r.shift = ?
         AND ((? IS NULL AND r.location_id IS NULL) OR r.location_id = ?)
       LIMIT 1`,
      [auditDate, floorId, shift, locationId, locationId],
    );
  }

  private static async loadItems(reportId: number) {
    const rows = await query<Record<string, unknown>>(
      `SELECT i.*, resp.full_name AS responsible_name, vb.full_name AS verified_by_name,
              (SELECT COUNT(*) FROM floor_audit_item_evidence ev WHERE ev.item_id = i.id) AS evidence_count
       FROM floor_audit_items i
       LEFT JOIN employees resp ON resp.id = i.responsible_employee_id
       LEFT JOIN employees vb ON vb.id = i.verified_by
       WHERE i.report_id = ?
       ORDER BY i.sort_order_snapshot ASC, i.id ASC`,
      [reportId],
    );
    return rows;
  }

  private static async loadEvidence(itemIds: number[]) {
    const map = new Map<number, { id: number; fileId: number; name: string; mimeType: string; url: string }[]>();
    if (itemIds.length === 0) return map;
    const rows = await query<{ id: number; item_id: number; file_id: number; original_name: string; mime_type: string }>(
      `SELECT ev.id, ev.item_id, ev.file_id, f.original_name, f.mime_type
       FROM floor_audit_item_evidence ev JOIN files f ON f.id = ev.file_id
       WHERE ev.item_id IN (${itemIds.map(() => '?').join(',')})
       ORDER BY ev.id ASC`,
      itemIds,
    );
    for (const r of rows) {
      const list = map.get(Number(r.item_id)) ?? [];
      list.push({ id: Number(r.id), fileId: Number(r.file_id), name: String(r.original_name), mimeType: String(r.mime_type), url: `/api/files/${Number(r.file_id)}` });
      map.set(Number(r.item_id), list);
    }
    return map;
  }

  private static itemView(row: Record<string, unknown>) {
    return {
      itemId: row.id ? Number(row.id) : null,
      status: (row.status ? String(row.status) : 'unanswered') as AuditItemStatus,
      notes: str(row.notes),
      naReason: str(row.na_reason),
      priority: strOrNull(row.issue_priority) as IssuePriority | null,
      assignedDepartment: strOrNull(row.assigned_department),
      correctiveAction: str(row.corrective_action),
      dueDate: dateOnly(row.due_date),
      responsibleEmployeeId: row.responsible_employee_id ? Number(row.responsible_employee_id) : null,
      responsibleName: strOrNull(row.responsible_name),
      actionStatus: (row.action_status ? String(row.action_status) : 'open') as ActionStatus,
      resolutionNotes: str(row.resolution_notes),
      verifiedByName: strOrNull(row.verified_by_name),
      evidenceCount: Number(row.evidence_count ?? 0),
    };
  }

  /** The audit for one store/floor/shift/date: saved answers merged onto the live SOP master (drafts) or the frozen snapshot (submitted). */
  static async getAudit(user: AuthUser, p: { date?: string; floorId?: number; shift?: string; locationId?: number }) {
    const scope = await auditScope(user);
    assertCanView(scope);
    const auditDate = p.date && ISO_DATE.test(p.date) ? p.date : today();
    const shift: AuditShift = p.shift === 'night' ? 'night' : 'morning';
    const { locationId, floor } = await StoreAuditService.resolveContext(user, scope, p);
    const report = await StoreAuditService.findReport(auditDate, floor.id, shift, locationId);
    const status: 'none' | 'draft' | 'submitted' = report ? (String(report.status) as 'draft' | 'submitted') : 'none';
    const savedRows = report ? await StoreAuditService.loadItems(Number(report.id)) : [];

    let tasks: {
      sl: number; sopTaskId: number | null; department: string; tag: string | null; title: string; description: string;
    }[];
    let itemRows: (Record<string, unknown> | undefined)[];

    if (status === 'submitted') {
      tasks = savedRows.map((r, idx) => ({
        sl: idx + 1,
        sopTaskId: r.sop_task_id ? Number(r.sop_task_id) : null,
        department: String(r.department_snapshot),
        tag: strOrNull(r.tag_snapshot),
        title: String(r.task_title_snapshot),
        description: str(r.task_description_snapshot),
      }));
      itemRows = savedRows;
    } else {
      const active = await StoreAuditService.activeTasks(shift, floor.id, locationId);
      const savedMap = new Map(savedRows.filter((r) => r.sop_task_id).map((r) => [Number(r.sop_task_id), r]));
      tasks = active.map((t, idx) => ({
        sl: idx + 1,
        sopTaskId: Number(t.id),
        department: String(t.department),
        tag: strOrNull(t.tag),
        title: String(t.title),
        description: str(t.description),
      }));
      itemRows = active.map((t) => savedMap.get(Number(t.id)));
    }

    const ids = itemRows.filter(Boolean).map((r) => Number(r!.id));
    const evidence = await StoreAuditService.loadEvidence(ids);
    const fullTasks = tasks.map((t, i) => {
      const view = StoreAuditService.itemView(itemRows[i] ?? {});
      return { ...t, ...view, evidence: view.itemId ? (evidence.get(view.itemId) ?? []) : [] };
    });
    const summary = computeAuditSummary(fullTasks.map((t) => ({ department: t.department, status: t.status })));
    const location = locationId ? await queryOne<{ name: string }>('SELECT name FROM locations WHERE id = ?', [locationId]) : null;

    return {
      auditDate,
      auditDateFormatted: formatAuditDate(auditDate),
      shift,
      shiftLabel: shiftLabel(shift),
      locationId,
      locationName: location?.name ?? 'Unassigned store',
      floor,
      reportId: report ? Number(report.id) : null,
      status,
      managerId: report?.manager_id ? Number(report.manager_id) : null,
      managerName: strOrNull(report?.manager_name),
      conductedByName: strOrNull(report?.submitted_by_name) ?? user.fullName,
      submittedAt: status === 'submitted' ? toIso(report?.submitted_at as string | null) : null,
      lastSavedAt: toIso(report?.updated_at as string | null),
      verifiedByName: strOrNull(report?.verified_by_name),
      verifiedAt: toIso(report?.verified_at as string | null),
      canEdit: status !== 'submitted' && scope.canConduct,
      canVerify: status === 'submitted' && scope.canVerify && !report?.verified_at && Number(report?.submitted_by) !== user.id,
      canReopen: status === 'submitted' && scope.canVerify,
      submittedByMe: status === 'submitted' && Number(report?.submitted_by) === user.id,
      summary,
      tasks: fullTasks,
    };
  }

  private static validateItemShapes(items: AuditItemInput[]) {
    const seen = new Set<number>();
    for (const it of items) {
      if (seen.has(it.sopTaskId)) throw ApiError.badRequest(`Task ${it.sopTaskId} appears twice in the request.`);
      seen.add(it.sopTaskId);
      if (it.dueDate && !ISO_DATE.test(it.dueDate)) throw ApiError.badRequest('Due date must be YYYY-MM-DD.');
    }
  }

  /** Strict rules for submission: every task answered, Need Action fully described, N/A explained. */
  private static validateForSubmit(items: AuditItemInput[], auditDate: string, taskTitles: Map<number, string>) {
    const problems: string[] = [];
    for (const it of items) {
      const name = taskTitles.get(it.sopTaskId) ?? `Task ${it.sopTaskId}`;
      if (it.status === 'unanswered') problems.push(`${name}: not answered`);
      if (it.status === 'need_action') {
        if (!it.notes?.trim()) problems.push(`${name}: issue description is required`);
        if (!it.priority) problems.push(`${name}: priority is required`);
        if (!it.correctiveAction?.trim()) problems.push(`${name}: corrective action is required`);
        if (!it.dueDate) problems.push(`${name}: due date is required`);
        else if (it.dueDate < auditDate) problems.push(`${name}: due date cannot be before the audit date`);
        if (!it.responsibleEmployeeId && !it.assignedDepartment?.trim()) problems.push(`${name}: assign a responsible employee or team`);
      }
      if (it.status === 'na' && !it.naReason?.trim()) problems.push(`${name}: reason for N/A is required`);
    }
    if (problems.length) {
      throw new ApiError(422, `Audit cannot be submitted yet (${problems.length} problem${problems.length > 1 ? 's' : ''}): ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? '; …' : ''}`, 'validation_failed', { problems });
    }
  }

  /** Saves answers (draft or final) inside one transaction. Returns the report id and the changed item ids. */
  private static async persist(user: AuthUser, scope: AuditScope, input: AuditContextInput, mode: 'draft' | 'submit') {
    const auditDate = input.auditDate;
    if (!ISO_DATE.test(auditDate)) throw ApiError.badRequest('Audit date must be YYYY-MM-DD.');
    if (auditDate > addDays(today(), 1)) throw ApiError.badRequest('Audits cannot be recorded for future dates.');
    const { locationId, floor } = await StoreAuditService.resolveContext(user, scope, { locationId: input.locationId, floorId: input.floorId });
    StoreAuditService.validateItemShapes(input.items);

    const active = await StoreAuditService.activeTasks(input.shift, floor.id, locationId);
    const taskMap = new Map(active.map((t) => [Number(t.id), t]));
    for (const it of input.items) {
      if (!taskMap.has(it.sopTaskId)) throw ApiError.badRequest(`Task ${it.sopTaskId} is not part of this checklist (inactive, other floor/store or other shift).`);
    }

    let items = input.items;
    if (mode === 'submit') {
      const provided = new Map(input.items.map((i) => [i.sopTaskId, i]));
      items = active.map((t) => provided.get(Number(t.id)) ?? { sopTaskId: Number(t.id), status: 'unanswered' as const });
      StoreAuditService.validateForSubmit(items, auditDate, new Map(active.map((t) => [Number(t.id), String(t.title)])));
    }

    if (input.managerId) {
      const m = await queryOne<{ id: number }>("SELECT id FROM employees WHERE id = ? AND status = 'active'", [input.managerId]);
      if (!m) throw ApiError.badRequest('Selected floor in-charge was not found.');
    }
    const respIds = [...new Set(items.map((i) => i.responsibleEmployeeId).filter((v): v is number => Boolean(v)))];
    if (respIds.length) {
      const found = await query<{ id: number }>(`SELECT id FROM employees WHERE status = 'active' AND id IN (${respIds.map(() => '?').join(',')})`, respIds);
      if (found.length !== respIds.length) throw ApiError.badRequest('One or more responsible employees were not found.');
    }

    return transaction(async (conn) => {
      const [existingRows] = await conn.query<any[]>(
        `SELECT id, status, declared_at FROM floor_audit_reports
         WHERE audit_date = ? AND floor_id = ? AND shift = ?
           AND ((? IS NULL AND location_id IS NULL) OR location_id = ?)
         LIMIT 1 FOR UPDATE`,
        [auditDate, floor.id, input.shift, locationId, locationId],
      );
      let reportId: number;
      const everSubmitted = existingRows.length > 0 && existingRows[0].declared_at !== null;
      if (existingRows.length > 0) {
        reportId = Number(existingRows[0].id);
        if (String(existingRows[0].status) === 'submitted') {
          throw ApiError.conflict('This audit has already been submitted. An administrator must reopen it before it can be changed.');
        }
        await conn.query('UPDATE floor_audit_reports SET submitted_by = ?, manager_id = COALESCE(?, manager_id) WHERE id = ?', [user.id, input.managerId ?? null, reportId]);
      } else {
        const [ins] = await conn.query<any>(
          `INSERT INTO floor_audit_reports (audit_date, location_id, floor_id, shift, status, manager_id, submitted_by)
           VALUES (?, ?, ?, ?, 'draft', ?, ?)`,
          [auditDate, locationId, floor.id, input.shift, input.managerId ?? null, user.id],
        );
        reportId = Number(ins.insertId);
      }

      const [prevRows] = await conn.query<any[]>('SELECT id, sop_task_id, status FROM floor_audit_items WHERE report_id = ?', [reportId]);
      const prevStatus = new Map<number, string>(prevRows.filter((r: any) => r.sop_task_id).map((r: any) => [Number(r.sop_task_id), String(r.status)]));

      for (const it of items) {
        const sop = taskMap.get(it.sopTaskId)!;
        const isIssue = it.status === 'need_action';
        await conn.query(
          `INSERT INTO floor_audit_items
             (report_id, sop_task_id, task_title_snapshot, tag_snapshot, task_description_snapshot, department_snapshot,
              sort_order_snapshot, sop_version_snapshot, status, notes, na_reason, issue_priority, assigned_department,
              corrective_action, due_date, responsible_employee_id, action_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')
           ON DUPLICATE KEY UPDATE
             task_title_snapshot = VALUES(task_title_snapshot), tag_snapshot = VALUES(tag_snapshot),
             task_description_snapshot = VALUES(task_description_snapshot), department_snapshot = VALUES(department_snapshot),
             sort_order_snapshot = VALUES(sort_order_snapshot), sop_version_snapshot = VALUES(sop_version_snapshot),
             status = VALUES(status), notes = VALUES(notes), na_reason = VALUES(na_reason),
             issue_priority = VALUES(issue_priority), assigned_department = VALUES(assigned_department),
             corrective_action = VALUES(corrective_action), due_date = VALUES(due_date),
             responsible_employee_id = VALUES(responsible_employee_id)`,
          [
            reportId, it.sopTaskId, String(sop.title), strOrNull(sop.tag), strOrNull(sop.description), String(sop.department),
            Number(sop.sort_order ?? 1), Number(sop.version ?? 1), it.status,
            it.notes?.trim() || null,
            it.status === 'na' ? (it.naReason?.trim() || null) : null,
            isIssue ? (it.priority ?? null) : null,
            isIssue ? (it.assignedDepartment?.trim() || null) : null,
            isIssue ? (it.correctiveAction?.trim() || null) : null,
            isIssue ? (it.dueDate || null) : null,
            isIssue ? (it.responsibleEmployeeId ?? null) : null,
          ],
        );
      }

      const [afterRows] = await conn.query<any[]>('SELECT id, sop_task_id, status FROM floor_audit_items WHERE report_id = ?', [reportId]);
      const itemIdByTask = new Map<number, number>(afterRows.filter((r: any) => r.sop_task_id).map((r: any) => [Number(r.sop_task_id), Number(r.id)]));
      for (const it of items) {
        const before = prevStatus.get(it.sopTaskId);
        if (before !== it.status && !(before === undefined && it.status === 'unanswered')) {
          await conn.query(
            'INSERT INTO floor_audit_item_history (item_id, actor_id, action, from_status, to_status) VALUES (?, ?, ?, ?, ?)',
            [itemIdByTask.get(it.sopTaskId), user.id, 'answer_changed', before ?? null, it.status],
          );
        }
      }

      // Counts are always derived from what is stored, never from client figures.
      const [allRows] = await conn.query<any[]>('SELECT department_snapshot, status FROM floor_audit_items WHERE report_id = ?', [reportId]);
      const summary = computeAuditSummary(allRows.map((r: any) => ({ department: String(r.department_snapshot), status: String(r.status) as AuditItemStatus })));
      await conn.query(
        `UPDATE floor_audit_reports
         SET total_tasks = ?, compliant_count = ?, need_action_count = ?, na_count = ?, compliance_score = ?
         WHERE id = ?`,
        [summary.totalTasks, summary.compliant, summary.needAction, summary.na, summary.score ?? 0, reportId],
      );

      let issueItemIds: number[] = [];
      if (mode === 'submit') {
        // Draft rows for tasks removed from the checklist since they were saved would distort the
        // frozen report. Rows of an audit that was submitted before (and reopened) are kept as history.
        const keep = items.map((i) => i.sopTaskId);
        if (!everSubmitted) await conn.query(
          `DELETE FROM floor_audit_items WHERE report_id = ? AND (sop_task_id IS NULL OR sop_task_id NOT IN (${keep.map(() => '?').join(',')}))`,
          [reportId, ...keep],
        );
        const [finalRows] = await conn.query<any[]>('SELECT department_snapshot, status FROM floor_audit_items WHERE report_id = ?', [reportId]);
        const finalSummary = computeAuditSummary(finalRows.map((r: any) => ({ department: String(r.department_snapshot), status: String(r.status) as AuditItemStatus })));
        await conn.query(
          `UPDATE floor_audit_reports
           SET status = 'submitted', submitted_by = ?, submitted_at = NOW(3), declared_at = NOW(3),
               total_tasks = ?, compliant_count = ?, need_action_count = ?, na_count = ?, compliance_score = ?
           WHERE id = ?`,
          [user.id, finalSummary.totalTasks, finalSummary.compliant, finalSummary.needAction, finalSummary.na, finalSummary.score ?? 0, reportId],
        );
        issueItemIds = items.filter((i) => i.status === 'need_action').map((i) => itemIdByTask.get(i.sopTaskId)!).filter(Boolean);
        for (const id of issueItemIds) {
          await conn.query("UPDATE floor_audit_items SET action_status = 'open' WHERE id = ?", [id]);
          await conn.query(
            "INSERT INTO floor_audit_item_history (item_id, actor_id, action, to_status) VALUES (?, ?, 'issue_created', 'open')",
            [id, user.id],
          );
        }
      }
      return { reportId, issueItemIds, locationId, floor };
    });
  }

  static async saveDraft(user: AuthUser, input: AuditContextInput, ip?: string) {
    const scope = await auditScope(user);
    assertCanConduct(scope);
    const res = await StoreAuditService.persist(user, scope, input, 'draft');
    broadcastEvent('mall:updated', { module: 'checklist', auditDate: input.auditDate });
    void ip;
    return StoreAuditService.getAudit(user, { date: input.auditDate, floorId: res.floor.id, shift: input.shift, locationId: res.locationId ?? undefined });
  }

  static async submit(user: AuthUser, input: AuditContextInput & { declaration: boolean }, ip?: string) {
    if (input.declaration !== true) throw ApiError.badRequest('Please confirm the audit declaration before submitting.');
    const scope = await auditScope(user);
    assertCanConduct(scope);
    const res = await StoreAuditService.persist(user, scope, input, 'submit');
    await recordAudit({
      actorId: user.id,
      action: 'mall.checklist.submit',
      entityType: 'floor_audit_report',
      entityId: res.reportId,
      after: { auditDate: input.auditDate, floorId: res.floor.id, shift: input.shift, issues: res.issueItemIds.length },
      ip,
    });
    await StoreAuditService.notifyIssues(user, res.issueItemIds, 'created');
    const report = await queryOne<{ manager_id: number | null }>('SELECT manager_id FROM floor_audit_reports WHERE id = ?', [res.reportId]);
    if (report?.manager_id && Number(report.manager_id) !== user.id) {
      await StoreAuditService.safeNotify({
        employeeIds: [Number(report.manager_id)],
        type: 'store_audit.completed',
        title: `${shiftLabel(input.shift).title} submitted for ${res.floor.name}`,
        body: `${user.fullName} submitted the ${formatAuditDate(input.auditDate)} audit.`,
        link: (await StoreAuditService.mayOpenAudits(Number(report.manager_id))) ? '/mall/checklist?tab=history' : undefined,
        actorId: user.id,
        dedupeKey: `store-audit-submitted-${res.reportId}`,
      });
    }
    broadcastEvent('mall:updated', { module: 'checklist', auditDate: input.auditDate });
    return StoreAuditService.getAudit(user, { date: input.auditDate, floorId: res.floor.id, shift: input.shift, locationId: res.locationId ?? undefined });
  }

  private static async mayOpenAudits(employeeId: number): Promise<boolean> {
    const emp = await queryOne<{ role_id: number }>('SELECT role_id FROM employees WHERE id = ?', [employeeId]);
    const perms = emp ? await AuthService.permissionsFor(employeeId, Number(emp.role_id)) : [];
    return ['*', AUDIT_CONDUCT, AUDIT_VERIFY].some((code) => perms.includes(code));
  }

  /** Notification failures are logged and never undo saved audit data. */
  private static async safeNotify(input: Parameters<typeof NotificationService.notify>[0]) {
    try {
      await NotificationService.notify(input);
    } catch (error) {
      console.error('[store-audit] notification failed', input.type, error);
    }
  }

  private static async notifyIssues(actor: AuthUser, itemIds: number[], event: 'created' | 'assigned') {
    if (itemIds.length === 0) return;
    const rows = await query<{ id: number; responsible_employee_id: number | null; task_title_snapshot: string; floor_name: string; issue_priority: string | null }>(
      `SELECT i.id, i.responsible_employee_id, i.task_title_snapshot, f.name AS floor_name, i.issue_priority
       FROM floor_audit_items i JOIN floor_audit_reports r ON r.id = i.report_id JOIN mall_floors f ON f.id = r.floor_id
       WHERE i.id IN (${itemIds.map(() => '?').join(',')})`,
      itemIds,
    );
    for (const r of rows) {
      if (!r.responsible_employee_id || Number(r.responsible_employee_id) === actor.id) continue;
      await StoreAuditService.safeNotify({
        employeeIds: [Number(r.responsible_employee_id)],
        type: event === 'created' ? 'store_audit.issue_created' : 'store_audit.issue_assigned',
        title: `Audit issue assigned: ${String(r.task_title_snapshot).slice(0, 120)}`,
        body: `${r.floor_name} • priority ${String(r.issue_priority ?? 'medium').toUpperCase()}`,
        link: `/mall/audit-issues?item=${r.id}`,
        priority: r.issue_priority === 'critical' || r.issue_priority === 'high' ? 'high' : 'normal',
        actorId: actor.id,
        dedupeKey: `store-audit-issue-${event}-${r.id}-${r.responsible_employee_id}`,
      });
    }
  }

  // ------------------------------------------------------- Report access

  private static async loadReportForUser(user: AuthUser, reportId: number) {
    const scope = await auditScope(user);
    assertCanView(scope);
    const report = await queryOne<Record<string, unknown>>(
      `SELECT r.*, f.name AS floor_name, l.name AS location_name, m.full_name AS manager_name,
              sb.full_name AS submitted_by_name, vb.full_name AS verified_by_name
       FROM floor_audit_reports r
       JOIN mall_floors f ON f.id = r.floor_id
       LEFT JOIN locations l ON l.id = r.location_id
       LEFT JOIN employees m ON m.id = r.manager_id
       LEFT JOIN employees sb ON sb.id = r.submitted_by
       LEFT JOIN employees vb ON vb.id = r.verified_by
       WHERE r.id = ?`,
      [reportId],
    );
    if (!report) throw ApiError.notFound('Audit report not found.');
    const locId = report.location_id ? Number(report.location_id) : null;
    if (!locationAllowed(scope, locId) || !floorAllowed(scope, Number(report.floor_id))) {
      throw ApiError.forbidden('You do not have access to this audit report.');
    }
    return { report, scope };
  }

  static async reportData(user: AuthUser, reportId: number): Promise<AuditReportData> {
    const { report } = await StoreAuditService.loadReportForUser(user, reportId);
    const rows = await StoreAuditService.loadItems(reportId);
    const items = rows.map((r, idx) => ({
      sl: idx + 1,
      department: String(r.department_snapshot),
      tag: strOrNull(r.tag_snapshot),
      title: String(r.task_title_snapshot),
      description: str(r.task_description_snapshot),
      ...StoreAuditService.itemView(r),
    }));
    return {
      id: reportId,
      status: String(report.status) as 'draft' | 'submitted',
      auditDate: dateOnly(report.audit_date)!,
      shift: String(report.shift) as AuditShift,
      locationName: report.location_name ? String(report.location_name) : 'Unassigned store',
      floorName: String(report.floor_name),
      conductedByName: report.submitted_by_name ? String(report.submitted_by_name) : '—',
      inChargeName: strOrNull(report.manager_name),
      submittedAt: String(report.status) === 'submitted' ? toIso(report.submitted_at as string) : null,
      declaredAt: toIso(report.declared_at as string | null),
      verifiedByName: strOrNull(report.verified_by_name),
      verifiedAt: toIso(report.verified_at as string | null),
      items,
      summary: computeAuditSummary(items.map((i) => ({ department: i.department, status: i.status }))),
    };
  }

  static async exportReport(user: AuthUser, reportId: number, format: 'pdf' | 'excel' | 'csv') {
    const data = await StoreAuditService.reportData(user, reportId);
    const base = reportFileBase(data);
    if (format === 'excel') {
      return { buffer: await renderAuditExcel(data), mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${base}.xlsx` };
    }
    if (format === 'csv') return { buffer: renderAuditCsv(data), mime: 'text/csv; charset=utf-8', filename: `${base}.csv` };
    return { buffer: await renderAuditPdf(data), mime: 'application/pdf', filename: `${base}.pdf` };
  }

  static async reportDetail(user: AuthUser, reportId: number) {
    const data = await StoreAuditService.reportData(user, reportId);
    const rows = await StoreAuditService.loadItems(reportId);
    const ids = rows.map((r) => Number(r.id));
    const evidence = await StoreAuditService.loadEvidence(ids);
    const history = ids.length
      ? await query<Record<string, unknown>>(
        `SELECT h.item_id, h.action, h.from_status, h.to_status, h.notes, h.created_at, e.full_name AS actor_name
         FROM floor_audit_item_history h LEFT JOIN employees e ON e.id = h.actor_id
         WHERE h.item_id IN (${ids.map(() => '?').join(',')}) ORDER BY h.created_at ASC, h.id ASC`,
        ids,
      )
      : [];
    return {
      ...data,
      auditDateFormatted: formatAuditDate(data.auditDate),
      items: data.items.map((it, idx) => ({
        ...it,
        evidence: evidence.get(Number(rows[idx].id)) ?? [],
        history: history.filter((h) => Number(h.item_id) === Number(rows[idx].id)).map((h) => ({
          action: String(h.action), fromStatus: strOrNull(h.from_status), toStatus: strOrNull(h.to_status),
          notes: strOrNull(h.notes), at: toIso(h.created_at as string), actorName: strOrNull(h.actor_name),
        })),
      })),
    };
  }

  static async verifyAudit(user: AuthUser, reportId: number, ip?: string) {
    const { report, scope } = await StoreAuditService.loadReportForUser(user, reportId);
    if (!scope.canVerify) throw ApiError.forbidden('Only a Store Manager, Location Manager, General Manager or Super Admin can verify audits.');
    if (String(report.status) !== 'submitted') throw ApiError.conflict('Only submitted audits can be verified.');
    if (report.verified_at) throw ApiError.conflict('This audit has already been verified.');
    if (Number(report.submitted_by) === user.id) throw ApiError.forbidden('You submitted this audit, so another manager must verify it.');
    const res = await execute(
      "UPDATE floor_audit_reports SET verified_by = ?, verified_at = NOW(3) WHERE id = ? AND verified_at IS NULL AND status = 'submitted' AND submitted_by <> ?",
      [user.id, reportId, user.id],
    );
    if (res.affectedRows === 0) throw ApiError.conflict('This audit was changed by someone else. Refresh and try again.');
    await recordAudit({ actorId: user.id, action: 'mall.checklist.verify', entityType: 'floor_audit_report', entityId: reportId, ip });
    return { ok: true };
  }

  static async reopenAudit(user: AuthUser, reportId: number, reason: string, ip?: string) {
    const { report, scope } = await StoreAuditService.loadReportForUser(user, reportId);
    if (!scope.canVerify) throw ApiError.forbidden('Only a Store Manager, Location Manager, General Manager or Super Admin can reopen audits.');
    if (String(report.status) !== 'submitted') throw ApiError.conflict('This audit is not submitted.');
    await execute("UPDATE floor_audit_reports SET status = 'draft', verified_by = NULL, verified_at = NULL WHERE id = ?", [reportId]);
    await recordAudit({ actorId: user.id, action: 'mall.checklist.reopen', entityType: 'floor_audit_report', entityId: reportId, before: { status: 'submitted' }, after: { status: 'draft', reason }, ip });
    return { ok: true };
  }

  // -------------------------------------------------------------- History

  static async listAudits(
    user: AuthUser,
    f: { fromDate?: string; toDate?: string; locationId?: number; floorId?: number; shift?: string; status?: string },
  ) {
    await ensureStoreAuditSchema();
    const scope = await auditScope(user);
    assertCanView(scope);
    const sc = scopeSql(scope);
    const clauses = [sc.clause];
    const params: unknown[] = [...sc.params];
    if (f.fromDate && ISO_DATE.test(f.fromDate)) { clauses.push('r.audit_date >= ?'); params.push(f.fromDate); }
    if (f.toDate && ISO_DATE.test(f.toDate)) { clauses.push('r.audit_date <= ?'); params.push(f.toDate); }
    if (f.locationId) { clauses.push('r.location_id = ?'); params.push(f.locationId); }
    if (f.floorId) { clauses.push('r.floor_id = ?'); params.push(f.floorId); }
    if (f.shift === 'morning' || f.shift === 'night') { clauses.push('r.shift = ?'); params.push(f.shift); }
    if (f.status === 'draft' || f.status === 'submitted') { clauses.push('r.status = ?'); params.push(f.status); }
    const rows = await query<Record<string, unknown>>(
      `SELECT r.id, r.audit_date, r.shift, r.status, r.total_tasks, r.compliant_count, r.need_action_count, r.na_count,
              r.submitted_at, r.verified_at, f.name AS floor_name, l.name AS location_name,
              m.full_name AS manager_name, sb.full_name AS submitted_by_name,
              (SELECT COUNT(*) FROM floor_audit_items i WHERE i.report_id = r.id AND i.status = 'need_action' AND i.action_status <> 'resolved') AS open_issues
       FROM floor_audit_reports r
       JOIN mall_floors f ON f.id = r.floor_id
       LEFT JOIN locations l ON l.id = r.location_id
       LEFT JOIN employees m ON m.id = r.manager_id
       LEFT JOIN employees sb ON sb.id = r.submitted_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY r.audit_date DESC, f.sort_order ASC, r.shift ASC
       LIMIT 500`,
      params,
    );
    return rows.map((r) => {
      const total = Number(r.total_tasks);
      const na = Number(r.na_count);
      const compliant = Number(r.compliant_count);
      const score = total - na > 0 ? Math.round((compliant / (total - na)) * 10000) / 100 : null;
      return {
        id: Number(r.id),
        auditDate: dateOnly(r.audit_date),
        auditDateFormatted: formatDateDDMMYYYY(dateOnly(r.audit_date)),
        shift: String(r.shift),
        status: String(r.status),
        floorName: String(r.floor_name),
        locationName: r.location_name ? String(r.location_name) : 'Unassigned store',
        managerName: strOrNull(r.manager_name),
        conductedByName: strOrNull(r.submitted_by_name),
        totalTasks: total,
        compliantCount: compliant,
        needActionCount: Number(r.need_action_count),
        naCount: na,
        score,
        scoreLabel: score === null ? 'Not Scored' : `${Number(score.toFixed(1))}%`,
        openIssues: Number(r.open_issues),
        submittedAt: r.status === 'submitted' ? toIso(r.submitted_at as string) : null,
        verifiedAt: toIso(r.verified_at as string | null),
      };
    });
  }

  /** Today's audit coverage per floor and shift plus issue counts. */
  static async dashboard(user: AuthUser, p: { date?: string; locationId?: number }) {
    const scope = await auditScope(user);
    assertCanView(scope);
    const date = p.date && ISO_DATE.test(p.date) ? p.date : today();
    const setup = await StoreAuditService.getSetup(user);
    const locationId = p.locationId ?? setup.defaultLocationId;
    if (locationId && !locationAllowed(scope, locationId)) throw ApiError.forbidden('You do not have access to this store.');
    const audits = await StoreAuditService.listAudits(user, { fromDate: date, toDate: date, locationId: locationId ?? undefined });
    const coverage = setup.floors
      .filter((fl) => fl.locationId === null || fl.locationId === locationId)
      .map((fl) => ({
        floorId: fl.id,
        floorName: fl.name,
        morning: audits.find((a) => a.floorName === fl.name && a.shift === 'morning') ?? null,
        night: audits.find((a) => a.floorName === fl.name && a.shift === 'night') ?? null,
      }));
    const issues = await StoreAuditService.listIssues(user, { locationId: locationId ?? undefined });
    const open = issues.filter((i) => i.actionStatus !== 'resolved');
    const submitted = audits.filter((a) => a.status === 'submitted');
    const scored = submitted.filter((a) => a.score !== null);
    return {
      date,
      locationId,
      coverage,
      audits: { submitted: submitted.length, drafts: audits.length - submitted.length, expected: coverage.length * 2 },
      averageScore: scored.length ? Math.round((scored.reduce((s, a) => s + (a.score ?? 0), 0) / scored.length) * 100) / 100 : null,
      issues: {
        open: open.length,
        overdue: open.filter((i) => i.isOverdue).length,
        pendingVerification: open.filter((i) => i.actionStatus === 'pending_verification').length,
        critical: open.filter((i) => i.priority === 'critical' || i.priority === 'high').length,
        // Times are stored in UTC, so the India date decides the day: 01:00 in the store is still yesterday in UTC.
        resolvedToday: issues.filter((i) => i.actionStatus === 'resolved' && i.verifiedAt && localDate(parseUtc(i.verifiedAt)!) === date).length,
      },
    };
  }

  // ---------------------------------------------------------------- Issues

  static async listIssues(
    user: AuthUser,
    f: { fromDate?: string; toDate?: string; locationId?: number; floorId?: number; department?: string; assigneeId?: number; priority?: string; status?: string; itemId?: number },
  ) {
    await ensureStoreAuditSchema();
    const scope = await auditScope(user);
    const sc = scopeSql(scope);
    const clauses = ["i.status = 'need_action'", "r.status = 'submitted'"];
    const params: unknown[] = [];
    if (!canView(scope)) {
      // Anyone may work on issues assigned to them, even without audit permissions.
      clauses.push('i.responsible_employee_id = ?');
      params.push(user.id);
    } else {
      clauses.push(`((${sc.clause}) OR i.responsible_employee_id = ?)`);
      params.push(...sc.params, user.id);
    }
    if (f.itemId) { clauses.push('i.id = ?'); params.push(f.itemId); }
    if (f.fromDate && ISO_DATE.test(f.fromDate)) { clauses.push('r.audit_date >= ?'); params.push(f.fromDate); }
    if (f.toDate && ISO_DATE.test(f.toDate)) { clauses.push('r.audit_date <= ?'); params.push(f.toDate); }
    if (f.locationId) { clauses.push('r.location_id = ?'); params.push(f.locationId); }
    if (f.floorId) { clauses.push('r.floor_id = ?'); params.push(f.floorId); }
    if (f.department) { clauses.push('i.department_snapshot = ?'); params.push(f.department); }
    if (f.assigneeId) { clauses.push('i.responsible_employee_id = ?'); params.push(f.assigneeId); }
    if (f.priority && ['low', 'medium', 'high', 'critical'].includes(f.priority)) { clauses.push('i.issue_priority = ?'); params.push(f.priority); }
    if (f.status === 'overdue') { clauses.push("i.action_status <> 'resolved' AND i.due_date < ?"); params.push(today()); }
    else if (f.status === 'unresolved') clauses.push("i.action_status <> 'resolved'");
    else if (f.status && ['open', 'in_progress', 'pending_verification', 'resolved', 'reopened'].includes(f.status)) { clauses.push('i.action_status = ?'); params.push(f.status); }

    const rows = await query<Record<string, unknown>>(
      `SELECT i.*, r.audit_date, r.shift, r.location_id, r.floor_id, f.name AS floor_name, l.name AS location_name,
              resp.full_name AS responsible_name, vb.full_name AS verified_by_name, sb.full_name AS reported_by_name,
              (SELECT COUNT(*) FROM floor_audit_item_evidence ev WHERE ev.item_id = i.id) AS evidence_count
       FROM floor_audit_items i
       JOIN floor_audit_reports r ON r.id = i.report_id
       JOIN mall_floors f ON f.id = r.floor_id
       LEFT JOIN locations l ON l.id = r.location_id
       LEFT JOIN employees resp ON resp.id = i.responsible_employee_id
       LEFT JOIN employees vb ON vb.id = i.verified_by
       LEFT JOIN employees sb ON sb.id = r.submitted_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY FIELD(i.action_status, 'reopened', 'open', 'in_progress', 'pending_verification', 'resolved'),
                FIELD(i.issue_priority, 'critical', 'high', 'medium', 'low'), i.due_date ASC, i.id DESC
       LIMIT 1000`,
      params,
    );
    const todayStr = today();
    return rows.map((r) => {
      const due = dateOnly(r.due_date);
      const actionStatus = String(r.action_status) as ActionStatus;
      return {
        id: Number(r.id),
        reportId: Number(r.report_id),
        auditDate: dateOnly(r.audit_date),
        auditDateFormatted: formatDateDDMMYYYY(dateOnly(r.audit_date)),
        shift: String(r.shift),
        locationName: r.location_name ? String(r.location_name) : 'Unassigned store',
        floorName: String(r.floor_name),
        department: String(r.department_snapshot),
        tag: strOrNull(r.tag_snapshot),
        title: String(r.task_title_snapshot),
        issue: str(r.notes),
        priority: strOrNull(r.issue_priority),
        responsibleEmployeeId: r.responsible_employee_id ? Number(r.responsible_employee_id) : null,
        responsibleName: strOrNull(r.responsible_name),
        assignedDepartment: strOrNull(r.assigned_department),
        correctiveAction: str(r.corrective_action),
        dueDate: due,
        actionStatus,
        resolutionNotes: str(r.resolution_notes),
        resolvedAt: toIso(r.resolved_at as string | null),
        verifiedByName: strOrNull(r.verified_by_name),
        verifiedAt: toIso(r.verified_at as string | null),
        reportedByName: strOrNull(r.reported_by_name),
        evidenceCount: Number(r.evidence_count ?? 0),
        isOverdue: actionStatus !== 'resolved' && Boolean(due && due < todayStr),
      };
    });
  }

  static async issueHistory(user: AuthUser, itemId: number) {
    const [issue] = await StoreAuditService.listIssues(user, { itemId });
    if (!issue) throw ApiError.notFound('Issue not found or outside your access.');
    const history = await query<Record<string, unknown>>(
      `SELECT h.action, h.from_status, h.to_status, h.notes, h.created_at, e.full_name AS actor_name
       FROM floor_audit_item_history h LEFT JOIN employees e ON e.id = h.actor_id
       WHERE h.item_id = ? ORDER BY h.created_at ASC, h.id ASC`,
      [itemId],
    );
    const evidence = (await StoreAuditService.loadEvidence([itemId])).get(itemId) ?? [];
    return {
      issue,
      evidence,
      history: history.map((h) => ({
        action: String(h.action), fromStatus: strOrNull(h.from_status), toStatus: strOrNull(h.to_status),
        notes: strOrNull(h.notes), at: toIso(h.created_at as string), actorName: strOrNull(h.actor_name),
      })),
    };
  }

  static async updateIssue(
    user: AuthUser,
    itemId: number,
    input: {
      action: 'start' | 'submit_for_verification' | 'verify' | 'reject' | 'update';
      notes?: string;
      resolutionNotes?: string;
      priority?: IssuePriority;
      dueDate?: string;
      responsibleEmployeeId?: number | null;
      assignedDepartment?: string | null;
      correctiveAction?: string;
    },
    ip?: string,
  ) {
    const scope = await auditScope(user);
    const [issue] = await StoreAuditService.listIssues(user, { itemId });
    if (!issue) throw ApiError.notFound('Issue not found or outside your access.');
    const isManager = scope.canVerify;
    const isAssignee = issue.responsibleEmployeeId === user.id;
    const from = issue.actionStatus;
    let to: ActionStatus = from;
    const sets: string[] = [];
    const params: unknown[] = [];
    const notify: { ids: number[]; title: string }[] = [];
    const report = await queryOne<{ manager_id: number | null; submitted_by: number }>('SELECT manager_id, submitted_by FROM floor_audit_reports WHERE id = ?', [issue.reportId]);
    const supervisors = [report?.manager_id, report?.submitted_by].filter((v): v is number => Boolean(v)).map(Number).filter((id) => id !== user.id);

    switch (input.action) {
      case 'start':
        if (!isAssignee && !isManager) throw ApiError.forbidden('Only the responsible employee or a manager can start this action.');
        if (!['open', 'reopened'].includes(from)) throw ApiError.conflict(`An issue that is ${from.replace('_', ' ')} cannot be started.`);
        to = 'in_progress';
        break;
      case 'submit_for_verification':
        if (!isAssignee && !isManager) throw ApiError.forbidden('Only the responsible employee or a manager can submit the fix.');
        if (!['open', 'in_progress', 'reopened'].includes(from)) throw ApiError.conflict('This issue is not awaiting a fix.');
        if (!input.resolutionNotes?.trim()) throw ApiError.badRequest('Describe what was done to fix the issue.');
        to = 'pending_verification';
        sets.push('resolution_notes = ?', 'resolved_at = NOW(3)');
        params.push(input.resolutionNotes.trim().slice(0, 1000));
        notify.push({ ids: supervisors, title: `Audit issue ready for verification: ${issue.title.slice(0, 100)}` });
        break;
      case 'verify':
        if (!isManager) throw ApiError.forbidden('Only store operations managers can verify a fix.');
        if (from !== 'pending_verification') throw ApiError.conflict('Only issues pending verification can be verified.');
        to = 'resolved';
        sets.push('verified_by = ?', 'verified_at = NOW(3)', 'reviewed_by = ?', 'reviewed_at = NOW(3)');
        params.push(user.id, user.id);
        if (issue.responsibleEmployeeId) notify.push({ ids: [issue.responsibleEmployeeId], title: `Audit issue verified and closed: ${issue.title.slice(0, 100)}` });
        break;
      case 'reject':
        if (!isManager) throw ApiError.forbidden('Only store operations managers can reject a fix.');
        if (from !== 'pending_verification') throw ApiError.conflict('Only issues pending verification can be rejected.');
        if (!input.notes?.trim()) throw ApiError.badRequest('Give a reason for rejecting the fix.');
        to = 'reopened';
        sets.push('resolved_at = NULL');
        if (issue.responsibleEmployeeId) notify.push({ ids: [issue.responsibleEmployeeId], title: `Audit issue fix rejected: ${issue.title.slice(0, 100)}` });
        break;
      case 'update': {
        if (!isManager) throw ApiError.forbidden('Only store operations managers can reassign or edit an issue.');
        if (from === 'resolved') throw ApiError.conflict('Resolved issues cannot be edited.');
        if (input.priority) { sets.push('issue_priority = ?'); params.push(input.priority); }
        if (input.dueDate) {
          if (!ISO_DATE.test(input.dueDate)) throw ApiError.badRequest('Due date must be YYYY-MM-DD.');
          sets.push('due_date = ?'); params.push(input.dueDate);
        }
        if (input.correctiveAction !== undefined) {
          if (!input.correctiveAction.trim()) throw ApiError.badRequest('Corrective action cannot be empty.');
          sets.push('corrective_action = ?'); params.push(input.correctiveAction.trim().slice(0, 1000));
        }
        if (input.assignedDepartment !== undefined) { sets.push('assigned_department = ?'); params.push(input.assignedDepartment?.trim() || null); }
        if (input.responsibleEmployeeId !== undefined) {
          if (input.responsibleEmployeeId) {
            const emp = await queryOne<{ id: number }>("SELECT id FROM employees WHERE id = ? AND status = 'active'", [input.responsibleEmployeeId]);
            if (!emp) throw ApiError.badRequest('Responsible employee not found.');
          }
          sets.push('responsible_employee_id = ?'); params.push(input.responsibleEmployeeId ?? null);
        }
        if (sets.length === 0) throw ApiError.badRequest('Nothing to update.');
        break;
      }
      default:
        throw ApiError.badRequest('Unknown action.');
    }

    await transaction(async (conn) => {
      const [locked] = await conn.query<any[]>('SELECT action_status FROM floor_audit_items WHERE id = ? FOR UPDATE', [itemId]);
      if (!locked.length || String(locked[0].action_status) !== from) throw ApiError.conflict('This issue was changed by someone else. Refresh and try again.');
      await conn.query(`UPDATE floor_audit_items SET ${['action_status = ?', ...sets].join(', ')} WHERE id = ?`, [to, ...params, itemId]);
      await conn.query(
        'INSERT INTO floor_audit_item_history (item_id, actor_id, action, from_status, to_status, notes) VALUES (?, ?, ?, ?, ?, ?)',
        [itemId, user.id, input.action, from, to, (input.notes ?? input.resolutionNotes ?? null)?.slice(0, 1000) ?? null],
      );
    });
    await recordAudit({ actorId: user.id, action: `mall.audit_issue.${input.action}`, entityType: 'floor_audit_item', entityId: itemId, before: { actionStatus: from }, after: { actionStatus: to }, ip });
    for (const n of notify) {
      await StoreAuditService.safeNotify({
        employeeIds: n.ids, type: `store_audit.issue_${input.action}`, title: n.title, link: `/mall/audit-issues?item=${itemId}`, actorId: user.id,
        dedupeKey: `store-audit-${input.action}-${itemId}-${Date.now()}`,
      });
    }
    if (input.action === 'update' && input.responsibleEmployeeId && input.responsibleEmployeeId !== issue.responsibleEmployeeId) {
      await StoreAuditService.notifyIssues(user, [itemId], 'assigned');
    }
    broadcastEvent('mall:updated', { module: 'audit_issues' });
    return (await StoreAuditService.listIssues(user, { itemId }))[0];
  }

  // -------------------------------------------------------------- Evidence

  private static async itemForEvidence(user: AuthUser, itemId: number) {
    const row = await queryOne<{ report_id: number; status: string; action_status: string; responsible_employee_id: number | null }>(
      'SELECT report_id, status, action_status, responsible_employee_id FROM floor_audit_items WHERE id = ?',
      [itemId],
    );
    if (!row) throw ApiError.notFound('Checklist item not found.');
    const openIssue = row.status === 'need_action' && row.action_status !== 'resolved';
    // The person fixing an issue adds proof without being able to open the audit itself.
    if (openIssue && Number(row.responsible_employee_id) === user.id) {
      const parent = await queryOne<{ status: string }>('SELECT status FROM floor_audit_reports WHERE id = ?', [row.report_id]);
      if (parent?.status === 'submitted') return row;
    }
    const { report, scope } = await StoreAuditService.loadReportForUser(user, Number(row.report_id));
    const allowed = String(report.status) === 'draft' ? scope.canConduct : openIssue && scope.canVerify;
    if (!allowed) throw ApiError.conflict('Evidence can only be changed while the audit is a draft or the issue is still open.');
    return row;
  }

  static async attachEvidence(user: AuthUser, itemId: number, fileId: number) {
    await StoreAuditService.itemForEvidence(user, itemId);
    const file = await queryOne<{ owner_id: number }>("SELECT owner_id FROM files WHERE id = ? AND scan_status IN ('clean','validated')", [fileId]);
    if (!file) throw ApiError.notFound('Uploaded file not found.');
    if (Number(file.owner_id) !== user.id) throw ApiError.forbidden('You can only attach files you uploaded.');
    const count = await queryOne<{ c: number }>('SELECT COUNT(*) AS c FROM floor_audit_item_evidence WHERE item_id = ?', [itemId]);
    if (Number(count?.c ?? 0) >= 10) throw ApiError.badRequest('A task can have at most 10 evidence files.');
    await execute('INSERT IGNORE INTO floor_audit_item_evidence (item_id, file_id, uploaded_by) VALUES (?, ?, ?)', [itemId, fileId, user.id]);
    await execute("INSERT INTO floor_audit_item_history (item_id, actor_id, action, notes) VALUES (?, ?, 'evidence_added', ?)", [itemId, user.id, `file #${fileId}`]);
    return { evidence: (await StoreAuditService.loadEvidence([itemId])).get(itemId) ?? [] };
  }

  static async removeEvidence(user: AuthUser, itemId: number, evidenceId: number) {
    await StoreAuditService.itemForEvidence(user, itemId);
    const ev = await queryOne<{ uploaded_by: number | null }>('SELECT uploaded_by FROM floor_audit_item_evidence WHERE id = ? AND item_id = ?', [evidenceId, itemId]);
    if (!ev) throw ApiError.notFound('Evidence not found.');
    if (Number(ev.uploaded_by) !== user.id && !(await auditScope(user)).canVerify) throw ApiError.forbidden('Only the uploader or a manager can remove evidence.');
    await execute('DELETE FROM floor_audit_item_evidence WHERE id = ? AND item_id = ?', [evidenceId, itemId]);
    await execute("INSERT INTO floor_audit_item_history (item_id, actor_id, action, notes) VALUES (?, ?, 'evidence_removed', ?)", [itemId, user.id, `evidence #${evidenceId}`]);
    return { evidence: (await StoreAuditService.loadEvidence([itemId])).get(itemId) ?? [] };
  }

  /** Used by FileService: a file attached as audit evidence is readable by anyone who may open that audit, or who has to fix that issue. */
  static async canReadEvidenceFile(user: AuthUser, fileId: number): Promise<boolean> {
    const own = await queryOne<{ id: number }>(
      `SELECT i.id FROM floor_audit_item_evidence ev JOIN floor_audit_items i ON i.id = ev.item_id JOIN floor_audit_reports r ON r.id = i.report_id
       WHERE ev.file_id = ? AND i.responsible_employee_id = ? AND i.status = 'need_action' AND r.status = 'submitted' LIMIT 1`,
      [fileId, user.id],
    );
    if (own) return true;
    const rows = await query<{ report_id: number }>(
      'SELECT DISTINCT i.report_id FROM floor_audit_item_evidence ev JOIN floor_audit_items i ON i.id = ev.item_id WHERE ev.file_id = ?',
      [fileId],
    );
    for (const r of rows) {
      try {
        await StoreAuditService.loadReportForUser(user, Number(r.report_id));
        return true;
      } catch {
        // not visible through this report; try the next one
      }
    }
    return false;
  }
}
