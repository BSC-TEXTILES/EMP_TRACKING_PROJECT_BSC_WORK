import crypto from 'node:crypto';
import { config } from '../config.js';
import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { formatDateDDMMYYYY, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertLocationAccess } from '../lib/scope.js';
import { ConsolidatedEodService } from './ConsolidatedEodService.js';
import { DepartmentEodService } from './DepartmentEodService.js';
import type { AuthUser } from './AuthService.js';

export type WhatsAppRecipientRole =
  | 'store_manager'
  | 'assistant_store_manager'
  | 'floor_operations_manager'
  | 'senior_management'
  | 'authorized_contact';

function assertShareAuthorized(user: AuthUser): void {
  const perms = user.permissions ?? [];
  if (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('reports.review') ||
    perms.includes('admin.dashboard') ||
    ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager', 'company_owner', 'executive', 'location_manager'].includes(
      user.roleSlug,
    ) ||
    (user.roleLevel ?? 0) >= 35
  ) {
    return;
  }
  throw ApiError.forbidden('You are not authorized to share EOD reports via WhatsApp.');
}

function normalizePhone(phone: string): string {
  const cleaned = phone.replace(/[\s\-()]/g, '');
  if (!/^\+?\d{10,15}$/.test(cleaned)) {
    throw ApiError.badRequest('Invalid WhatsApp phone number. Use E.164 format (e.g. +919845012345).');
  }
  return cleaned.startsWith('+') ? cleaned : `+91${cleaned}`;
}

export class WhatsAppEodService {
  // ------------------------------------------------------------------ Recipients
  static async listRecipients(user: AuthUser, filters: { locationId?: number } = {}) {
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    const allowedLocs = await allowedLocationIds(user);

    const clauses: string[] = ['r.is_active = 1'];
    const params: unknown[] = [];

    if (filters.locationId) {
      clauses.push('(r.location_id IS NULL OR r.location_id = ?)');
      params.push(filters.locationId);
    } else if (allowedLocs !== null) {
      if (allowedLocs.length === 0) return [];
      clauses.push(`(r.location_id IS NULL OR r.location_id IN (${allowedLocs.map(() => '?').join(',')}))`);
      params.push(...allowedLocs);
    }

    const rows = await query<Record<string, unknown>>(
      `SELECT r.*, l.name AS location_name, l.code AS location_code
       FROM whatsapp_eod_recipients r
       LEFT JOIN locations l ON l.id = r.location_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY l.name ASC, r.role_type ASC, r.recipient_name ASC`,
      params,
    );

    return rows.map((r) => ({
      id: Number(r.id),
      locationId: r.location_id ? Number(r.location_id) : null,
      locationName: r.location_name ? String(r.location_name) : 'All Stores',
      roleType: String(r.role_type) as WhatsAppRecipientRole,
      employeeId: r.employee_id ? Number(r.employee_id) : null,
      recipientName: String(r.recipient_name),
      phoneNumber: String(r.phone_number),
    }));
  }

