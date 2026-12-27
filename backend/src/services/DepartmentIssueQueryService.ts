import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { localDate, parseUtc, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import {
  allowedLocationIds,
  assertLocationAccess,
  assertReportAccess,
  isStoreWide,
  reportScope,
  storeManagerIds,
} from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import { NotificationService } from './NotificationService.js';
import type { AuthUser } from './AuthService.js';

export type QueryTargetRole =
  | 'section_supervisor'
  | 'department_head'
  | 'floor_operations_manager'
  | 'assistant_store_manager'
  | 'store_manager';

export type DeptIssueStatus = 'open' | 'acknowledged' | 'in_progress' | 'resolved' | 'closed' | 'reopened';

function isManagerScope(user: AuthUser): boolean {
  const perms = user.permissions ?? [];
  return (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('issues.view.all') ||
    perms.includes('issues.view.team') ||
    (user.roleLevel ?? 0) >= 30
  );
}

/** Open pages reload their lists. No content is sent, so nobody receives what they may not see. */
const changed = (locationId: number | null) => broadcastEvent('department-issues:updated', { locationId });

/**
 * The department and section an issue or query belongs to. A head who did not choose one
 * raises it for the unit they head in that store, so it is never left without a department.
 */
async function placeOf(actor: AuthUser, input: { locationId: number; departmentId?: number | null; sectionId?: number | null }) {
  if (input.sectionId && !input.departmentId) {
    const section = await queryOne<{ department_id: number | null }>('SELECT department_id FROM mall_sections WHERE id = ?', [input.sectionId]);
    return { departmentId: section?.department_id ? Number(section.department_id) : null, sectionId: input.sectionId };
  }
  if (input.departmentId || isStoreWide(actor) || (actor.permissions ?? []).includes('locations.view.all')) {
    return { departmentId: input.departmentId ?? null, sectionId: input.sectionId ?? null };
  }
  const unit = await queryOne<{ department_id: number | null; section_id: number | null }>(
    `SELECT COALESCE(sa.department_id, s.department_id) AS department_id, sa.section_id
     FROM supervisor_assignments sa LEFT JOIN mall_sections s ON s.id = sa.section_id
     WHERE sa.employee_id = ? AND sa.location_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department', 'section')
     ORDER BY sa.scope_type = 'department' DESC, sa.id LIMIT 1`,
    [actor.id, input.locationId],
  );
  if (unit) return { departmentId: unit.department_id ? Number(unit.department_id) : null, sectionId: unit.section_id ? Number(unit.section_id) : null };
  const own = await queryOne<{ id: number }>(
    'SELECT d.id FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.id = ? AND (d.location_id = ? OR (d.location_id IS NULL AND e.location_id = ?))',
    [actor.id, input.locationId, input.locationId],
  );
  return { departmentId: own ? Number(own.id) : null, sectionId: null };
}

/** Who answers a query: the person asked for, else the store manager. Never the person asking. */
async function assigneeFor(actor: AuthUser, input: { locationId: number; departmentId?: number | null; sectionId?: number | null; targetRole: QueryTargetRole }): Promise<number | null> {
  const headOf = (column: 'section_id' | 'department_id', id: number) => queryOne<{ id: number }>(
    `SELECT e.id FROM supervisor_assignments sa JOIN employees e ON e.id = sa.employee_id AND e.status = 'active'
     WHERE sa.location_id = ? AND sa.scope_type = ? AND sa.${column} = ? AND sa.is_active = 1 AND e.id <> ? ORDER BY sa.id LIMIT 1`,
    [input.locationId, column === 'section_id' ? 'section' : 'department', id, actor.id],
  );
  let found: { id: number } | null | undefined = null;
  if (input.targetRole === 'section_supervisor' && input.sectionId) found = await headOf('section_id', input.sectionId);
  else if (input.targetRole === 'department_head' && input.departmentId) found = await headOf('department_id', input.departmentId);
  found ??= await queryOne<{ id: number }>(
    `SELECT e.id FROM employees e JOIN roles rl ON rl.id = e.role_id
     WHERE e.location_id = ? AND e.status = 'active' AND rl.slug = ? AND e.id <> ?
       AND (? NOT IN ('section_supervisor', 'department_head') OR e.department_id = ?) ORDER BY e.id LIMIT 1`,
    [input.locationId, input.targetRole, actor.id, input.targetRole, input.departmentId ?? 0],
  );
  return found ? Number(found.id) : (await storeManagerIds(input.locationId)).find((id) => id !== actor.id) ?? null;
}

/** The heads of the department or section an issue is about, besides the person raising it. */
async function headsOf(actor: AuthUser, place: { locationId: number; departmentId?: number | null; sectionId?: number | null }): Promise<number[]> {
  const rows = await query<{ id: number }>(
    `SELECT DISTINCT e.id FROM supervisor_assignments sa JOIN employees e ON e.id = sa.employee_id AND e.status = 'active'
     WHERE sa.location_id = ? AND sa.is_active = 1 AND e.id <> ?
       AND ((sa.scope_type = 'department' AND sa.department_id = ?) OR (sa.scope_type = 'section' AND sa.section_id = ?))`,
    [place.locationId, actor.id, place.departmentId ?? 0, place.sectionId ?? 0]);
  return rows.map((r) => Number(r.id));
}

/** The store's managers besides the person raising it; the super admins when the store has none. */
async function managersToTell(actor: AuthUser, locationId: number): Promise<number[]> {
  const managers = (await storeManagerIds(locationId)).filter((id) => id !== actor.id);
  if (managers.length > 0) return managers;
  const admins = await query<{ id: number }>(
    "SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active' AND e.id <> ?", [actor.id]);
  return admins.map((row) => Number(row.id));
}

/** Heads see what belongs to their own departments and sections, and what they raised or must answer. */
function headClause(scope: Awaited<ReturnType<typeof reportScope>>, alias: 'i' | 'q', raisedBy: string, userId: number): { clause: string; params: unknown[] } | null {
  const { departmentIds, sectionIds } = scope;
  if (!departmentIds && !sectionIds) return null;
  const list = (ids: number[]) => ids.map(() => '?').join(',');
  const any = [`${alias}.${raisedBy} = ?`, `${alias}.assigned_to = ?`];
  const params: unknown[] = [userId, userId];
  if (departmentIds) { any.push(`${alias}.department_id IN (${list(departmentIds)})`); params.push(...departmentIds); }
  if (sectionIds) {
    any.push(`${alias}.section_id IN (${list(sectionIds)})`,
      `(${alias}.section_id IS NULL AND ${alias}.department_id IN (SELECT department_id FROM mall_sections WHERE id IN (${list(sectionIds)})))`);
    params.push(...sectionIds, ...sectionIds);
  }
  return { clause: `(${any.join(' OR ')})`, params };
}

const dayOf = (value: string) => { const at = parseUtc(value); return at ? localDate(at) : ''; };

export class DepartmentIssueQueryService {
  // ------------------------------------------------------------------ Issues (reuses `issues`)
  static async createIssue(
    actor: AuthUser,
    input: {
      title: string;
      description: string;
      category: 'Stock' | 'Employee' | 'Maintenance' | 'Customer' | 'Billing' | 'Infrastructure' | 'Operations' | 'Safety' | 'Other';
      locationId: number;
      departmentId?: number | null;
      sectionId?: number | null;
      priority: 'low' | 'medium' | 'high' | 'critical';
      assignedTo?: number | null;
      expectedResolutionDate?: string | null;
      attachmentUrl?: string | null;
    },
    ip?: string,
  ) {
    await assertReportAccess(actor, input);
    input = { ...input, ...(await placeOf(actor, input)) };

    const issueNo = `ISS-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
    const dueAt = input.expectedResolutionDate ? `${input.expectedResolutionDate} 23:59:59` : null;

    const issueId = await transaction(async (conn) => {
      const [res] = await conn.execute<import('mysql2').ResultSetHeader>(
        `INSERT INTO issues
         (issue_no, title, description, category, priority, status, affected_module,
          reporter_id, location_id, department_id, section_id, routing_mode, assigned_to, due_at, attachment_url)
         VALUES (?, ?, ?, ?, ?, 'open', 'department_operations', ?, ?, ?, ?, 'manual', ?, ?, ?)`,
        [
          issueNo,
          input.title.trim(),
          input.description.trim(),
          input.category,
          input.priority,
          actor.id,
          input.locationId,
          input.departmentId ?? null,
          input.sectionId ?? null,
          input.assignedTo ?? null,
          dueAt,
          input.attachmentUrl ?? null,
        ],
      );
      return Number(res.insertId);
    });

    const recipients = [...new Set([...(input.assignedTo ? [input.assignedTo].filter((id) => id !== actor.id) : await managersToTell(actor, input.locationId)), ...(await headsOf(actor, input))])];
    if (recipients.length > 0) {
      await NotificationService.notify({
        employeeIds: recipients,
        type: 'issue_assigned',
        title: `New ${input.category} Issue: ${input.title.trim()}`,
        body: `Priority: ${input.priority.toUpperCase()}`,
        link: '/department-issues',
        priority: input.priority === 'critical' || input.priority === 'high' ? 'high' : 'normal',
        actorId: actor.id,
      });
    }
    changed(input.locationId);

    await recordAudit({
      actorId: actor.id,
      action: 'department_issue.created',
      entityType: 'issue',
      entityId: issueId,
      after: { ...input, issueNo },
      ip,
    });
    return { id: issueId, issueNo };
  }

  static async listIssues(
    user: AuthUser,
    filters: { locationId?: number; departmentId?: number; status?: string; category?: string } = {},
  ) {
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    if (filters.departmentId) await assertReportAccess(user, { departmentId: filters.departmentId });

    const allowedLocs = await allowedLocationIds(user);
    const struct = await reportScope(user);
    const mgr = isManagerScope(user);

    const clauses: string[] = ['1 = 1'];
    const params: unknown[] = [];

    if (!mgr) {
      clauses.push('(i.reporter_id = ? OR i.assigned_to = ?)');
      params.push(user.id, user.id);
    } else {
      if (allowedLocs !== null) {
        if (allowedLocs.length === 0) clauses.push('(i.reporter_id = ? OR i.assigned_to = ?)', ...[]), params.push(user.id, user.id);
        else {
          clauses.push(`(i.location_id IN (${allowedLocs.map(() => '?').join(',')}) OR i.reporter_id = ? OR i.assigned_to = ?)`);
          params.push(...allowedLocs, user.id, user.id);
        }
      }
      const mine = headClause(struct, 'i', 'reporter_id', user.id);
      if (mine) { clauses.push(mine.clause); params.push(...mine.params); }
    }

    if (filters.locationId) { clauses.push('i.location_id = ?'); params.push(filters.locationId); }
    if (filters.departmentId) { clauses.push('i.department_id = ?'); params.push(filters.departmentId); }
    if (filters.status) { clauses.push('i.status = ?'); params.push(filters.status); }
    if (filters.category) { clauses.push('i.category = ?'); params.push(filters.category); }

    const rows = await query<Record<string, unknown>>(
      `SELECT i.id, i.issue_no, i.title, i.description, i.category, i.priority, i.status,
              i.location_id, l.name AS location_name,
              i.department_id, d.name AS department_name,
              i.section_id, s.name AS section_name,
              i.reporter_id, rep.full_name AS reporter_name,
              i.assigned_to, asn.full_name AS assigned_to_name,
              DATE_FORMAT(i.due_at, '%Y-%m-%d') AS expected_resolution_date,
              i.attachment_url, i.resolution, i.reopen_count,
              i.created_at, i.updated_at
       FROM issues i
       LEFT JOIN locations l ON l.id = i.location_id
       LEFT JOIN departments d ON d.id = i.department_id
       LEFT JOIN mall_sections s ON s.id = i.section_id
       JOIN employees rep ON rep.id = i.reporter_id
       LEFT JOIN employees asn ON asn.id = i.assigned_to
       WHERE ${clauses.join(' AND ')}
       ORDER BY i.created_at DESC
       LIMIT 200`,
      params,
    );

    const todayStr = today();
    return rows.map((r) => {
      const status = String(r.status);
      const priority = String(r.priority);
      const dueDate = r.expected_resolution_date ? String(r.expected_resolution_date) : null;
      const isClosed = status === 'resolved' || status === 'closed';
      const isCritical = priority === 'critical' && !isClosed;
      const isOverdue = !isClosed && dueDate !== null && dueDate < todayStr;
      const isUnassigned = !isClosed && !r.assigned_to;
      const isReopened = status === 'reopened' || Number(r.reopen_count ?? 0) > 0;

      return {
        id: Number(r.id),
        issueNo: String(r.issue_no),
        title: String(r.title),
        description: String(r.description),
        category: String(r.category),
        priority,
        status,
        locationId: r.location_id ? Number(r.location_id) : null,
        locationName: r.location_name ? String(r.location_name) : null,
        departmentId: r.department_id ? Number(r.department_id) : null,
        departmentName: r.department_name ? String(r.department_name) : null,
        sectionId: r.section_id ? Number(r.section_id) : null,
        sectionName: r.section_name ? String(r.section_name) : null,
        reporterName: String(r.reporter_name),
        assignedTo: r.assigned_to ? Number(r.assigned_to) : null,
        assignedToName: r.assigned_to_name ? String(r.assigned_to_name) : null,
        expectedResolutionDate: dueDate,
        attachmentUrl: r.attachment_url ? String(r.attachment_url) : null,
        resolution: r.resolution ? String(r.resolution) : null,
        reopenCount: Number(r.reopen_count ?? 0),
        isCritical,
        isOverdue,
        isUnassigned,
        isReopened,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    });
  }

  static async updateIssueStatus(
    user: AuthUser,
    issueId: number,
    input: { status: DeptIssueStatus; assignedTo?: number | null; resolution?: string | null },
    ip?: string,
  ) {
    const issue = await queryOne<{ id: number; title: string; location_id: number | null; department_id: number | null; section_id: number | null; reporter_id: number; assigned_to: number | null; status: string }>(
      'SELECT id, title, location_id, department_id, section_id, reporter_id, assigned_to, status FROM issues WHERE id = ?',
      [issueId],
    );
    if (!issue) throw ApiError.notFound('Issue not found.');
    if (Number(issue.reporter_id) !== user.id && Number(issue.assigned_to) !== user.id) {
      await assertReportAccess(user, {
        locationId: issue.location_id ? Number(issue.location_id) : null,
        departmentId: issue.department_id ? Number(issue.department_id) : null,
        sectionId: issue.section_id ? Number(issue.section_id) : null,
      });
    }

    const sets: string[] = ['status = ?'];
    const params: (string | number | null)[] = [input.status];
    if (input.status === 'acknowledged') sets.push('acknowledged_at = COALESCE(acknowledged_at, NOW(3))');
    if (input.status === 'resolved' || input.status === 'closed') {
      sets.push('resolved_at = COALESCE(resolved_at, NOW(3))', 'resolved_by = ?');
      params.push(user.id);
    }
    if (input.status === 'reopened') sets.push('reopen_count = reopen_count + 1');
    if (input.assignedTo !== undefined) { sets.push('assigned_to = ?'); params.push(input.assignedTo); }
    if (input.resolution !== undefined) { sets.push('resolution = ?'); params.push(input.resolution); }
    params.push(issueId);

    await execute(`UPDATE issues SET ${sets.join(', ')} WHERE id = ?`, params);
    changed(issue.location_id ? Number(issue.location_id) : null);

    if (Number(issue.reporter_id) !== user.id) {
      await NotificationService.notify({
        employeeIds: [Number(issue.reporter_id)],
        type: 'issue_updated',
        title: `Issue ${input.status.toUpperCase()}: ${issue.title}`,
        body: input.resolution ?? `Status changed from ${issue.status} to ${input.status}`,
        link: '/department-issues',
        actorId: user.id,
      });
    }

    await recordAudit({
      actorId: user.id,
      action: 'department_issue.updated',
      entityType: 'issue',
      entityId: issueId,
      before: { status: issue.status },
      after: input,
      ip,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ Queries
  static async createQuery(
    actor: AuthUser,
    input: {
      locationId: number;
      departmentId?: number | null;
      sectionId?: number | null;
      targetRole: QueryTargetRole;
      subject: string;
      question: string;
      attachmentUrl?: string | null;
    },
    ip?: string,
  ) {
    await assertReportAccess(actor, input);
    input = { ...input, ...(await placeOf(actor, input)) };

    const assignedTo = await assigneeFor(actor, input);

    const queryNo = `QRY-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
    const res = await execute(
      `INSERT INTO department_queries
       (query_no, location_id, department_id, section_id, target_role, assigned_to, raised_by, subject, question, attachment_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
      [
        queryNo,
        input.locationId,
        input.departmentId ?? null,
        input.sectionId ?? null,
        input.targetRole,
        assignedTo,
        actor.id,
        input.subject.trim(),
        input.question.trim(),
        input.attachmentUrl ?? null,
      ],
    );

    const recipients = [...new Set([...(assignedTo ? [assignedTo] : []), ...(await managersToTell(actor, input.locationId))])];
    await NotificationService.notify({
      employeeIds: recipients,
      type: 'department_query',
      title: `New Query: ${input.subject.trim()}`,
      body: `${actor.fullName} raised a query to ${input.targetRole.replace(/_/g, ' ')}.`,
      link: '/department-issues?tab=queries',
      actorId: actor.id,
    });
    changed(input.locationId);

    await recordAudit({
      actorId: actor.id,
      action: 'department_query.created',
      entityType: 'department_query',
      entityId: res.insertId,
      after: { ...input, queryNo, assignedTo },
      ip,
    });
    return { id: res.insertId, queryNo };
  }

  static async listQueries(user: AuthUser, filters: { locationId?: number; departmentId?: number; status?: string } = {}) {
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    const allowedLocs = await allowedLocationIds(user);
    const struct = await reportScope(user);
    const mgr = isManagerScope(user);

    const clauses: string[] = ['1 = 1'];
    const params: unknown[] = [];

    if (!mgr) {
      clauses.push('(q.raised_by = ? OR q.assigned_to = ?)');
      params.push(user.id, user.id);
    } else {
      if (allowedLocs !== null) {
        if (allowedLocs.length === 0) clauses.push('(q.raised_by = ? OR q.assigned_to = ?)'), params.push(user.id, user.id);
        else {
          clauses.push(`(q.location_id IN (${allowedLocs.map(() => '?').join(',')}) OR q.raised_by = ? OR q.assigned_to = ?)`);
          params.push(...allowedLocs, user.id, user.id);
        }
      }
      const mine = headClause(struct, 'q', 'raised_by', user.id);
      if (mine) { clauses.push(mine.clause); params.push(...mine.params); }
    }

    if (filters.locationId) { clauses.push('q.location_id = ?'); params.push(filters.locationId); }
    if (filters.departmentId) { clauses.push('q.department_id = ?'); params.push(filters.departmentId); }
    if (filters.status) { clauses.push('q.status = ?'); params.push(filters.status); }

    const rows = await query<Record<string, unknown>>(
      `SELECT q.*, l.name AS location_name, d.name AS department_name,
              rb.full_name AS raised_by_name, asn.full_name AS assigned_to_name,
              (SELECT COUNT(*) FROM department_query_replies r WHERE r.query_id = q.id) AS reply_count
       FROM department_queries q
       JOIN locations l ON l.id = q.location_id
       LEFT JOIN departments d ON d.id = q.department_id
       JOIN employees rb ON rb.id = q.raised_by
       LEFT JOIN employees asn ON asn.id = q.assigned_to
       WHERE ${clauses.join(' AND ')}
       ORDER BY q.updated_at DESC
       LIMIT 200`,
      params,
    );

    return rows.map((r) => ({
      id: Number(r.id),
      queryNo: String(r.query_no),
      locationId: Number(r.location_id),
      locationName: String(r.location_name),
      departmentId: r.department_id ? Number(r.department_id) : null,
      departmentName: r.department_name ? String(r.department_name) : null,
      targetRole: String(r.target_role),
      subject: String(r.subject),
      question: String(r.question),
      attachmentUrl: r.attachment_url ? String(r.attachment_url) : null,
      status: String(r.status),
      raisedByName: String(r.raised_by_name),
      assignedToName: r.assigned_to_name ? String(r.assigned_to_name) : null,
      replyCount: Number(r.reply_count ?? 0),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  static async getQueryDetail(user: AuthUser, queryId: number) {
    const q = await queryOne<Record<string, unknown>>(
      `SELECT q.*, l.name AS location_name, d.name AS department_name, rb.full_name AS raised_by_name
       FROM department_queries q
       JOIN locations l ON l.id = q.location_id
       LEFT JOIN departments d ON d.id = q.department_id
       JOIN employees rb ON rb.id = q.raised_by
       WHERE q.id = ?`,
      [queryId],
    );
    if (!q) throw ApiError.notFound('Query not found.');
    const isParticipant = Number(q.raised_by) === user.id || Number(q.assigned_to) === user.id;
    if (!isParticipant) {
      await assertReportAccess(user, { locationId: Number(q.location_id), departmentId: q.department_id ? Number(q.department_id) : null, sectionId: q.section_id ? Number(q.section_id) : null });
    }

    const replies = await query<Record<string, unknown>>(
      `SELECT r.*, e.full_name AS author_name
       FROM department_query_replies r
       JOIN employees e ON e.id = r.author_id
       WHERE r.query_id = ?
       ORDER BY r.created_at ASC`,
      [queryId],
    );

    return {
      query: {
        id: Number(q.id),
        queryNo: String(q.query_no),
        subject: String(q.subject),
        question: String(q.question),
        status: String(q.status),
        targetRole: String(q.target_role),
        raisedByName: String(q.raised_by_name),
        attachmentUrl: q.attachment_url ? String(q.attachment_url) : null,
      },
      replies: replies.map((r) => ({
        id: Number(r.id),
        authorName: String(r.author_name),
        message: String(r.message),
        attachmentUrl: r.attachment_url ? String(r.attachment_url) : null,
        createdAt: String(r.created_at),
      })),
    };
  }

  static async replyQuery(
    user: AuthUser,
    queryId: number,
    input: { message: string; attachmentUrl?: string | null; status?: 'open' | 'answered' | 'closed' },
    ip?: string,
  ) {
    const q = await queryOne<{ id: number; location_id: number; department_id: number | null; section_id: number | null; raised_by: number; assigned_to: number | null; subject: string }>(
      'SELECT id, location_id, department_id, section_id, raised_by, assigned_to, subject FROM department_queries WHERE id = ?',
      [queryId],
    );
    if (!q) throw ApiError.notFound('Query not found.');
    const isParticipant = Number(q.raised_by) === user.id || Number(q.assigned_to) === user.id;
    if (!isParticipant) {
      await assertReportAccess(user, { locationId: Number(q.location_id), departmentId: q.department_id ? Number(q.department_id) : null, sectionId: q.section_id ? Number(q.section_id) : null });
    }

    const res = await execute(
      'INSERT INTO department_query_replies (query_id, author_id, message, attachment_url) VALUES (?, ?, ?, ?)',
      [queryId, user.id, input.message.trim(), input.attachmentUrl ?? null],
    );
    const nextStatus = input.status ?? (Number(q.raised_by) !== user.id ? 'answered' : 'open');
    await execute('UPDATE department_queries SET status = ? WHERE id = ?', [nextStatus, queryId]);
    changed(Number(q.location_id));

    const notifyTarget = Number(q.raised_by) === user.id ? q.assigned_to : q.raised_by;
    if (notifyTarget && notifyTarget !== user.id) {
      await NotificationService.notify({
        employeeIds: [Number(notifyTarget)],
        type: 'department_query_reply',
        title: `Reply on Query: ${q.subject}`,
        body: input.message.trim().slice(0, 120),
        link: '/department-issues?tab=queries',
        actorId: user.id,
      });
    }

    await recordAudit({
      actorId: user.id,
      action: 'department_query.replied',
      entityType: 'department_query',
      entityId: queryId,
      after: { replyId: res.insertId, status: nextStatus },
      ip,
    });
    return { id: res.insertId, status: nextStatus };
  }

  // ------------------------------------------------------------------ Dashboard & EOD
  static async getDashboardAndEod(user: AuthUser, filters: { date?: string; locationId?: number; departmentId?: number } = {}) {
    const eodDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
    const [issues, queries] = await Promise.all([
      this.listIssues(user, { locationId: filters.locationId, departmentId: filters.departmentId }),
      this.listQueries(user, { locationId: filters.locationId, departmentId: filters.departmentId }),
    ]);

    const deptMap = new Map<string, { departmentName: string; openIssues: number; pendingQueries: number; criticalIssues: number }>();
    for (const iss of issues) {
      const k = iss.departmentName ?? 'General';
      const entry = deptMap.get(k) ?? { departmentName: k, openIssues: 0, pendingQueries: 0, criticalIssues: 0 };
      if (iss.status !== 'resolved' && iss.status !== 'closed') entry.openIssues++;
      if (iss.isCritical) entry.criticalIssues++;
      deptMap.set(k, entry);
    }
    for (const q of queries) {
      const k = q.departmentName ?? 'General';
      const entry = deptMap.get(k) ?? { departmentName: k, openIssues: 0, pendingQueries: 0, criticalIssues: 0 };
      if (q.status !== 'closed') entry.pendingQueries++;
      deptMap.set(k, entry);
    }

    const eodIssues = issues.filter((i) => dayOf(i.createdAt) === eodDate || dayOf(i.updatedAt) === eodDate);
    const eodQueries = queries.filter((q) => dayOf(q.createdAt) === eodDate || dayOf(q.updatedAt) === eodDate);

    return {
      date: eodDate,
      escalations: {
        critical: issues.filter((i) => i.isCritical).length,
        overdue: issues.filter((i) => i.isOverdue).length,
        unassigned: issues.filter((i) => i.isUnassigned).length,
        reopened: issues.filter((i) => i.isReopened).length,
        openQueries: queries.filter((q) => q.status === 'open').length,
      },
      departmentSummary: [...deptMap.values()],
      eod: {
        issuesUpdatedToday: eodIssues,
        queriesUpdatedToday: eodQueries,
        unresolvedIssues: issues.filter((i) => i.status !== 'resolved' && i.status !== 'closed'),
        unresolvedQueries: queries.filter((q) => q.status !== 'closed'),
      },
    };
  }
}
