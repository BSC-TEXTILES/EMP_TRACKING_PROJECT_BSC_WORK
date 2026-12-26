import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { localTime, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertDepartmentAccess, assertLocationAccess, structuralScope } from '../lib/scope.js';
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

export class RoleSopService {
  // ------------------------------------------------------------------ Template Configuration
  static async listTemplates(
    user: AuthUser,
    filters: {
      locationId?: number;
      floorId?: number;
      departmentId?: number;
      sectionId?: number;
      roleId?: number;
      category?: string;
      shift?: string;
      includeInactive?: boolean;
    } = {},
  ) {
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (!filters.includeInactive) clauses.push('t.is_active = 1');
    if (filters.locationId) { clauses.push('(t.location_id IS NULL OR t.location_id = ?)'); params.push(filters.locationId); }
    if (filters.floorId) { clauses.push('(t.floor_id IS NULL OR t.floor_id = ?)'); params.push(filters.floorId); }
    if (filters.departmentId) { clauses.push('(t.department_id IS NULL OR t.department_id = ?)'); params.push(filters.departmentId); }
    if (filters.sectionId) { clauses.push('(t.section_id IS NULL OR t.section_id = ?)'); params.push(filters.sectionId); }
    if (filters.roleId) { clauses.push('(t.role_id IS NULL OR t.role_id = ?)'); params.push(filters.roleId); }
    if (filters.category) { clauses.push('t.category = ?'); params.push(filters.category); }
    if (filters.shift && filters.shift !== 'all') { clauses.push("(t.shift = ? OR t.shift = 'both')"); params.push(filters.shift); }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await query<Record<string, unknown>>(
      `SELECT t.*, l.name AS location_name, f.name AS floor_name, d.name AS department_name,
              s.name AS section_name, dg.title AS designation_title, r.name AS role_name
       FROM role_sop_templates t
       LEFT JOIN locations l ON l.id = t.location_id
       LEFT JOIN mall_floors f ON f.id = t.floor_id
       LEFT JOIN departments d ON d.id = t.department_id
       LEFT JOIN mall_sections s ON s.id = t.section_id
       LEFT JOIN designations dg ON dg.id = t.designation_id
       LEFT JOIN roles r ON r.id = t.role_id
       ${where}
       ORDER BY t.category ASC, t.sort_order ASC, t.title ASC`,
      params,
    );

    return rows.map((r) => ({
      id: Number(r.id),
      code: String(r.code),
      title: String(r.title),
      description: r.description ? String(r.description) : null,
      category: String(r.category),
      locationId: r.location_id ? Number(r.location_id) : null,
      locationName: r.location_name ? String(r.location_name) : null,
      floorId: r.floor_id ? Number(r.floor_id) : null,
      floorName: r.floor_name ? String(r.floor_name) : null,
      departmentId: r.department_id ? Number(r.department_id) : null,
      departmentName: r.department_name ? String(r.department_name) : null,
      sectionId: r.section_id ? Number(r.section_id) : null,
      sectionName: r.section_name ? String(r.section_name) : null,
      designationId: r.designation_id ? Number(r.designation_id) : null,
      designationTitle: r.designation_title ? String(r.designation_title) : null,
      roleId: r.role_id ? Number(r.role_id) : null,
      roleName: r.role_name ? String(r.role_name) : null,
      shift: String(r.shift) as SopShift,
      timeSlot: r.time_slot ? String(r.time_slot) : null,
      deadlineTime: r.deadline_time ? String(r.deadline_time) : null,
      sortOrder: Number(r.sort_order),
      isActive: Boolean(r.is_active),
    }));
  }

