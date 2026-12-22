import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertDepartmentAccess, assertLocationAccess, assertSectionAccess, structuralScope, } from '../lib/scope.js';
import { NotificationService } from './NotificationService.js';
function isManagerScope(user) {
    const perms = user.permissions ?? [];
    return (user.roleSlug === 'super_admin' ||
        perms.includes('*') ||
        perms.includes('issues.view.all') ||
        perms.includes('issues.view.team') ||
        (user.roleLevel ?? 0) >= 30);
}
export class DepartmentIssueQueryService {
    // ------------------------------------------------------------------ Issues (reuses `issues`)
    static async createIssue(actor, input, ip) {
        await assertLocationAccess(actor, input.locationId);
        if (input.departmentId)
            await assertDepartmentAccess(actor, input.departmentId);
        if (input.sectionId)
            await assertSectionAccess(actor, input.sectionId);
        const issueNo = `ISS-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
        const dueAt = input.expectedResolutionDate ? `${input.expectedResolutionDate} 23:59:59` : null;
        const issueId = await transaction(async (conn) => {
            const [res] = await conn.execute(`INSERT INTO issues
         (issue_no, title, description, category, priority, status, affected_module,
          reporter_id, location_id, department_id, section_id, routing_mode, assigned_to, due_at, attachment_url)
         VALUES (?, ?, ?, ?, ?, 'open', 'department_operations', ?, ?, ?, ?, 'manual', ?, ?, ?)`, [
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
            ]);
            return Number(res.insertId);
        });
        if (input.assignedTo && input.assignedTo !== actor.id) {
            await NotificationService.notify({
                employeeIds: [input.assignedTo],
                type: 'issue_assigned',
                title: `New ${input.category} Issue: ${input.title.trim()}`,
                body: `Priority: ${input.priority.toUpperCase()}`,
                link: '/department-issues',
                priority: input.priority === 'critical' || input.priority === 'high' ? 'high' : 'normal',
                actorId: actor.id,
            });
        }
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
    static async listIssues(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        if (filters.departmentId)
            await assertDepartmentAccess(user, filters.departmentId);
        const allowedLocs = await allowedLocationIds(user);
        const struct = await structuralScope(user);
        const mgr = isManagerScope(user);
        const clauses = ['1 = 1'];
        const params = [];
        if (!mgr) {
            clauses.push('(i.reporter_id = ? OR i.assigned_to = ?)');
            params.push(user.id, user.id);
        }
        else {
            if (allowedLocs !== null) {
                if (allowedLocs.length === 0)
                    clauses.push('(i.reporter_id = ? OR i.assigned_to = ?)', ...[]), params.push(user.id, user.id);
                else {
                    clauses.push(`(i.location_id IN (${allowedLocs.map(() => '?').join(',')}) OR i.reporter_id = ? OR i.assigned_to = ?)`);
                    params.push(...allowedLocs, user.id, user.id);
                }
            }
            if (struct.departmentIds) {
                clauses.push(`(i.department_id IS NULL OR i.department_id IN (${struct.departmentIds.map(() => '?').join(',')}) OR i.reporter_id = ? OR i.assigned_to = ?)`);
                params.push(...struct.departmentIds, user.id, user.id);
            }
        }
        if (filters.locationId) {
            clauses.push('i.location_id = ?');
            params.push(filters.locationId);
        }
        if (filters.departmentId) {
            clauses.push('i.department_id = ?');
            params.push(filters.departmentId);
        }
        if (filters.status) {
            clauses.push('i.status = ?');
            params.push(filters.status);
        }
        if (filters.category) {
            clauses.push('i.category = ?');
            params.push(filters.category);
        }
        const rows = await query(`SELECT i.id, i.issue_no, i.title, i.description, i.category, i.priority, i.status,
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
       LIMIT 200`, params);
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
    static async updateIssueStatus(user, issueId, input, ip) {
        const issue = await queryOne('SELECT id, title, location_id, department_id, reporter_id, status FROM issues WHERE id = ?', [issueId]);
        if (!issue)
            throw ApiError.notFound('Issue not found.');
        if (issue.location_id)
            await assertLocationAccess(user, Number(issue.location_id));
        if (issue.department_id)
            await assertDepartmentAccess(user, Number(issue.department_id));
        const sets = ['status = ?'];
        const params = [input.status];
        if (input.status === 'acknowledged')
            sets.push('acknowledged_at = COALESCE(acknowledged_at, NOW(3))');
        if (input.status === 'resolved' || input.status === 'closed') {
            sets.push('resolved_at = COALESCE(resolved_at, NOW(3))', 'resolved_by = ?');
            params.push(user.id);
        }
        if (input.status === 'reopened')
            sets.push('reopen_count = reopen_count + 1');
        if (input.assignedTo !== undefined) {
            sets.push('assigned_to = ?');
            params.push(input.assignedTo);
        }
        if (input.resolution !== undefined) {
            sets.push('resolution = ?');
            params.push(input.resolution);
        }
        params.push(issueId);
        await execute(`UPDATE issues SET ${sets.join(', ')} WHERE id = ?`, params);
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
    static async createQuery(actor, input, ip) {
        await assertLocationAccess(actor, input.locationId);
        if (input.departmentId)
            await assertDepartmentAccess(actor, input.departmentId);
        if (input.sectionId)
            await assertSectionAccess(actor, input.sectionId);
        // Resolve an assignee matching targetRole in that store/department/section
        let assignedTo = null;
        if (input.targetRole === 'section_supervisor' && input.sectionId) {
            const r = await queryOne("SELECT employee_id FROM supervisor_assignments WHERE location_id = ? AND scope_type = 'section' AND section_id = ? AND is_active = 1 LIMIT 1", [input.locationId, input.sectionId]);
            assignedTo = r?.employee_id ? Number(r.employee_id) : null;
        }
        else if (input.targetRole === 'department_head' && input.departmentId) {
            const r = await queryOne("SELECT employee_id FROM supervisor_assignments WHERE location_id = ? AND scope_type = 'department' AND department_id = ? AND is_active = 1 LIMIT 1", [input.locationId, input.departmentId]);
            assignedTo = r?.employee_id ? Number(r.employee_id) : null;
        }
        else {
            const r = await queryOne(`SELECT e.id FROM employees e JOIN roles rl ON rl.id = e.role_id
         WHERE e.location_id = ? AND e.status = 'active' AND rl.slug = ? LIMIT 1`, [input.locationId, input.targetRole]);
            assignedTo = r?.id ? Number(r.id) : null;
        }
        const queryNo = `QRY-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
        const res = await execute(`INSERT INTO department_queries
       (query_no, location_id, department_id, section_id, target_role, assigned_to, raised_by, subject, question, attachment_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`, [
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
        ]);
        if (assignedTo && assignedTo !== actor.id) {
            await NotificationService.notify({
                employeeIds: [assignedTo],
                type: 'department_query',
                title: `New Query: ${input.subject.trim()}`,
                body: `${actor.fullName} raised a query to ${input.targetRole.replace(/_/g, ' ')}.`,
                link: '/department-issues',
                actorId: actor.id,
            });
        }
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
    static async listQueries(user, filters = {}) {
        if (filters.locationId)
            await assertLocationAccess(user, filters.locationId);
        const allowedLocs = await allowedLocationIds(user);
        const struct = await structuralScope(user);
        const mgr = isManagerScope(user);
        const clauses = ['1 = 1'];
        const params = [];
        if (!mgr) {
            clauses.push('(q.raised_by = ? OR q.assigned_to = ?)');
            params.push(user.id, user.id);
        }
        else {
            if (allowedLocs !== null) {
                if (allowedLocs.length === 0)
                    clauses.push('(q.raised_by = ? OR q.assigned_to = ?)'), params.push(user.id, user.id);
                else {
                    clauses.push(`(q.location_id IN (${allowedLocs.map(() => '?').join(',')}) OR q.raised_by = ? OR q.assigned_to = ?)`);
                    params.push(...allowedLocs, user.id, user.id);
                }
            }
            if (struct.departmentIds) {
                clauses.push(`(q.department_id IS NULL OR q.department_id IN (${struct.departmentIds.map(() => '?').join(',')}) OR q.raised_by = ? OR q.assigned_to = ?)`);
                params.push(...struct.departmentIds, user.id, user.id);
            }
            if (struct.sectionIds) {
                clauses.push(`(q.section_id IS NULL OR q.section_id IN (${struct.sectionIds.map(() => '?').join(',')}) OR q.raised_by = ? OR q.assigned_to = ?)`);
                params.push(...struct.sectionIds, user.id, user.id);
            }
        }
        if (filters.locationId) {
            clauses.push('q.location_id = ?');
            params.push(filters.locationId);
        }
        if (filters.departmentId) {
            clauses.push('q.department_id = ?');
            params.push(filters.departmentId);
        }
        if (filters.status) {
            clauses.push('q.status = ?');
            params.push(filters.status);
        }
        const rows = await query(`SELECT q.*, l.name AS location_name, d.name AS department_name,
              rb.full_name AS raised_by_name, asn.full_name AS assigned_to_name,
              (SELECT COUNT(*) FROM department_query_replies r WHERE r.query_id = q.id) AS reply_count
       FROM department_queries q
       JOIN locations l ON l.id = q.location_id
       LEFT JOIN departments d ON d.id = q.department_id
       JOIN employees rb ON rb.id = q.raised_by
       LEFT JOIN employees asn ON asn.id = q.assigned_to
       WHERE ${clauses.join(' AND ')}
       ORDER BY q.updated_at DESC
       LIMIT 200`, params);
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
    static async getQueryDetail(user, queryId) {
        const q = await queryOne(`SELECT q.*, l.name AS location_name, d.name AS department_name, rb.full_name AS raised_by_name
       FROM department_queries q
       JOIN locations l ON l.id = q.location_id
       LEFT JOIN departments d ON d.id = q.department_id
       JOIN employees rb ON rb.id = q.raised_by
       WHERE q.id = ?`, [queryId]);
        if (!q)
            throw ApiError.notFound('Query not found.');
        const isParticipant = Number(q.raised_by) === user.id || Number(q.assigned_to) === user.id;
        if (!isParticipant) {
            await assertLocationAccess(user, Number(q.location_id));
            if (q.department_id)
                await assertDepartmentAccess(user, Number(q.department_id));
            if (q.section_id)
                await assertSectionAccess(user, Number(q.section_id));
        }
        const replies = await query(`SELECT r.*, e.full_name AS author_name
       FROM department_query_replies r
       JOIN employees e ON e.id = r.author_id
       WHERE r.query_id = ?
       ORDER BY r.created_at ASC`, [queryId]);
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
    static async replyQuery(user, queryId, input, ip) {
        const q = await queryOne('SELECT id, location_id, department_id, section_id, raised_by, assigned_to, subject FROM department_queries WHERE id = ?', [queryId]);
        if (!q)
            throw ApiError.notFound('Query not found.');
        const isParticipant = Number(q.raised_by) === user.id || Number(q.assigned_to) === user.id;
        if (!isParticipant) {
            await assertLocationAccess(user, Number(q.location_id));
            if (q.department_id)
                await assertDepartmentAccess(user, Number(q.department_id));
            if (q.section_id)
                await assertSectionAccess(user, Number(q.section_id));
        }
        const res = await execute('INSERT INTO department_query_replies (query_id, author_id, message, attachment_url) VALUES (?, ?, ?, ?)', [queryId, user.id, input.message.trim(), input.attachmentUrl ?? null]);
        const nextStatus = input.status ?? (Number(q.raised_by) !== user.id ? 'answered' : 'open');
        await execute('UPDATE department_queries SET status = ? WHERE id = ?', [nextStatus, queryId]);
        const notifyTarget = Number(q.raised_by) === user.id ? q.assigned_to : q.raised_by;
        if (notifyTarget && notifyTarget !== user.id) {
            await NotificationService.notify({
                employeeIds: [Number(notifyTarget)],
                type: 'department_query_reply',
                title: `Reply on Query: ${q.subject}`,
                body: input.message.trim().slice(0, 120),
                link: '/department-issues',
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
    static async getDashboardAndEod(user, filters = {}) {
        const eodDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
        const [issues, queries] = await Promise.all([
            this.listIssues(user, { locationId: filters.locationId, departmentId: filters.departmentId }),
            this.listQueries(user, { locationId: filters.locationId, departmentId: filters.departmentId }),
        ]);
        const deptMap = new Map();
        for (const iss of issues) {
            const k = iss.departmentName ?? 'General';
            const entry = deptMap.get(k) ?? { departmentName: k, openIssues: 0, pendingQueries: 0, criticalIssues: 0 };
            if (iss.status !== 'resolved' && iss.status !== 'closed')
                entry.openIssues++;
            if (iss.isCritical)
                entry.criticalIssues++;
            deptMap.set(k, entry);
        }
        for (const q of queries) {
            const k = q.departmentName ?? 'General';
            const entry = deptMap.get(k) ?? { departmentName: k, openIssues: 0, pendingQueries: 0, criticalIssues: 0 };
            if (q.status !== 'closed')
                entry.pendingQueries++;
            deptMap.set(k, entry);
        }
        const eodIssues = issues.filter((i) => i.createdAt.slice(0, 10) === eodDate || i.updatedAt.slice(0, 10) === eodDate);
        const eodQueries = queries.filter((q) => q.createdAt.slice(0, 10) === eodDate || q.updatedAt.slice(0, 10) === eodDate);
        return {
            date: eodDate,
            escalations: {
                critical: issues.filter((i) => i.isCritical).length,
                overdue: issues.filter((i) => i.isOverdue).length,
                unassigned: issues.filter((i) => i.isUnassigned).length,
                reopened: issues.filter((i) => i.isReopened).length,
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
//# sourceMappingURL=DepartmentIssueQueryService.js.map