  static async addRecipient(
    user: AuthUser,
    input: {
      locationId?: number | null;
      roleType: WhatsAppRecipientRole;
      employeeId?: number | null;
      recipientName: string;
      phoneNumber: string;
    },
    ip?: string,
  ) {
    assertShareAuthorized(user);
    if (input.locationId) await assertLocationAccess(user, input.locationId);
    const phone = normalizePhone(input.phoneNumber);

    const dup = await queryOne<{ id: number }>(
      'SELECT id FROM whatsapp_eod_recipients WHERE IFNULL(location_id, 0) = IFNULL(?, 0) AND phone_number = ? AND is_active = 1',
      [input.locationId ?? null, phone],
    );
    if (dup) throw ApiError.conflict('This WhatsApp recipient is already configured for this store.');

    const res = await execute(
      `INSERT INTO whatsapp_eod_recipients (location_id, role_type, employee_id, recipient_name, phone_number, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [input.locationId ?? null, input.roleType, input.employeeId ?? null, input.recipientName.trim(), phone, user.id],
    );

    await recordAudit({
      actorId: user.id,
      action: 'whatsapp_eod.recipient_added',
      entityType: 'whatsapp_eod_recipient',
      entityId: res.insertId,
      after: { ...input, phoneNumber: phone },
      ip,
    });
    return { id: res.insertId };
  }

  static async removeRecipient(user: AuthUser, recipientId: number, ip?: string) {
    assertShareAuthorized(user);
    const row = await queryOne<{ id: number; location_id: number | null }>('SELECT id, location_id FROM whatsapp_eod_recipients WHERE id = ?', [
      recipientId,
    ]);
    if (!row) throw ApiError.notFound('Recipient not found.');
    if (row.location_id) await assertLocationAccess(user, Number(row.location_id));

    await execute('UPDATE whatsapp_eod_recipients SET is_active = 0 WHERE id = ?', [recipientId]);
    await recordAudit({
      actorId: user.id,
      action: 'whatsapp_eod.recipient_removed',
      entityType: 'whatsapp_eod_recipient',
      entityId: recipientId,
      ip,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ Formatting
  static formatConsolidatedMessage(params: {
    storeName: string;
    businessDate: string;
    submittedDepts: number;
    totalDepts: number;
    totalPresent: number;
    totalHalf: number;
    stockInward: number;
    piecesOpened: number;
    stockOutward: number;
    sopCompletion: number;
    pendingTasks: number;
    overdueTasks: number;
    openIssues: number;
    pendingQueries: number;
    includeAttachmentLine: boolean;
  }): string {
    const lines = [
      'BSC TEXTILES PRIVATE LIMITED',
      '',
      'DAILY STORE EOD REPORT',
      '',
      `Store: ${params.storeName.toUpperCase()}`,
      `Date: ${formatDateDDMMYYYY(params.businessDate)}`,
      '',
      `Departments Submitted: ${params.submittedDepts}/${params.totalDepts}`,
      '',
      `Total Staff Present: ${params.totalPresent}${params.totalHalf ? ` (and ${params.totalHalf} half day)` : ''}`,
      '',
      `Stock Inwarded: ${params.stockInward}`,
      `Pieces Opened: ${params.piecesOpened}`,
      `Stock Outwarded: ${params.stockOutward}`,
      '',
      `SOP Completion: ${params.sopCompletion}%`,
      '',
      `Pending Tasks: ${params.pendingTasks}`,
      `Overdue Tasks: ${params.overdueTasks}`,
      '',
      `Open Issues: ${params.openIssues}`,
      `Pending Queries: ${params.pendingQueries}`,
    ];
    if (params.includeAttachmentLine) {
      lines.push('', 'Please find the detailed EOD report attached.');
    }
    return lines.join('\n');
  }

  static formatDepartmentMessage(params: {
    storeName: string;
    departmentName: string;
    supervisorName: string;
    businessDate: string;
    present: number;
    inward: number | null;
    piecesOpened: number | null;
    /** Reports sent before pieces were counted hold only cartons. */
    cartonsOpened?: number | null;
    outward: number | null;
    sopPercent: number;
    pendingTasks: number;
    overdueTasks: number;
    openIssues: number;
    pendingQueries: number;
    includeAttachmentLine: boolean;
  }): string {
    const lines = [
      'BSC TEXTILES PRIVATE LIMITED',
      '',
      'DEPARTMENT EOD REPORT',
      '',
      `Store: ${params.storeName.toUpperCase()}`,
      `Department: ${params.departmentName}`,
      `Supervisor: ${params.supervisorName}`,
      `Date: ${formatDateDDMMYYYY(params.businessDate)}`,
      '',
      `Total Staff Present: ${params.present}`,
      '',
      `Stock Inwarded: ${params.inward ?? 'Not Submitted'}`,
      params.piecesOpened === null && params.cartonsOpened ? `Cartons Opened: ${params.cartonsOpened}` : `Pieces Opened: ${params.piecesOpened ?? 'Not Submitted'}`,
      `Stock Outwarded: ${params.outward ?? 'Not Submitted'}`,
      '',
      `SOP Completion: ${params.sopPercent}%`,
      '',
      `Pending Tasks: ${params.pendingTasks}`,
      `Overdue Tasks: ${params.overdueTasks}`,
      '',
      `Open Issues: ${params.openIssues}`,
      `Pending Queries: ${params.pendingQueries}`,
    ];
    if (params.includeAttachmentLine) {
      lines.push('', 'Please find the detailed EOD report attached.');
    }
    return lines.join('\n');
  }

  // ------------------------------------------------------------------ Cloud API Dispatch
  private static async dispatchViaCloudApi(params: {
    toPhone: string;
    messageBody: string;
    documentUrl?: string | null;
    filename?: string;
  }): Promise<{ ok: boolean; messageId?: string; failureReason?: string }> {
    const { accessToken, phoneNumberId, apiVersion } = config.whatsapp;
    if (!accessToken || !phoneNumberId) {
      return {
        ok: false,
        failureReason: 'WhatsApp Business Cloud API credentials (WHATSAPP_CLOUD_API_TOKEN / WHATSAPP_PHONE_NUMBER_ID) are not configured in environment variables.',
      };
    }

    const endpoint = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const to = params.toPhone.replace(/^\+/, '');

    try {
      // Send text summary first
      const textRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: { preview_url: false, body: params.messageBody },
        }),
      });
      const textJson = (await textRes.json()) as { messages?: Array<{ id: string }>; error?: { message?: string } };
      if (!textRes.ok) {
        return { ok: false, failureReason: textJson.error?.message ?? `WhatsApp Cloud API HTTP ${textRes.status}` };
      }

      const messageId = textJson.messages?.[0]?.id;

      // Optionally send PDF document if public URL is provided
      if (params.documentUrl) {
        await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to,
            type: 'document',
            document: {
              link: params.documentUrl,
              filename: params.filename ?? 'BSC-EOD-Report.pdf',
            },
          }),
        });
      }

      return { ok: true, messageId };
    } catch (err) {
      return { ok: false, failureReason: (err as Error).message || 'Network error calling WhatsApp Cloud API.' };
    }
  }

  // ------------------------------------------------------------------ Share Consolidated / Department EOD
  static async shareConsolidated(
    user: AuthUser,
    input: {
      businessDate?: string;
      locationId: number;
      shareMode: 'pdf_and_summary' | 'summary_only';
      recipientIds?: number[];
      forceResend?: boolean;
    },
    ip?: string,
  ) {
    assertShareAuthorized(user);
    await assertLocationAccess(user, input.locationId);
    const businessDate = input.businessDate ?? today();

    const dash = await ConsolidatedEodService.getDashboard(user, { date: businessDate, locationId: input.locationId });
    const loc = dash.authorizedLocations.find((l) => l.id === input.locationId);
    if (!loc) throw ApiError.notFound('Store location not found.');

    const recipients = await this.resolveRecipients(input.locationId, input.recipientIds);
    const submittedCount = dash.departments.filter((d) => d.eodStatus !== 'not_submitted' && d.eodStatus !== 'draft').length;

    const messageBody = this.formatConsolidatedMessage({
      storeName: loc.name,
      businessDate,
      submittedDepts: submittedCount,
      totalDepts: dash.storeSummary.totalDepartments,
      totalPresent: dash.storeSummary.totalPresent,
      totalHalf: dash.storeSummary.totalHalf,
      stockInward: dash.storeSummary.totalStockInward,
      piecesOpened: dash.storeSummary.totalPiecesOpened,
      stockOutward: dash.storeSummary.totalOutwardStock,
      sopCompletion: dash.storeSummary.averageSopCompletion,
      pendingTasks: dash.storeSummary.pendingTasks,
      overdueTasks: dash.storeSummary.overdueTasks,
      openIssues: dash.storeSummary.totalOpenIssues,
      pendingQueries: dash.storeSummary.totalUnresolvedQueries,
      includeAttachmentLine: input.shareMode === 'pdf_and_summary',
    });

    return this.sendToRecipients({
      user,
      reportType: 'consolidated_eod',
      shareMode: input.shareMode,
      reportId: null,
      businessDate,
      locationId: input.locationId,
      messageBody,
      recipients,
      forceResend: input.forceResend,
      ip,
    });
  }

  static async shareDepartment(
    user: AuthUser,
    input: {
      eodId: number;
      shareMode: 'pdf_and_summary' | 'summary_only';
      recipientIds?: number[];
      forceResend?: boolean;
    },
    ip?: string,
  ) {
    assertShareAuthorized(user);
    const eod = await queryOne<Record<string, unknown>>(
      `SELECT e.*, DATE_FORMAT(e.business_date, '%Y-%m-%d') AS bdate
       FROM department_eod_reports e WHERE e.id = ?`,
      [input.eodId],
    );
    if (!eod) throw ApiError.notFound('Department EOD report not found.');
    await assertLocationAccess(user, Number(eod.location_id));

    if (!['submitted', 'under_review', 'approved'].includes(String(eod.status))) {
      throw ApiError.badRequest('Only submitted or approved EOD reports can be shared via WhatsApp.');
    }

    const snap = JSON.parse(String(eod.snapshot_json));
    const recipients = await this.resolveRecipients(Number(eod.location_id), input.recipientIds);

    const messageBody = this.formatDepartmentMessage({
      storeName: snap.departmentInfo.storeName,
      departmentName: snap.departmentInfo.departmentName,
      supervisorName: snap.departmentInfo.supervisorName,
      businessDate: String(eod.bdate),
      present: snap.attendance.present,
      inward: snap.stock.inwardQty,
      piecesOpened: snap.stock.piecesOpened ?? null,
      cartonsOpened: snap.stock.cartonsOpened,
      outward: snap.stock.outwardQty,
      sopPercent: snap.sop.completionPercent,
      pendingTasks: snap.tasks.pending,
      overdueTasks: snap.tasks.overdue,
      openIssues: snap.issues.openIssues,
      pendingQueries: snap.queries.pendingQueries,
      includeAttachmentLine: input.shareMode === 'pdf_and_summary',
    });

    return this.sendToRecipients({
      user,
      reportType: 'department_eod',
      shareMode: input.shareMode,
      reportId: Number(eod.id),
      businessDate: String(eod.bdate),
      locationId: Number(eod.location_id),
      messageBody,
      recipients,
      forceResend: input.forceResend,
      ip,
    });
  }

  private static async resolveRecipients(locationId: number, recipientIds?: number[]) {
    const all = await query<{ id: number; recipient_name: string; phone_number: string }>(
      `SELECT id, recipient_name, phone_number FROM whatsapp_eod_recipients
       WHERE is_active = 1 AND (location_id IS NULL OR location_id = ?)`,
      [locationId],
    );
    const filtered = recipientIds?.length ? all.filter((r) => recipientIds.includes(Number(r.id))) : all;
    if (filtered.length === 0) {
      throw ApiError.badRequest('No active WhatsApp recipients configured for this store.');
    }
    return filtered;
  }

  private static async sendToRecipients(params: {
    user: AuthUser;
    reportType: 'department_eod' | 'consolidated_eod';
    shareMode: 'pdf_and_summary' | 'summary_only';
    reportId: number | null;
    businessDate: string;
    locationId: number;
    messageBody: string;
    recipients: Array<{ id: number; recipient_name: string; phone_number: string }>;
    forceResend?: boolean;
    ip?: string;
  }) {
    const results: Array<{ deliveryId: number; recipientName: string; phoneNumber: string; status: string; failureReason: string | null }> = [];

    for (const rec of params.recipients) {
      const baseKey = `${params.reportType}:${params.reportId ?? params.locationId}:${params.businessDate}:${rec.phone_number}`;
      const dedupeKey = params.forceResend ? `${baseKey}:${Date.now()}` : baseKey;

      const existing = await queryOne<{ id: number }>('SELECT id FROM whatsapp_eod_deliveries WHERE dedupe_key = ?', [dedupeKey]);
      if (existing) {
        throw ApiError.conflict(`Duplicate send prevented for ${rec.recipient_name} (${rec.phone_number}). Use Retry or Force Resend if intentional.`);
      }

      const token = params.shareMode === 'pdf_and_summary' ? crypto.randomBytes(24).toString('hex') : null;
      const docUrl = token ? `${config.backendUrl}/api/whatsapp-eod/secure-pdf/${token}` : null;

      const dispatch = await this.dispatchViaCloudApi({
        toPhone: rec.phone_number,
        messageBody: params.messageBody,
        documentUrl: docUrl,
        filename: `BSC-EOD-${params.businessDate}.pdf`,
      });

      const status = dispatch.ok ? 'sent' : 'failed';
      const ins = await execute(
        `INSERT INTO whatsapp_eod_deliveries
         (report_type, share_mode, report_id, business_date, location_id, recipient_id, phone_number, recipient_name,
          dedupe_key, provider_message_id, message_body, secure_pdf_token, token_expires_at, status, failure_reason, sent_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(3), INTERVAL 24 HOUR), ?, ?, ?)`,
        [
          params.reportType,
          params.shareMode,
          params.reportId,
          params.businessDate,
          params.locationId,
          rec.id,
          rec.phone_number,
          rec.recipient_name,
          dedupeKey,
          dispatch.messageId ?? null,
          params.messageBody,
          token,
          status,
          dispatch.failureReason ?? null,
          params.user.id,
        ],
      );

      results.push({
        deliveryId: ins.insertId,
        recipientName: rec.recipient_name,
        phoneNumber: rec.phone_number,
        status,
        failureReason: dispatch.failureReason ?? null,
      });
    }

    await recordAudit({
      actorId: params.user.id,
      action: 'whatsapp_eod.shared',
      entityType: params.reportType,
      entityId: params.reportId ?? params.locationId,
      after: { count: results.length, statuses: results.map((r) => r.status) },
      ip: params.ip,
    });

    return { results, messagePreview: params.messageBody };
  }

  static async listDeliveries(user: AuthUser, filters: { locationId?: number; businessDate?: string } = {}) {
    assertShareAuthorized(user);
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    const allowedLocs = await allowedLocationIds(user);

    const clauses: string[] = ['1 = 1'];
    const params: unknown[] = [];

    if (filters.locationId) {
      clauses.push('d.location_id = ?');
      params.push(filters.locationId);
    } else if (allowedLocs !== null) {
      if (allowedLocs.length === 0) return [];
      clauses.push(`d.location_id IN (${allowedLocs.map(() => '?').join(',')})`);
      params.push(...allowedLocs);
    }
    if (filters.businessDate) {
      clauses.push('d.business_date = ?');
      params.push(filters.businessDate);
    }

    const rows = await query<Record<string, unknown>>(
      `SELECT d.*, DATE_FORMAT(d.business_date, '%Y-%m-%d') AS bdate, l.name AS location_name, sb.full_name AS sent_by_name
       FROM whatsapp_eod_deliveries d
       JOIN locations l ON l.id = d.location_id
       JOIN employees sb ON sb.id = d.sent_by
       WHERE ${clauses.join(' AND ')}
       ORDER BY d.created_at DESC
       LIMIT 150`,
      params,
    );

    return rows.map((r) => ({
      id: Number(r.id),
      reportType: String(r.report_type),
      shareMode: String(r.share_mode),
      reportId: r.report_id ? Number(r.report_id) : null,
      businessDate: String(r.bdate),
      locationId: Number(r.location_id),
      locationName: String(r.location_name),
      recipientName: String(r.recipient_name),
      phoneNumber: String(r.phone_number),
      providerMessageId: r.provider_message_id ? String(r.provider_message_id) : null,
      status: String(r.status),
      failureReason: r.failure_reason ? String(r.failure_reason) : null,
      retryCount: Number(r.retry_count ?? 0),
      sentByName: String(r.sent_by_name),
      sentAt: String(r.sent_at),
      securePdfToken: r.secure_pdf_token ? String(r.secure_pdf_token) : null,
    }));
  }

  static async retryDelivery(user: AuthUser, deliveryId: number, ip?: string) {
    assertShareAuthorized(user);
    const d = await queryOne<Record<string, unknown>>('SELECT * FROM whatsapp_eod_deliveries WHERE id = ?', [deliveryId]);
    if (!d) throw ApiError.notFound('Delivery record not found.');
    await assertLocationAccess(user, Number(d.location_id));

    const docUrl = d.secure_pdf_token ? `${config.backendUrl}/api/whatsapp-eod/secure-pdf/${d.secure_pdf_token}` : null;
    const dispatch = await this.dispatchViaCloudApi({
      toPhone: String(d.phone_number),
      messageBody: String(d.message_body),
      documentUrl: docUrl,
    });

    const nextRetry = Number(d.retry_count ?? 0) + 1;
    const nextStatus = dispatch.ok ? 'sent' : 'failed';

    await execute(
      `UPDATE whatsapp_eod_deliveries
       SET status = ?, provider_message_id = COALESCE(?, provider_message_id),
           failure_reason = ?, retry_count = ?, last_retry_at = NOW(3)
       WHERE id = ?`,
      [nextStatus, dispatch.messageId ?? null, dispatch.failureReason ?? null, nextRetry, deliveryId],
    );

    await execute(
      `INSERT INTO whatsapp_eod_retry_logs (delivery_id, attempt_no, status, provider_message_id, failure_reason, retried_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [deliveryId, nextRetry, nextStatus, dispatch.messageId ?? null, dispatch.failureReason ?? null, user.id],
    );

    await recordAudit({
      actorId: user.id,
      action: 'whatsapp_eod.retried',
      entityType: 'whatsapp_eod_delivery',
      entityId: deliveryId,
      after: { attemptNo: nextRetry, status: nextStatus },
      ip,
    });
    return { status: nextStatus, failureReason: dispatch.failureReason ?? null, retryCount: nextRetry };
  }

  static async getSecurePdf(token: string): Promise<Buffer> {
    const d = await queryOne<Record<string, unknown>>(
      `SELECT d.*, DATE_FORMAT(d.business_date, '%Y-%m-%d') AS bdate
       FROM whatsapp_eod_deliveries d
       WHERE d.secure_pdf_token = ? AND (d.token_expires_at IS NULL OR d.token_expires_at > NOW(3))`,
      [token],
    );
    if (!d) throw ApiError.notFound('Secure PDF link is invalid or expired.');

    const actor = {
      id: Number(d.sent_by),
      employeeCode: 'SYSTEM',
      fullName: 'WhatsApp EOD Delivery',
      email: 'system@bsctextiles.in',
      roleId: 1,
      roleSlug: 'super_admin',
      roleName: 'Super Admin',
      roleLevel: 100,
      departmentId: null,
      locationId: Number(d.location_id),
      permissions: ['*'],
    } as unknown as AuthUser;

    if (d.report_type === 'department_eod' && d.report_id) {
      return DepartmentEodService.exportPdf(actor, Number(d.report_id));
    }
    return ConsolidatedEodService.exportConsolidatedPdf(actor, {
      date: String(d.bdate),
      locationId: Number(d.location_id),
    });
  }
}