  static async createTemplate(
    user: AuthUser,
    input: {
      code?: string;
      title: string;
      description?: string | null;
      category: string;
      locationId?: number | null;
      floorId?: number | null;
      departmentId?: number | null;
      sectionId?: number | null;
      designationId?: number | null;
      roleId?: number | null;
      shift?: SopShift;
      timeSlot?: string | null;
      deadlineTime?: string | null;
      sortOrder?: number;
    },
    ip?: string,
  ) {
    assertSopAdmin(user);
    if (input.locationId) await assertLocationAccess(user, input.locationId);
    const code = (input.code?.trim() || `SOP-${Date.now().toString().slice(-6)}`).toUpperCase();
    const dup = await queryOne<{ id: number }>('SELECT id FROM role_sop_templates WHERE code = ?', [code]);
    if (dup) throw ApiError.conflict(`SOP code "${code}" already exists.`);

    const res = await execute(
      `INSERT INTO role_sop_templates
       (code, title, description, category, location_id, floor_id, department_id, section_id,
        designation_id, role_id, shift, time_slot, deadline_time, sort_order, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        code,
        input.title.trim(),
        input.description ?? null,
        input.category.trim(),
        input.locationId ?? null,
        input.floorId ?? null,
        input.departmentId ?? null,
        input.sectionId ?? null,
        input.designationId ?? null,
        input.roleId ?? null,
        input.shift ?? 'both',
        input.timeSlot ?? null,
        input.deadlineTime ?? null,
        input.sortOrder ?? 1,
        user.id,
      ],
    );

    await recordAudit({
      actorId: user.id,
      action: 'role_sop.template.created',
      entityType: 'role_sop_template',
      entityId: res.insertId,
      after: { ...input, code },
      ip,
    });
    return { id: res.insertId, code };
  }

  static async updateTemplate(
    user: AuthUser,
    templateId: number,
    input: {
      title?: string;
      description?: string | null;
      category?: string;
      locationId?: number | null;
      floorId?: number | null;
      departmentId?: number | null;
      sectionId?: number | null;
      designationId?: number | null;
      roleId?: number | null;
      shift?: SopShift;
      timeSlot?: string | null;
      deadlineTime?: string | null;
      sortOrder?: number;
      isActive?: boolean;
    },
    ip?: string,
  ) {
    assertSopAdmin(user);
    const existing = await queryOne<{ id: number }>('SELECT id FROM role_sop_templates WHERE id = ?', [templateId]);
    if (!existing) throw ApiError.notFound('SOP template not found.');

    const sets: string[] = [];
    const params: unknown[] = [];
    if (input.title !== undefined) { sets.push('title = ?'); params.push(input.title.trim()); }
    if (input.description !== undefined) { sets.push('description = ?'); params.push(input.description); }
    if (input.category !== undefined) { sets.push('category = ?'); params.push(input.category.trim()); }
    if (input.locationId !== undefined) { sets.push('location_id = ?'); params.push(input.locationId); }
    if (input.floorId !== undefined) { sets.push('floor_id = ?'); params.push(input.floorId); }
    if (input.departmentId !== undefined) { sets.push('department_id = ?'); params.push(input.departmentId); }
    if (input.sectionId !== undefined) { sets.push('section_id = ?'); params.push(input.sectionId); }
    if (input.designationId !== undefined) { sets.push('designation_id = ?'); params.push(input.designationId); }
    if (input.roleId !== undefined) { sets.push('role_id = ?'); params.push(input.roleId); }
    if (input.shift !== undefined) { sets.push('shift = ?'); params.push(input.shift); }
    if (input.timeSlot !== undefined) { sets.push('time_slot = ?'); params.push(input.timeSlot); }
    if (input.deadlineTime !== undefined) { sets.push('deadline_time = ?'); params.push(input.deadlineTime); }
    if (input.sortOrder !== undefined) { sets.push('sort_order = ?'); params.push(input.sortOrder); }
    if (input.isActive !== undefined) { sets.push('is_active = ?'); params.push(Number(input.isActive)); }

    if (sets.length === 0) return { ok: true };
    params.push(templateId);
    await execute(`UPDATE role_sop_templates SET ${sets.join(', ')} WHERE id = ?`, params);

    await recordAudit({
      actorId: user.id,
      action: 'role_sop.template.updated',
      entityType: 'role_sop_template',
      entityId: templateId,
      after: input,
      ip,
    });
    return { ok: true };
  }

  static async deleteTemplate(user: AuthUser, templateId: number, ip?: string) {
    assertSopAdmin(user);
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
    return queryOne<{
      id: number;
      location_id: number | null;
      floor_id: number | null;
      department_id: number | null;
      section_id: number | null;
      designation_id: number | null;
      role_id: number;
    }>(
      'SELECT id, location_id, floor_id, department_id, section_id, designation_id, role_id FROM employees WHERE id = ?',
      [employeeId],
    );
  }

  static async getDashboard(user: AuthUser, filters: { date?: string; shift?: string } = {}) {
    const sopDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
    const emp = await this.getEmployeeProfile(user.id);
    if (!emp) throw ApiError.notFound('Employee profile not found.');

    const clauses: string[] = [
      't.is_active = 1',
      '(t.location_id IS NULL OR t.location_id = ?)',
      '(t.floor_id IS NULL OR t.floor_id = ?)',
      '(t.department_id IS NULL OR t.department_id = ?)',
      '(t.section_id IS NULL OR t.section_id = ?)',
      '(t.designation_id IS NULL OR t.designation_id = ?)',
      '(t.role_id IS NULL OR t.role_id = ?)',
    ];
    const params: unknown[] = [
      emp.location_id ?? 0,
      emp.floor_id ?? 0,
      emp.department_id ?? 0,
      emp.section_id ?? 0,
      emp.designation_id ?? 0,
      emp.role_id,
    ];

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
       LEFT JOIN role_sop_submissions s
         ON s.template_id = t.id AND s.sop_date = ? AND s.employee_id = ?
       LEFT JOIN employees vb ON vb.id = s.verified_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY t.sort_order ASC, t.title ASC`,
      [sopDate, user.id, ...params],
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
      const deadlineTime = r.deadline_time ? String(r.deadline_time) : null;
      const isOverdue =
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
        timeSlot: r.time_slot ? String(r.time_slot) : null,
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

    const tpl = await queryOne<{
      id: number;
      location_id: number | null;
      floor_id: number | null;
      department_id: number | null;
      section_id: number | null;
      designation_id: number | null;
      role_id: number | null;
      is_active: number;
    }>('SELECT * FROM role_sop_templates WHERE id = ?', [input.templateId]);
    if (!tpl || !tpl.is_active) throw ApiError.notFound('SOP template not found or inactive.');

    if (user.roleSlug !== 'super_admin') {
      if (tpl.location_id && Number(tpl.location_id) !== Number(emp.location_id)) throw ApiError.forbidden('SOP not assigned to your store.');
      if (tpl.floor_id && Number(tpl.floor_id) !== Number(emp.floor_id)) throw ApiError.forbidden('SOP not assigned to your floor.');
      if (tpl.department_id && Number(tpl.department_id) !== Number(emp.department_id)) throw ApiError.forbidden('SOP not assigned to your department.');
      if (tpl.section_id && Number(tpl.section_id) !== Number(emp.section_id)) throw ApiError.forbidden('SOP not assigned to your section.');
      if (tpl.designation_id && Number(tpl.designation_id) !== Number(emp.designation_id)) throw ApiError.forbidden('SOP not assigned to your designation.');
      if (tpl.role_id && Number(tpl.role_id) !== Number(emp.role_id)) throw ApiError.forbidden('SOP not assigned to your role.');
    }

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
