import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { addDays, localDate, toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertLocationAccess } from '../lib/scope.js';
import { getIO } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { FileService } from './FileService.js';

export type BillStatus =
  | 'pending'
  | 'partially_paid'
  | 'fully_paid'
  | 'overdue'
  | 'cancelled'
  | 'refunded';

export type PaymentMethod = 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'other';

export type AttachmentType =
  | 'bill_image'
  | 'scanned_invoice'
  | 'payment_receipt'
  | 'upi_screenshot'
  | 'bank_proof'
  | 'cheque_image'
  | 'document';

export interface LineItemInput {
  description: string;
  quantity: number;
  unitPrice: number;
  discountAmount?: number;
  taxRate?: number;
}

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function hasBillingPerm(user: AuthUser, perm: string): boolean {
  if (user.roleSlug === 'super_admin' || user.roleSlug === 'admin' || (user.roleLevel ?? 0) >= 80) return true;
  if (user.permissions.includes('*') || user.permissions.includes(perm)) return true;
  if (perm === 'billing.view' && (user.biller || user.roleSlug === 'billing_supervisor' || user.roleSlug === 'store_manager')) {
    return true;
  }
  return false;
}

function assertBillingPerm(user: AuthUser, perm: string, message?: string): void {
  if (!hasBillingPerm(user, perm)) {
    throw ApiError.forbidden(message ?? `Missing required permission: ${perm}`);
  }
}

/** What one person sees of the bills. */
interface BillScope {
  locations: number[] | null;
  /** A head who is not a biller: the bills of their own sections, and every pending bill of the store. */
  own: { departments: number[]; userId: number } | null;
}

async function ownDepartments(user: AuthUser): Promise<number[]> {
  const rows = await query<{ id: number | null }>(
    `SELECT COALESCE(sa.department_id, s.department_id) AS id
     FROM supervisor_assignments sa LEFT JOIN mall_sections s ON s.id = sa.section_id
     WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department', 'section')`,
    [user.id],
  );
  const ids = new Set(rows.filter((r) => r.id).map((r) => Number(r.id)));
  if (ids.size === 0 && user.departmentId) ids.add(Number(user.departmentId));
  return [...ids];
}

const ownSectionsOnly = (user: AuthUser): boolean => Boolean(user.headView && !user.biller);

async function billScope(user: AuthUser): Promise<BillScope> {
  return {
    locations: await allowedLocationIds(user),
    own: ownSectionsOnly(user) ? { departments: await ownDepartments(user), userId: user.id } : null,
  };
}

/** Refuses a bill of another store, and for a head a settled bill of another section. */
async function assertBillAccess(user: AuthUser, bill: Record<string, unknown>): Promise<void> {
  await assertLocationAccess(user, Number(bill.location_id));
  if (!ownSectionsOnly(user) || Number(bill.pending_amount) > 0 || [bill.created_by, bill.updated_by].some((id) => Number(id) === user.id)) return;
  if (!(await ownDepartments(user)).includes(Number(bill.department_id))) throw ApiError.forbidden('This bill belongs to another section.');
}

/** The section of a bill must be one of its store. */
async function assertSection(locationId: number, departmentId: number | null | undefined): Promise<void> {
  if (!departmentId) return;
  const found = await queryOne('SELECT id FROM departments WHERE id = ? AND (location_id = ? OR location_id IS NULL)', [departmentId, locationId]);
  if (!found) throw ApiError.badRequest('Choose a section of this store.');
}

function computeLineItems(items: LineItemInput[], billDiscount = 0, billTaxRate = 0) {
  if (!items.length) throw ApiError.badRequest('At least one product or service line item is required.');
  let subtotal = 0;
  let itemDiscountTotal = 0;
  let itemTaxTotal = 0;

  const computed = items.map((item, idx) => {
    const qty = round2(item.quantity);
    const price = round2(item.unitPrice);
    if (qty <= 0) throw ApiError.badRequest(`Line item #${idx + 1}: quantity must be greater than 0.`);
    if (price < 0) throw ApiError.badRequest(`Line item #${idx + 1}: unit price cannot be negative.`);

    const gross = round2(qty * price);
    const disc = round2(Math.min(gross, Math.max(0, item.discountAmount ?? 0)));
    const net = round2(gross - disc);
    const rate = round2(Math.max(0, item.taxRate ?? 0));
    const tax = round2((net * rate) / 100);
    const lineTotal = round2(net + tax);

    subtotal = round2(subtotal + gross);
    itemDiscountTotal = round2(itemDiscountTotal + disc);
    itemTaxTotal = round2(itemTaxTotal + tax);

    return {
      itemOrder: idx + 1,
      description: item.description.trim(),
      quantity: qty,
      unitPrice: price,
      discountAmount: disc,
      taxRate: rate,
      taxAmount: tax,
      lineTotal,
    };
  });

  const extraDiscount = round2(Math.max(0, billDiscount));
  const totalDiscount = round2(Math.min(subtotal, itemDiscountTotal + extraDiscount));
  const taxableBase = round2(Math.max(0, subtotal - totalDiscount));
  const extraTaxRate = round2(Math.max(0, billTaxRate));
  const extraTax = itemTaxTotal > 0 ? 0 : round2((taxableBase * extraTaxRate) / 100);
  const taxAmount = round2(itemTaxTotal + extraTax);
  const grandTotal = round2(Math.max(0, subtotal - totalDiscount + taxAmount));

  return {
    computed,
    subtotal,
    discountAmount: totalDiscount,
    taxRate: extraTaxRate,
    taxAmount,
    grandTotal,
  };
}

function resolveBillStatus(grandTotal: number, paidAmount: number, dueDate: string, currentStatus?: string): BillStatus {
  if (currentStatus === 'cancelled') return 'cancelled';
  if (currentStatus === 'refunded') return 'refunded';
  const pending = round2(Math.max(0, grandTotal - paidAmount));
  if (pending <= 0 && grandTotal > 0) return 'fully_paid';
  if (pending <= 0 && grandTotal === 0) return 'fully_paid';
  if (dueDate && dueDate < today()) return 'overdue';
  if (paidAmount > 0) return 'partially_paid';
  return 'pending';
}

const TIMESTAMPS = ['createdAt', 'updatedAt', 'paymentDate', 'lastPaymentDate', 'verifiedAt', 'cancelledAt'];
/** The database returns UTC without a zone, which a browser takes for its own time. */
function withIsoTimes(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const key of TIMESTAMPS) if (out[key]) out[key] = toIso(out[key] as string);
  return out;
}

/** A file can be put on a bill only by somebody who may open it. */
async function assertFilesReadable(user: AuthUser, items: { fileId: number }[] = []): Promise<void> {
  for (const item of items) await FileService.getForUser(item.fileId, user);
}

async function syncOverdueBills(): Promise<void> {
  await execute(
    `UPDATE bills
     SET status = 'overdue'
     WHERE due_date < ?
       AND pending_amount > 0
       AND status IN ('pending', 'partially_paid')`,
    [today()],
  );
}

async function generateBillNumber(conn: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> }, locationId: number, billDate: string): Promise<string> {
  const [locRows] = (await conn.query('SELECT code FROM locations WHERE id = ?', [locationId])) as [Array<{ code: string }>, unknown];
  const locCode = (locRows[0]?.code ?? 'BSC').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 6);
  const datePart = billDate.replace(/-/g, '');
  const prefix = `BSC-${locCode}-${datePart}-`;
  const [existing] = (await conn.query(
    'SELECT bill_number FROM bills WHERE bill_number LIKE ? ORDER BY id DESC LIMIT 1',
    [`${prefix}%`],
  )) as [Array<{ bill_number: string }>, unknown];
  let seq = 1;
  if (existing[0]?.bill_number) {
    const tail = Number(existing[0].bill_number.slice(prefix.length));
    if (Number.isFinite(tail) && tail >= 1) seq = tail + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

async function generatePaymentNumber(conn: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> }, paymentDate: string): Promise<string> {
  const datePart = paymentDate.slice(0, 10).replace(/-/g, '');
  const prefix = `PAY-${datePart}-`;
  const [existing] = (await conn.query(
    'SELECT payment_number FROM bill_payments WHERE payment_number LIKE ? ORDER BY id DESC LIMIT 1',
    [`${prefix}%`],
  )) as [Array<{ payment_number: string }>, unknown];
  let seq = 1;
  if (existing[0]?.payment_number) {
    const tail = Number(existing[0].payment_number.slice(prefix.length));
    if (Number.isFinite(tail) && tail >= 1) seq = tail + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function emitBillingUpdate(billId: number, locationId: number, action: string) {
  try {
    getIO()?.emit('billing:updated', { billId, locationId, action });
  } catch {
    // Non-fatal if socket server is not initialized (e.g. in unit tests)
  }
}

async function notifyStoreManagers(locationId: number, actorId: number, title: string, body: string, linkUrl: string) {
  try {
    const managers = await query<{ id: number }>(
      `SELECT DISTINCT e.id
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       WHERE e.status = 'active' AND e.id <> ?
         AND (e.location_id = ? OR r.slug IN ('super_admin', 'admin'))
         AND r.slug IN ('super_admin', 'admin', 'store_manager', 'billing_supervisor')
       LIMIT 25`,
      [actorId, locationId],
    );
    for (const m of managers) {
      await execute(
        `INSERT INTO notifications (employee_id, kind, title, body, link_url)
         VALUES (?, 'billing', ?, ?, ?)`,
        [m.id, title.slice(0, 180), body.slice(0, 500), linkUrl],
      ).catch(() => undefined);
    }
  } catch {
    // Non-fatal
  }
}

export function resolveDateRange(preset?: string, from?: string, to?: string): { dateFrom?: string; dateTo?: string } {
  const day = today();
  if (preset === 'today') return { dateFrom: day, dateTo: day };
  if (preset === 'yesterday') return { dateFrom: addDays(day, -1), dateTo: addDays(day, -1) };
  if (preset === '7d') return { dateFrom: addDays(day, -6), dateTo: day };
  if (preset === '30d') return { dateFrom: addDays(day, -29), dateTo: day };
  if (from || to) return { dateFrom: from || undefined, dateTo: to || undefined };
  return {};
}

function buildBillWhere(
  scope: BillScope,
  filters: {
    mode?: 'all' | 'pending';
    locationId?: number;
    departmentId?: number;
    status?: string;
    search?: string;
    employeeId?: number;
    dateFrom?: string;
    dateTo?: string;
    dueFrom?: string;
    dueTo?: string;
    dueOnly?: string;
    minOutstanding?: number;
    maxOutstanding?: number;
  },
) {
  const where: string[] = ['1=1'];
  const params: unknown[] = [];
  const allowedLocs = scope.locations;

  if (scope.own && filters.mode !== 'pending') {
    where.push(`(b.created_by = ?${scope.own.departments.length ? ' OR b.department_id IN (?)' : ''})`);
    params.push(scope.own.userId, ...(scope.own.departments.length ? [scope.own.departments] : []));
  }
  if (filters.departmentId) {
    where.push('b.department_id = ?');
    params.push(filters.departmentId);
  }
  if (allowedLocs !== null) {
    if (allowedLocs.length === 0) {
      where.push('1=0');
    } else {
      where.push(`b.location_id IN (${allowedLocs.map(() => '?').join(',')})`);
      params.push(...allowedLocs);
    }
  }
  if (filters.locationId) {
    where.push('b.location_id = ?');
    params.push(filters.locationId);
  }
  if (filters.mode === 'pending') {
    where.push("b.status IN ('pending', 'partially_paid', 'overdue') AND b.pending_amount > 0");
  }
  if (filters.status) {
    where.push('b.status = ?');
    params.push(filters.status);
  }
  if (filters.employeeId) {
    where.push('b.employee_id = ?');
    params.push(filters.employeeId);
  }
  if (filters.dateFrom) {
    where.push('b.bill_date >= ?');
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    where.push('b.bill_date <= ?');
    params.push(filters.dateTo);
  }
  if (filters.dueFrom) {
    where.push('b.due_date >= ?');
    params.push(filters.dueFrom);
  }
  if (filters.dueTo) {
    where.push('b.due_date <= ?');
    params.push(filters.dueTo);
  }
  if (filters.dueOnly === 'today') {
    where.push(`b.due_date = '${today()}' AND b.pending_amount > 0 AND b.status NOT IN ('cancelled', 'refunded')`);
  } else if (filters.dueOnly === 'overdue') {
    where.push(`(b.status = 'overdue' OR (b.due_date < '${today()}' AND b.pending_amount > 0 AND b.status NOT IN ('cancelled', 'refunded')))`);
  } else if (filters.dueOnly === 'upcoming') {
    where.push(`b.due_date > '${today()}' AND b.pending_amount > 0 AND b.status NOT IN ('cancelled', 'refunded')`);
  }
  if (filters.minOutstanding !== undefined && Number.isFinite(filters.minOutstanding)) {
    where.push('b.pending_amount >= ?');
    params.push(filters.minOutstanding);
  }
  if (filters.maxOutstanding !== undefined && Number.isFinite(filters.maxOutstanding)) {
    where.push('b.pending_amount <= ?');
    params.push(filters.maxOutstanding);
  }
  if (filters.search?.trim()) {
    const q = `%${filters.search.trim()}%`;
    where.push('(b.bill_number LIKE ? OR b.customer_name LIKE ? OR b.customer_phone LIKE ? OR COALESCE(b.notes, \'\') LIKE ?)');
    params.push(q, q, q, q);
  }

  return { whereSql: where.join(' AND '), params };
}

/** More than this in one file is refused rather than cut off. */
const EXPORT_MAX = 10000;

export class BillingService {
  /** Photos and receipts of a bill open for everybody who may open the bill. */
  static async mayReadFile(user: AuthUser, fileId: number): Promise<boolean> {
    if (!hasBillingPerm(user, 'billing.view')) return false;
    const bills = await query<Record<string, unknown>>(
      'SELECT DISTINCT b.location_id, b.department_id, b.created_by, b.pending_amount FROM bill_attachments ba JOIN bills b ON b.id = ba.bill_id WHERE ba.file_id = ?',
      [fileId],
    ).catch((error: { code?: string }) => {
      // The bills are added when the server starts; until then no file belongs to one.
      if (error?.code === 'ER_NO_SUCH_TABLE') return [];
      throw error;
    });
    for (const bill of bills) {
      if (await assertBillAccess(user, bill).then(() => true, () => false)) return true;
    }
    return false;
  }

  static async getDashboard(
    user: AuthUser,
    filters: { locationId?: number; departmentId?: number; preset?: string; from?: string; to?: string },
  ) {
    await syncOverdueBills();

    const allowedLocs = await billScope(user);
    // Everybody sees the pending bills of their store; the takings are for the people who work with bills.
    const full = hasBillingPerm(user, 'billing.view');
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);

    const { dateFrom, dateTo } = resolveDateRange(filters.preset, filters.from, filters.to);
    const { whereSql, params } = buildBillWhere(allowedLocs, {
      locationId: filters.locationId,
      departmentId: filters.departmentId,
      dateFrom,
      dateTo,
    });

    const summary = !full ? null : await queryOne<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS totalBills,
         COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.grand_total ELSE 0 END), 0) AS totalAmount,
         COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.paid_amount ELSE 0 END), 0) AS receivedAmount,
         COALESCE(SUM(CASE WHEN b.status IN ('pending', 'partially_paid', 'overdue') THEN b.pending_amount ELSE 0 END), 0) AS pendingAmount,
         SUM(CASE WHEN b.status = 'pending' THEN 1 ELSE 0 END) AS pendingCount,
         SUM(CASE WHEN b.status = 'partially_paid' THEN 1 ELSE 0 END) AS partiallyPaidCount,
         SUM(CASE WHEN b.status = 'fully_paid' THEN 1 ELSE 0 END) AS fullyPaidCount,
         SUM(CASE WHEN b.status = 'overdue' THEN 1 ELSE 0 END) AS overdueCount,
         SUM(CASE WHEN b.due_date = '${today()}' AND b.pending_amount > 0 AND b.status NOT IN ('cancelled','refunded') THEN 1 ELSE 0 END) AS dueTodayCount,
         SUM(CASE WHEN b.due_date > '${today()}' AND b.pending_amount > 0 AND b.status NOT IN ('cancelled','refunded') THEN 1 ELSE 0 END) AS upcomingDueCount,
         SUM(CASE WHEN b.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelledCount,
         SUM(CASE WHEN b.status = 'refunded' THEN 1 ELSE 0 END) AS refundedCount
       FROM bills b
       WHERE ${whereSql}`,
      params,
    );

    const pendingLoc = buildBillWhere(allowedLocs, {
      mode: 'pending',
      locationId: filters.locationId,
      departmentId: filters.departmentId,
    });
    const pendingTotals = await queryOne<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS totalPendingBills,
         COALESCE(SUM(b.pending_amount), 0) AS totalOutstandingAmount,
         SUM(CASE WHEN b.status = 'partially_paid' THEN 1 ELSE 0 END) AS partiallyPaidPendingCount,
         SUM(CASE WHEN b.status = 'overdue' THEN 1 ELSE 0 END) AS overduePendingCount,
         SUM(CASE WHEN b.due_date = '${today()}' THEN 1 ELSE 0 END) AS dueTodayPendingCount,
         SUM(CASE WHEN b.due_date > '${today()}' THEN 1 ELSE 0 END) AS upcomingDuePendingCount
       FROM bills b
       WHERE ${pendingLoc.whereSql}`,
      pendingLoc.params,
    );

    const recentBills = !full ? [] : await query<Record<string, unknown>>(
      `SELECT b.id, b.bill_number AS billNumber, b.bill_date AS billDate, b.due_date AS dueDate,
              b.customer_name AS customerName, b.customer_phone AS customerPhone,
              b.grand_total AS grandTotal, b.paid_amount AS paidAmount, b.pending_amount AS pendingAmount,
              b.status, b.updated_at AS updatedAt,
              l.code AS locationCode, l.name AS locationName,
              e.full_name AS employeeName
       FROM bills b
       JOIN locations l ON l.id = b.location_id
       LEFT JOIN employees e ON e.id = b.employee_id
       WHERE ${whereSql}
       ORDER BY b.updated_at DESC
       LIMIT 8`,
      params,
    );

    const payWhere = buildBillWhere(allowedLocs, { locationId: filters.locationId, departmentId: filters.departmentId });
    const recentPayments = !full ? [] : await query<Record<string, unknown>>(
      `SELECT p.id, p.payment_number AS paymentNumber, p.bill_id AS billId,
              b.bill_number AS billNumber, b.customer_name AS customerName,
              p.amount, p.payment_date AS paymentDate, p.payment_method AS paymentMethod,
              p.reference_number AS referenceNumber, p.verification_status AS verificationStatus,
              l.code AS locationCode, rec.full_name AS recordedByName
       FROM bill_payments p
       JOIN bills b ON b.id = p.bill_id
       JOIN locations l ON l.id = b.location_id
       LEFT JOIN employees rec ON rec.id = p.recorded_by
       WHERE ${payWhere.whereSql}
       ORDER BY p.payment_date DESC, p.id DESC
       LIMIT 10`,
      payWhere.params,
    );

    return {
      summary: !full ? null : {
        totalBills: Number(summary?.totalBills ?? 0),
        totalAmount: Number(summary?.totalAmount ?? 0),
        receivedAmount: Number(summary?.receivedAmount ?? 0),
        pendingAmount: Number(summary?.pendingAmount ?? 0),
        pendingCount: Number(summary?.pendingCount ?? 0),
        partiallyPaidCount: Number(summary?.partiallyPaidCount ?? 0),
        fullyPaidCount: Number(summary?.fullyPaidCount ?? 0),
        overdueCount: Number(summary?.overdueCount ?? 0),
        dueTodayCount: Number(summary?.dueTodayCount ?? 0),
        upcomingDueCount: Number(summary?.upcomingDueCount ?? 0),
        cancelledCount: Number(summary?.cancelledCount ?? 0),
        refundedCount: Number(summary?.refundedCount ?? 0),
      },
      pendingSummary: {
        totalPendingBills: Number(pendingTotals?.totalPendingBills ?? 0),
        totalOutstandingAmount: Number(pendingTotals?.totalOutstandingAmount ?? 0),
        partiallyPaidCount: Number(pendingTotals?.partiallyPaidPendingCount ?? 0),
        overdueCount: Number(pendingTotals?.overduePendingCount ?? 0),
        dueTodayCount: Number(pendingTotals?.dueTodayPendingCount ?? 0),
        upcomingDueCount: Number(pendingTotals?.upcomingDuePendingCount ?? 0),
      },
      recentBills: recentBills.map(withIsoTimes),
      recentPayments: recentPayments.map(withIsoTimes),
      permissions: {
        canView: full,
        canCreate: hasBillingPerm(user, 'billing.create'),
        canEdit: hasBillingPerm(user, 'billing.edit'),
        canPay: hasBillingPerm(user, 'billing.pay'),
        canVerify: hasBillingPerm(user, 'billing.verify'),
        canCancel: hasBillingPerm(user, 'billing.cancel'),
        canRefund: hasBillingPerm(user, 'billing.refund'),
        canExport: hasBillingPerm(user, 'billing.export'),
        canDeleteAttachment: hasBillingPerm(user, 'billing.attachments.delete'),
      },
    };
  }

  /** The stores and sections a person may choose on the billing pages, and their own section. */
  static async getOptions(user: AuthUser) {
    const scope = await billScope(user);
    const none = scope.locations !== null && scope.locations.length === 0;
    const only = (column: string) => (scope.locations === null ? '' : ` AND ${column} IN (?)`);
    const params = scope.locations === null ? [] : [scope.locations];
    const full = hasBillingPerm(user, 'billing.view');
    const [locations, sections, employees] = none ? [[], [], []] : await Promise.all([
      query<Record<string, unknown>>(`SELECT l.id, l.code, l.name FROM locations l WHERE l.is_active = 1 AND l.code <> 'ALL'${only('l.id')} ORDER BY l.name`, params),
      query<Record<string, unknown>>(
        `SELECT d.id, d.name, d.location_id AS locationId FROM departments d WHERE d.is_active = 1 AND d.location_id IS NOT NULL${only('d.location_id')} ORDER BY d.name`, params),
      // Who works with the bills of a store may put down anybody of the store; the others filter by who wrote a bill.
      full && !scope.own ? query<Record<string, unknown>>(
        `SELECT e.id, e.employee_code AS employeeCode, e.full_name AS fullName FROM employees e WHERE e.status = 'active'${only('e.location_id')} ORDER BY e.full_name`, params) : query<Record<string, unknown>>(
        `SELECT DISTINCT e.id, e.employee_code AS employeeCode, e.full_name AS fullName FROM bills b JOIN employees e ON e.id = b.employee_id
         WHERE 1 = 1${only('b.location_id')} ORDER BY e.full_name`, params),
    ]);
    const own = scope.own?.departments ?? [];
    return {
      locations,
      sections,
      employees,
      // A head writes bills for their own sections only.
      uploadSectionIds: hasBillingPerm(user, 'billing.create') ? (own.length ? own : sections.map((s) => Number(s.id))) : [],
      defaultSectionId: own[0] ?? user.departmentId ?? null,
      canView: full,
    };
  }

  /** Every section of the stores with its bills, also the sections that have none yet. */
  static async getSections(user: AuthUser, filters: { locationId?: number; preset?: string; from?: string; to?: string }) {
    assertBillingPerm(user, 'billing.view');
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    await syncOverdueBills();
    const scope = await billScope(user);
    const { dateFrom, dateTo } = resolveDateRange(filters.preset, filters.from, filters.to);
    const { whereSql, params } = buildBillWhere(scope, { locationId: filters.locationId, dateFrom, dateTo });
    const totals = await query<Record<string, unknown>>(
      `SELECT b.department_id AS departmentId, b.location_id AS locationId, COUNT(*) AS billCount,
              COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.grand_total ELSE 0 END), 0) AS totalAmount,
              COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.paid_amount ELSE 0 END), 0) AS receivedAmount,
              COALESCE(SUM(CASE WHEN b.status IN ('pending','partially_paid','overdue') THEN b.pending_amount ELSE 0 END), 0) AS pendingAmount,
              SUM(CASE WHEN b.status IN ('pending','partially_paid','overdue') AND b.pending_amount > 0 THEN 1 ELSE 0 END) AS pendingCount,
              SUM((SELECT COUNT(*) FROM bill_attachments ba WHERE ba.bill_id = b.id)) AS fileCount
       FROM bills b WHERE ${whereSql} GROUP BY b.department_id, b.location_id`,
      params,
    );
    const options = await this.getOptions(user);
    const codes = new Map(options.locations.map((l) => [Number(l.id), String(l.code)]));
    const line = (departmentId: number | null, name: string, locationId: number) => {
      const t = totals.find((r) => Number(r.departmentId ?? 0) === (departmentId ?? 0) && Number(r.locationId) === locationId);
      return {
        departmentId, name, locationId, locationCode: codes.get(locationId) ?? '',
        canUpload: departmentId !== null && options.uploadSectionIds.includes(departmentId),
        billCount: Number(t?.billCount ?? 0), pendingCount: Number(t?.pendingCount ?? 0), fileCount: Number(t?.fileCount ?? 0),
        totalAmount: Number(t?.totalAmount ?? 0), receivedAmount: Number(t?.receivedAmount ?? 0), pendingAmount: Number(t?.pendingAmount ?? 0),
      };
    };
    const listed = options.sections
      .filter((s) => (!filters.locationId || Number(s.locationId) === filters.locationId) && (!scope.own || scope.own.departments.includes(Number(s.id))))
      .map((s) => line(Number(s.id), String(s.name), Number(s.locationId)));
    // Bills without a section, or of a section that is closed now, are still counted.
    const rest = totals.filter((t) => !listed.some((s) => s.departmentId === Number(t.departmentId ?? 0) && s.locationId === Number(t.locationId)));
    const names = new Map((rest.some((t) => t.departmentId) ? await query<{ id: number; name: string }>('SELECT id, name FROM departments WHERE id IN (?)', [rest.filter((t) => t.departmentId).map((t) => Number(t.departmentId))]) : []).map((d) => [Number(d.id), d.name]));
    return {
      sections: [...listed, ...rest.map((t) => line(t.departmentId ? Number(t.departmentId) : null, t.departmentId ? names.get(Number(t.departmentId)) ?? 'Closed section' : 'No section', Number(t.locationId)))],
    };
  }

  static async listBills(
    user: AuthUser,
    filters: {
      mode?: 'all' | 'pending';
      locationId?: number;
      departmentId?: number;
      status?: string;
      search?: string;
      employeeId?: number;
      dateFrom?: string;
      dateTo?: string;
      dueFrom?: string;
      dueTo?: string;
      dueOnly?: string;
      minOutstanding?: number;
      maxOutstanding?: number;
      sortBy?: string;
      sortDir?: string;
      page?: number;
      pageSize?: number;
    },
    maxPageSize = 100,
  ) {
    const full = hasBillingPerm(user, 'billing.view');
    if (!full && filters.mode !== 'pending') throw ApiError.forbidden('Missing required permission: billing.view');
    await syncOverdueBills();

    const allowedLocs = await billScope(user);
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);

    const { whereSql, params } = buildBillWhere(allowedLocs, filters);
    const page = Math.max(1, Number(filters.page ?? 1));
    const pageSize = Math.min(maxPageSize, Math.max(1, Number(filters.pageSize ?? 25)));
    const offset = (page - 1) * pageSize;

    const sortMap: Record<string, string> = {
      bill_date: 'b.bill_date',
      due_date: 'b.due_date',
      grand_total: 'b.grand_total',
      paid_amount: 'b.paid_amount',
      pending_amount: 'b.pending_amount',
      updated_at: 'b.updated_at',
      bill_number: 'b.bill_number',
      customer_name: 'b.customer_name',
    };
    const sortCol = sortMap[filters.sortBy ?? 'updated_at'] ?? 'b.updated_at';
    const sortDir = filters.sortDir === 'asc' ? 'ASC' : 'DESC';

    const totalRow = await queryOne<{ total: number }>(
      `SELECT COUNT(*) AS total FROM bills b WHERE ${whereSql}`,
      params,
    );
    const items = await query<Record<string, unknown>>(
      `SELECT b.id, b.bill_number AS billNumber, b.bill_date AS billDate, b.due_date AS dueDate,
              b.customer_id AS customerId, b.customer_name AS customerName,
              b.customer_phone AS customerPhone, b.customer_details AS customerDetails,
              b.location_id AS locationId, l.code AS locationCode, l.name AS locationName,
              b.department_id AS departmentId, d.name AS departmentName,
              b.employee_id AS employeeId, e.full_name AS employeeName, e.employee_code AS employeeCode,
              b.subtotal, b.discount_amount AS discountAmount, b.tax_rate AS taxRate,
              b.tax_amount AS taxAmount, b.grand_total AS grandTotal,
              b.paid_amount AS paidAmount, b.pending_amount AS pendingAmount,
              b.status, b.last_payment_date AS lastPaymentDate, b.notes,
              b.created_at AS createdAt, b.updated_at AS updatedAt,
              (SELECT COUNT(*) FROM bill_attachments ba WHERE ba.bill_id = b.id) AS attachmentCount,
              (SELECT COUNT(*) FROM bill_payments bp WHERE bp.bill_id = b.id AND bp.verification_status <> 'reversed') AS paymentCount
       FROM bills b
       JOIN locations l ON l.id = b.location_id
       LEFT JOIN departments d ON d.id = b.department_id
       LEFT JOIN employees e ON e.id = b.employee_id
       WHERE ${whereSql}
       ORDER BY ${sortCol} ${sortDir}, b.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset],
    );

    return {
      // The customer's number and address stay with the people who work with bills.
      items: items.map((row) => (full ? withIsoTimes(row) : { ...withIsoTimes(row), customerPhone: null, customerDetails: null, notes: null })),
      total: Number(totalRow?.total ?? 0),
      page,
      pageSize,
    };
  }

  static async getBillById(user: AuthUser, billId: number) {
    assertBillingPerm(user, 'billing.view');
    await syncOverdueBills();

    const bill = await queryOne<Record<string, unknown>>(
      `SELECT b.id, b.bill_number AS billNumber, b.bill_date AS billDate, b.due_date AS dueDate,
              b.customer_id AS customerId, b.customer_name AS customerName,
              b.customer_phone AS customerPhone, b.customer_details AS customerDetails,
              b.location_id AS locationId, l.code AS locationCode, l.name AS locationName,
              b.department_id AS departmentId, d.name AS departmentName,
              b.employee_id AS employeeId, e.full_name AS employeeName, e.employee_code AS employeeCode,
              b.subtotal, b.discount_amount AS discountAmount, b.tax_rate AS taxRate,
              b.tax_amount AS taxAmount, b.grand_total AS grandTotal,
              b.paid_amount AS paidAmount, b.pending_amount AS pendingAmount,
              b.status, b.last_payment_date AS lastPaymentDate, b.notes,
              b.cancel_reason AS cancelReason, b.cancelled_at AS cancelledAt,
              cb.full_name AS createdByName, ub.full_name AS updatedByName,
              b.created_by AS createdBy, b.updated_by AS updatedBy, b.created_at AS createdAt, b.updated_at AS updatedAt
       FROM bills b
       JOIN locations l ON l.id = b.location_id
       LEFT JOIN departments d ON d.id = b.department_id
       LEFT JOIN employees e ON e.id = b.employee_id
       LEFT JOIN employees cb ON cb.id = b.created_by
       LEFT JOIN employees ub ON ub.id = b.updated_by
       WHERE b.id = ?`,
      [billId],
    );
    if (!bill) throw ApiError.notFound('Bill not found.');
    await assertBillAccess(user, { location_id: bill.locationId, department_id: bill.departmentId, created_by: bill.createdBy, updated_by: bill.updatedBy, pending_amount: bill.pendingAmount });

    const [lineItems, payments, attachments, activityLogs] = await Promise.all([
      query<Record<string, unknown>>(
        `SELECT id, item_order AS itemOrder, description, quantity,
                unit_price AS unitPrice, discount_amount AS discountAmount,
                tax_rate AS taxRate, tax_amount AS taxAmount, line_total AS lineTotal
         FROM bill_line_items
         WHERE bill_id = ?
         ORDER BY item_order ASC, id ASC`,
        [billId],
      ),
      query<Record<string, unknown>>(
        `SELECT p.id, p.payment_number AS paymentNumber, p.amount,
                p.payment_date AS paymentDate, p.payment_method AS paymentMethod,
                p.reference_number AS referenceNumber, p.remarks,
                p.verification_status AS verificationStatus,
                p.recorded_by AS recordedBy, rec.full_name AS recordedByName,
                p.verified_by AS verifiedBy, ver.full_name AS verifiedByName,
                p.verified_at AS verifiedAt, p.created_at AS createdAt
         FROM bill_payments p
         LEFT JOIN employees rec ON rec.id = p.recorded_by
         LEFT JOIN employees ver ON ver.id = p.verified_by
         WHERE p.bill_id = ?
         ORDER BY p.payment_date DESC, p.id DESC`,
        [billId],
      ),
      query<Record<string, unknown>>(
        `SELECT ba.id, ba.bill_id AS billId, ba.payment_id AS paymentId,
                ba.file_id AS fileId, ba.attachment_type AS attachmentType,
                ba.caption, ba.created_at AS createdAt,
                f.original_name AS fileName, f.mime_type AS mimeType, f.size_bytes AS fileSize,
                up.full_name AS uploadedByName
         FROM bill_attachments ba
         JOIN files f ON f.id = ba.file_id
         LEFT JOIN employees up ON up.id = ba.uploaded_by
         WHERE ba.bill_id = ?
         ORDER BY ba.created_at DESC, ba.id DESC`,
        [billId],
      ),
      query<Record<string, unknown>>(
        `SELECT al.id, al.action, al.summary, al.details_json AS details,
                al.created_at AS createdAt, act.full_name AS actorName
         FROM bill_activity_logs al
         LEFT JOIN employees act ON act.id = al.actor_id
         WHERE al.bill_id = ?
         ORDER BY al.created_at DESC, al.id DESC`,
        [billId],
      ),
    ]);

    return {
      bill: withIsoTimes(bill),
      lineItems,
      payments: payments.map(withIsoTimes),
      attachments: attachments.map((a) => ({
        ...withIsoTimes(a),
        url: `/api/files/${a.fileId}`,
        downloadUrl: `/api/files/${a.fileId}?download=1`,
      })),
      activityLogs: activityLogs.map(withIsoTimes),
    };
  }

  static async createBill(
    user: AuthUser,
    input: {
      billNumber?: string;
      customerName: string;
      customerPhone?: string | null;
      customerDetails?: string | null;
      billDate: string;
      dueDate: string;
      locationId: number;
      departmentId?: number | null;
      employeeId?: number | null;
      discountAmount?: number;
      taxRate?: number;
      initialPaidAmount?: number;
      initialPaymentMethod?: PaymentMethod;
      initialPaymentReference?: string | null;
      notes?: string | null;
      lineItems: LineItemInput[];
      attachments?: { fileId: number; attachmentType?: AttachmentType; caption?: string }[];
    },
    ip?: string,
  ) {
    assertBillingPerm(user, 'billing.create');
    await assertLocationAccess(user, input.locationId);
    await assertSection(input.locationId, input.departmentId);
    if (ownSectionsOnly(user)) {
      const own = await ownDepartments(user);
      if (own.length && (!input.departmentId || !own.includes(input.departmentId))) throw ApiError.badRequest('Choose your own section.');
    }
    await assertFilesReadable(user, input.attachments);

    const calc = computeLineItems(input.lineItems, input.discountAmount ?? 0, input.taxRate ?? 0);
    const initialPaid = round2(Math.max(0, input.initialPaidAmount ?? 0));
    if (initialPaid > calc.grandTotal) {
      throw ApiError.badRequest('Initial paid amount cannot exceed the bill grand total.');
    }

    const pendingAmount = round2(calc.grandTotal - initialPaid);
    const status = resolveBillStatus(calc.grandTotal, initialPaid, input.dueDate);
    const operatorId = input.employeeId ?? user.id;

    const result = await transaction(async (conn) => {
      let customerId: number | null = null;
      if (input.customerPhone?.trim()) {
        const [custRows] = (await conn.query(
          'SELECT id FROM billing_customers WHERE phone = ? AND location_id = ? LIMIT 1',
          [input.customerPhone.trim(), input.locationId],
        )) as [Array<{ id: number }>, unknown];
        if (custRows[0]?.id) {
          customerId = Number(custRows[0].id);
        } else {
          const [custIns] = (await conn.query(
            `INSERT INTO billing_customers (name, phone, address, location_id, created_by)
             VALUES (?, ?, ?, ?, ?)`,
            [input.customerName.trim(), input.customerPhone.trim(), input.customerDetails?.trim() || null, input.locationId, user.id],
          )) as [{ insertId: number }, unknown];
          customerId = custIns.insertId;
        }
      }

      const billNumber = input.billNumber?.trim()
        ? input.billNumber.trim().toUpperCase()
        : await generateBillNumber(conn, input.locationId, input.billDate);

      const [billIns] = (await conn.query(
        `INSERT INTO bills
           (bill_number, customer_id, customer_name, customer_phone, customer_details,
            bill_date, due_date, location_id, department_id, employee_id,
            subtotal, discount_amount, tax_rate, tax_amount, grand_total,
            paid_amount, pending_amount, status, last_payment_date, notes, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          billNumber,
          customerId,
          input.customerName.trim(),
          input.customerPhone?.trim() || null,
          input.customerDetails?.trim() || null,
          input.billDate,
          input.dueDate,
          input.locationId,
          input.departmentId ?? null,
          operatorId,
          calc.subtotal,
          calc.discountAmount,
          calc.taxRate,
          calc.taxAmount,
          calc.grandTotal,
          initialPaid,
          pendingAmount,
          status,
          initialPaid > 0 ? new Date() : null,
          input.notes?.trim() || null,
          user.id,
          user.id,
        ],
      )) as [{ insertId: number }, unknown];
      const billId = billIns.insertId;

      for (const item of calc.computed) {
        await conn.query(
          `INSERT INTO bill_line_items
             (bill_id, item_order, description, quantity, unit_price, discount_amount, tax_rate, tax_amount, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            billId,
            item.itemOrder,
            item.description,
            item.quantity,
            item.unitPrice,
            item.discountAmount,
            item.taxRate,
            item.taxAmount,
            item.lineTotal,
          ],
        );
      }

      if (initialPaid > 0) {
        const payNumber = await generatePaymentNumber(conn, input.billDate);
        await conn.query(
          `INSERT INTO bill_payments
             (payment_number, bill_id, amount, payment_date, payment_method, reference_number, remarks, verification_status, recorded_by)
           VALUES (?, ?, ?, NOW(3), ?, ?, ?, 'recorded', ?)`,
          [
            payNumber,
            billId,
            initialPaid,
            input.initialPaymentMethod ?? 'cash',
            input.initialPaymentReference?.trim() || null,
            'Initial payment at bill creation',
            user.id,
          ],
        );
      }

      for (const att of input.attachments ?? []) {
        await conn.query(
          `INSERT INTO bill_attachments (bill_id, file_id, attachment_type, caption, uploaded_by)
           VALUES (?, ?, ?, ?, ?)`,
          [billId, att.fileId, att.attachmentType ?? 'bill_image', att.caption ?? null, user.id],
        );
      }

      await conn.query(
        `INSERT INTO bill_activity_logs (bill_id, action, summary, details_json, actor_id)
         VALUES (?, 'bill.created', ?, ?, ?)`,
        [
          billId,
          `Bill ${billNumber} created for ${input.customerName.trim()} (Total: ₹${calc.grandTotal.toFixed(2)})`,
          JSON.stringify({ grandTotal: calc.grandTotal, initialPaid, pendingAmount, status }),
          user.id,
        ],
      );

      return { billId, billNumber, grandTotal: calc.grandTotal, paidAmount: initialPaid, pendingAmount, status };
    });

    await recordAudit({
      actorId: user.id,
      action: 'billing.bill.create',
      entityType: 'bill',
      entityId: result.billId,
      after: result,
      ip,
    });

    emitBillingUpdate(result.billId, input.locationId, 'created');
    if (result.pendingAmount > 0) {
      await notifyStoreManagers(
        input.locationId,
        user.id,
        `New Pending Bill ${result.billNumber}`,
        `${input.customerName.trim()} — Pending ₹${result.pendingAmount.toLocaleString('en-IN')}`,
        `/billing/${result.billId}`,
      );
    }

    return result;
  }

  static async updateBill(
    user: AuthUser,
    billId: number,
    input: {
      customerName: string;
      customerPhone?: string | null;
      customerDetails?: string | null;
      billDate: string;
      dueDate: string;
      locationId: number;
      departmentId?: number | null;
      employeeId?: number | null;
      discountAmount?: number;
      taxRate?: number;
      notes?: string | null;
      lineItems: LineItemInput[];
    },
    ip?: string,
  ) {
    assertBillingPerm(user, 'billing.edit');
    await assertLocationAccess(user, input.locationId);
    await assertSection(input.locationId, input.departmentId);

    const calc = computeLineItems(input.lineItems, input.discountAmount ?? 0, input.taxRate ?? 0);

    const updated = await transaction(async (conn) => {
      const [rows] = (await conn.query('SELECT * FROM bills WHERE id = ? FOR UPDATE', [billId])) as [
        Array<Record<string, unknown>>,
        unknown,
      ];
      const prev = rows[0];
      if (!prev) throw ApiError.notFound('Bill not found.');
      await assertBillAccess(user, prev);

      if (prev.status === 'cancelled' || prev.status === 'refunded') {
        throw ApiError.badRequest(`Cannot edit a ${prev.status} bill.`);
      }

      const paidAmount = round2(Number(prev.paid_amount ?? 0));
      if (calc.grandTotal < paidAmount) {
        throw ApiError.badRequest(
          `Updated grand total (₹${calc.grandTotal.toFixed(2)}) cannot be less than already paid amount (₹${paidAmount.toFixed(2)}).`,
        );
      }

      const pendingAmount = round2(calc.grandTotal - paidAmount);
      const nextStatus = resolveBillStatus(calc.grandTotal, paidAmount, input.dueDate);

      await conn.query(
        `UPDATE bills
         SET customer_name = ?, customer_phone = ?, customer_details = ?,
             bill_date = ?, due_date = ?, location_id = ?, department_id = ?, employee_id = ?,
             subtotal = ?, discount_amount = ?, tax_rate = ?, tax_amount = ?, grand_total = ?,
             pending_amount = ?, status = ?, notes = ?, updated_by = ?
         WHERE id = ?`,
        [
          input.customerName.trim(),
          input.customerPhone?.trim() || null,
          input.customerDetails?.trim() || null,
          input.billDate,
          input.dueDate,
          input.locationId,
          // Left out: the section stays, unless the bill moves to another store.
          input.departmentId !== undefined ? input.departmentId : Number(prev.location_id) === input.locationId ? prev.department_id : null,
          input.employeeId ?? prev.employee_id,
          calc.subtotal,
          calc.discountAmount,
          calc.taxRate,
          calc.taxAmount,
          calc.grandTotal,
          pendingAmount,
          nextStatus,
          input.notes?.trim() || null,
          user.id,
          billId,
        ],
      );

      await conn.query('DELETE FROM bill_line_items WHERE bill_id = ?', [billId]);
      for (const item of calc.computed) {
        await conn.query(
          `INSERT INTO bill_line_items
             (bill_id, item_order, description, quantity, unit_price, discount_amount, tax_rate, tax_amount, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            billId,
            item.itemOrder,
            item.description,
            item.quantity,
            item.unitPrice,
            item.discountAmount,
            item.taxRate,
            item.taxAmount,
            item.lineTotal,
          ],
        );
      }

      await conn.query(
        `INSERT INTO bill_activity_logs (bill_id, action, summary, details_json, actor_id)
         VALUES (?, 'bill.updated', ?, ?, ?)`,
        [
          billId,
          `Bill ${prev.bill_number} updated (Total: ₹${calc.grandTotal.toFixed(2)}, Pending: ₹${pendingAmount.toFixed(2)})`,
          JSON.stringify({
            previousTotal: Number(prev.grand_total),
            newTotal: calc.grandTotal,
            paidAmount,
            pendingAmount,
            status: nextStatus,
          }),
          user.id,
        ],
      );

      return { billId, billNumber: String(prev.bill_number), grandTotal: calc.grandTotal, paidAmount, pendingAmount, status: nextStatus };
    });

    await recordAudit({
      actorId: user.id,
      action: 'billing.bill.update',
      entityType: 'bill',
      entityId: billId,
      after: updated,
      ip,
    });
    emitBillingUpdate(billId, input.locationId, 'updated');
    return updated;
  }

  static async recordPayment(
    user: AuthUser,
    billId: number,
    input: {
      amount: number;
      paymentDate?: string;
      paymentMethod: PaymentMethod;
      referenceNumber?: string | null;
      remarks?: string | null;
      idempotencyKey?: string | null;
      attachments?: { fileId: number; attachmentType?: AttachmentType; caption?: string }[];
    },
    ip?: string,
  ) {
    assertBillingPerm(user, 'billing.pay');
    const amount = round2(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw ApiError.badRequest('Payment amount must be greater than zero.');
    }

    const payTimestamp = input.paymentDate ? new Date(input.paymentDate) : new Date();
    if (Number.isNaN(payTimestamp.getTime())) {
      throw ApiError.badRequest('Invalid payment date.');
    }
    const payDateStr = localDate(payTimestamp);
    await assertFilesReadable(user, input.attachments);

    const result = await transaction(async (conn) => {
      const [rows] = (await conn.query('SELECT * FROM bills WHERE id = ? FOR UPDATE', [billId])) as [
        Array<Record<string, unknown>>,
        unknown,
      ];
      const bill = rows[0];
      if (!bill) throw ApiError.notFound('Bill not found.');
      await assertBillAccess(user, bill);

      if (bill.status === 'cancelled' || bill.status === 'refunded') {
        throw ApiError.badRequest(`Cannot record payment on a ${bill.status} bill.`);
      }

      if (input.idempotencyKey?.trim()) {
        const [dup] = (await conn.query(
          'SELECT id, payment_number FROM bill_payments WHERE bill_id = ? AND idempotency_key = ? LIMIT 1',
          [billId, input.idempotencyKey.trim()],
        )) as [Array<{ id: number; payment_number: string }>, unknown];
        if (dup[0]) {
          return {
            duplicate: true,
            paymentId: Number(dup[0].id),
            paymentNumber: dup[0].payment_number,
            billId,
            locationId: Number(bill.location_id),
            paidAmount: Number(bill.paid_amount),
            pendingAmount: Number(bill.pending_amount),
            status: String(bill.status),
          };
        }
      }

      const currentPending = round2(Number(bill.pending_amount ?? 0));
      if (currentPending <= 0) {
        throw ApiError.badRequest('This bill is already fully paid.');
      }
      if (amount > currentPending) {
        throw ApiError.badRequest(
          `Payment amount (₹${amount.toFixed(2)}) exceeds remaining balance (₹${currentPending.toFixed(2)}).`,
        );
      }

      const paymentNumber = await generatePaymentNumber(conn, payDateStr);
      const [payIns] = (await conn.query(
        `INSERT INTO bill_payments
           (payment_number, bill_id, amount, payment_date, payment_method, reference_number, remarks, verification_status, idempotency_key, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'recorded', ?, ?)`,
        [
          paymentNumber,
          billId,
          amount,
          payTimestamp,
          input.paymentMethod,
          input.referenceNumber?.trim() || null,
          input.remarks?.trim() || null,
          input.idempotencyKey?.trim() || null,
          user.id,
        ],
      )) as [{ insertId: number }, unknown];
      const paymentId = payIns.insertId;

      for (const att of input.attachments ?? []) {
        await conn.query(
          `INSERT INTO bill_attachments (bill_id, payment_id, file_id, attachment_type, caption, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [billId, paymentId, att.fileId, att.attachmentType ?? 'payment_receipt', att.caption ?? null, user.id],
        );
      }

      const grandTotal = round2(Number(bill.grand_total ?? 0));
      const nextPaid = round2(Number(bill.paid_amount ?? 0) + amount);
      const nextPending = round2(Math.max(0, grandTotal - nextPaid));
      const dueStr = String(bill.due_date).slice(0, 10);
      const nextStatus = resolveBillStatus(grandTotal, nextPaid, dueStr);

      await conn.query(
        `UPDATE bills
         SET paid_amount = ?, pending_amount = ?, status = ?, last_payment_date = ?, updated_by = ?
         WHERE id = ?`,
        [nextPaid, nextPending, nextStatus, payTimestamp, user.id, billId],
      );

      await conn.query(
        `INSERT INTO bill_activity_logs (bill_id, payment_id, action, summary, details_json, actor_id)
         VALUES (?, ?, 'payment.recorded', ?, ?, ?)`,
        [
          billId,
          paymentId,
          `Payment ${paymentNumber} of ₹${amount.toFixed(2)} via ${input.paymentMethod.toUpperCase()} (Remaining: ₹${nextPending.toFixed(2)})`,
          JSON.stringify({ amount, method: input.paymentMethod, referenceNumber: input.referenceNumber ?? null, nextPaid, nextPending, nextStatus }),
          user.id,
        ],
      );

      return {
        duplicate: false,
        paymentId,
        paymentNumber,
        billId,
        billNumber: String(bill.bill_number),
        customerName: String(bill.customer_name),
        locationId: Number(bill.location_id),
        paidAmount: nextPaid,
        pendingAmount: nextPending,
        status: nextStatus,
      };
    });

    if (!result.duplicate) {
      await recordAudit({
        actorId: user.id,
        action: 'billing.payment.record',
        entityType: 'bill',
        entityId: billId,
        after: result,
        ip,
      });
      emitBillingUpdate(billId, result.locationId, 'payment_recorded');
      await notifyStoreManagers(
        result.locationId,
        user.id,
        `Payment Received (${result.billNumber})`,
        `₹${amount.toLocaleString('en-IN')} collected from ${result.customerName ?? ''}. Status: ${result.status.replace('_', ' ')}`,
        `/billing/${billId}`,
      );
    }

    return result;
  }

  static async verifyPayment(
    user: AuthUser,
    paymentId: number,
    status: 'verified' | 'reversed',
    note?: string,
    ip?: string,
  ) {
    assertBillingPerm(user, 'billing.verify');

    const res = await transaction(async (conn) => {
      const [pRows] = (await conn.query('SELECT * FROM bill_payments WHERE id = ? FOR UPDATE', [paymentId])) as [
        Array<Record<string, unknown>>,
        unknown,
      ];
      const payment = pRows[0];
      if (!payment) throw ApiError.notFound('Payment record not found.');

      const billId = Number(payment.bill_id);
      const [bRows] = (await conn.query('SELECT * FROM bills WHERE id = ? FOR UPDATE', [billId])) as [
        Array<Record<string, unknown>>,
        unknown,
      ];
      const bill = bRows[0];
      if (!bill) throw ApiError.notFound('Bill not found.');
      await assertBillAccess(user, bill);

      if (bill.status === 'cancelled' || bill.status === 'refunded') {
        throw ApiError.badRequest(`Cannot change a payment of a ${bill.status} bill.`);
      }
      const current = String(payment.verification_status);
      if (current === 'reversed' || current === 'refunded' || current === status) {
        throw ApiError.badRequest(`This payment is already ${current}.`);
      }

      await conn.query(
        `UPDATE bill_payments
         SET verification_status = ?, verified_by = ?, verified_at = NOW(3),
             remarks = CONCAT(COALESCE(remarks, ''), ?)
         WHERE id = ?`,
        [status, user.id, note ? ` [${status.toUpperCase()}: ${note}]` : '', paymentId],
      );

      const [sumRows] = (await conn.query(
        `SELECT COALESCE(SUM(amount), 0) AS totalPaid, MAX(payment_date) AS lastDate
         FROM bill_payments
         WHERE bill_id = ? AND verification_status IN ('recorded', 'verified')`,
        [billId],
      )) as [Array<{ totalPaid: number; lastDate: Date | null }>, unknown];

      const grandTotal = round2(Number(bill.grand_total ?? 0));
      const paidAmount = round2(Number(sumRows[0]?.totalPaid ?? 0));
      const pendingAmount = round2(Math.max(0, grandTotal - paidAmount));
      const nextStatus = resolveBillStatus(grandTotal, paidAmount, String(bill.due_date).slice(0, 10), String(bill.status));

      await conn.query(
        `UPDATE bills
         SET paid_amount = ?, pending_amount = ?, status = ?, last_payment_date = ?, updated_by = ?
         WHERE id = ?`,
        [paidAmount, pendingAmount, nextStatus, sumRows[0]?.lastDate ?? null, user.id, billId],
      );

      await conn.query(
        `INSERT INTO bill_activity_logs (bill_id, payment_id, action, summary, details_json, actor_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          billId,
          paymentId,
          `payment.${status}`,
          `Payment ${payment.payment_number} marked ${status}${note ? `: ${note}` : ''}`,
          JSON.stringify({ status, note: note ?? null, paidAmount, pendingAmount }),
          user.id,
        ],
      );

      return { billId, locationId: Number(bill.location_id), paymentId, verificationStatus: status, paidAmount, pendingAmount, billStatus: nextStatus };
    });

    await recordAudit({ actorId: user.id, action: `billing.payment.${status}`, entityType: 'bill_payment', entityId: paymentId, after: res, ip });
    emitBillingUpdate(res.billId, res.locationId, `payment_${status}`);
    return res;
  }

  static async cancelBill(user: AuthUser, billId: number, reason: string, ip?: string) {
    assertBillingPerm(user, 'billing.cancel');
    if (!reason.trim()) throw ApiError.badRequest('Cancellation reason is required.');

    const res = await transaction(async (conn) => {
      const [rows] = (await conn.query('SELECT * FROM bills WHERE id = ? FOR UPDATE', [billId])) as [
        Array<Record<string, unknown>>,
        unknown,
      ];
      const bill = rows[0];
      if (!bill) throw ApiError.notFound('Bill not found.');
      await assertBillAccess(user, bill);

      if (bill.status === 'cancelled') throw ApiError.badRequest('Bill is already cancelled.');
      if (Number(bill.paid_amount ?? 0) > 0) {
        throw ApiError.badRequest('Cannot cancel a bill with recorded payments. Reverse or refund payments first.');
      }

      await conn.query(
        `UPDATE bills
         SET status = 'cancelled', pending_amount = 0.00, cancelled_by = ?, cancelled_at = NOW(3), cancel_reason = ?, updated_by = ?
         WHERE id = ?`,
        [user.id, reason.trim(), user.id, billId],
      );

      await conn.query(
        `INSERT INTO bill_activity_logs (bill_id, action, summary, details_json, actor_id)
         VALUES (?, 'bill.cancelled', ?, ?, ?)`,
        [billId, `Bill ${bill.bill_number} cancelled: ${reason.trim()}`, JSON.stringify({ reason: reason.trim() }), user.id],
      );

      return { billId, locationId: Number(bill.location_id), status: 'cancelled' as const };
    });

    await recordAudit({ actorId: user.id, action: 'billing.bill.cancel', entityType: 'bill', entityId: billId, after: { reason }, ip });
    emitBillingUpdate(billId, res.locationId, 'cancelled');
    return res;
  }

  static async refundBill(user: AuthUser, billId: number, reason: string, ip?: string) {
    assertBillingPerm(user, 'billing.refund');
    if (!reason.trim()) throw ApiError.badRequest('Refund reason is required.');

    const res = await transaction(async (conn) => {
      const [rows] = (await conn.query('SELECT * FROM bills WHERE id = ? FOR UPDATE', [billId])) as [
        Array<Record<string, unknown>>,
        unknown,
      ];
      const bill = rows[0];
      if (!bill) throw ApiError.notFound('Bill not found.');
      await assertBillAccess(user, bill);

      if (bill.status === 'refunded') throw ApiError.badRequest('Bill is already refunded.');
      if (Number(bill.paid_amount ?? 0) <= 0) {
        throw ApiError.badRequest('Only bills with received payments can be refunded.');
      }

      await conn.query(
        `UPDATE bill_payments
         SET verification_status = 'refunded'
         WHERE bill_id = ? AND verification_status IN ('recorded', 'verified')`,
        [billId],
      );

      await conn.query(
        `UPDATE bills
         SET status = 'refunded', pending_amount = 0.00, cancel_reason = ?, updated_by = ?
         WHERE id = ?`,
        [reason.trim(), user.id, billId],
      );

      await conn.query(
        `INSERT INTO bill_activity_logs (bill_id, action, summary, details_json, actor_id)
         VALUES (?, 'bill.refunded', ?, ?, ?)`,
        [
          billId,
          `Bill ${bill.bill_number} refunded (₹${Number(bill.paid_amount).toFixed(2)}): ${reason.trim()}`,
          JSON.stringify({ refundedAmount: Number(bill.paid_amount), reason: reason.trim() }),
          user.id,
        ],
      );

      return { billId, locationId: Number(bill.location_id), status: 'refunded' as const };
    });

    await recordAudit({ actorId: user.id, action: 'billing.bill.refund', entityType: 'bill', entityId: billId, after: { reason }, ip });
    emitBillingUpdate(billId, res.locationId, 'refunded');
    return res;
  }

  static async addAttachments(
    user: AuthUser,
    billId: number,
    items: { fileId: number; paymentId?: number | null; attachmentType?: AttachmentType; caption?: string }[],
    ip?: string,
  ) {
    assertBillingPerm(user, 'billing.view');
    if (!items.length) throw ApiError.badRequest('At least one attachment is required.');

    const bill = await queryOne<Record<string, unknown>>(
      'SELECT id, location_id, department_id, created_by, pending_amount, bill_number FROM bills WHERE id = ?',
      [billId],
    );
    if (!bill) throw ApiError.notFound('Bill not found.');
    await assertBillAccess(user, bill);

    await assertFilesReadable(user, items);
    for (const item of items) {
      if (item.paymentId && !(await queryOne('SELECT id FROM bill_payments WHERE id = ? AND bill_id = ?', [item.paymentId, billId]))) {
        throw ApiError.badRequest('This payment does not belong to the bill.');
      }
      await execute(
        `INSERT INTO bill_attachments (bill_id, payment_id, file_id, attachment_type, caption, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [billId, item.paymentId ?? null, item.fileId, item.attachmentType ?? 'bill_image', item.caption ?? null, user.id],
      );
    }

    await execute(
      `INSERT INTO bill_activity_logs (bill_id, action, summary, details_json, actor_id)
       VALUES (?, 'attachment.added', ?, ?, ?)`,
      [billId, `Added ${items.length} attachment(s) to ${bill.bill_number}`, JSON.stringify({ count: items.length }), user.id],
    );

    await recordAudit({ actorId: user.id, action: 'billing.attachment.add', entityType: 'bill', entityId: billId, after: { count: items.length }, ip });
    emitBillingUpdate(billId, Number(bill.location_id), 'attachment_added');
    return { ok: true };
  }

  static async deleteAttachment(user: AuthUser, attachmentId: number, ip?: string) {
    assertBillingPerm(user, 'billing.attachments.delete');

    const att = await queryOne<{ id: number; bill_id: number; location_id: number; original_name: string }>(
      `SELECT ba.id, ba.bill_id, b.location_id, f.original_name
       FROM bill_attachments ba
       JOIN bills b ON b.id = ba.bill_id
       JOIN files f ON f.id = ba.file_id
       WHERE ba.id = ?`,
      [attachmentId],
    );
    if (!att) throw ApiError.notFound('Attachment not found.');
    await assertLocationAccess(user, Number(att.location_id));

    await execute('DELETE FROM bill_attachments WHERE id = ?', [attachmentId]);
    await execute(
      `INSERT INTO bill_activity_logs (bill_id, action, summary, actor_id)
       VALUES (?, 'attachment.deleted', ?, ?)`,
      [att.bill_id, `Removed attachment "${att.original_name}"`, user.id],
    );

    await recordAudit({ actorId: user.id, action: 'billing.attachment.delete', entityType: 'bill_attachment', entityId: attachmentId, ip });
    emitBillingUpdate(Number(att.bill_id), Number(att.location_id), 'attachment_deleted');
    return { ok: true };
  }

  static async getReports(
    user: AuthUser,
    filters: { locationId?: number; departmentId?: number; dateFrom?: string; dateTo?: string },
  ) {
    assertBillingPerm(user, 'billing.view');
    await syncOverdueBills();

    const allowedLocs = await billScope(user);
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);

    const { whereSql, params } = buildBillWhere(allowedLocs, {
      locationId: filters.locationId,
      departmentId: filters.departmentId,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
    });

    const [byLocation, byEmployee, byPaymentMethod, byCustomerOutstanding, dailySummary] = await Promise.all([
      query<Record<string, unknown>>(
        `SELECT l.id AS locationId, l.code AS locationCode, l.name AS locationName,
                COUNT(*) AS billCount,
                COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.grand_total ELSE 0 END), 0) AS totalAmount,
                COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.paid_amount ELSE 0 END), 0) AS receivedAmount,
                COALESCE(SUM(CASE WHEN b.status IN ('pending','partially_paid','overdue') THEN b.pending_amount ELSE 0 END), 0) AS pendingAmount
         FROM bills b
         JOIN locations l ON l.id = b.location_id
         WHERE ${whereSql}
         GROUP BY l.id, l.code, l.name
         ORDER BY totalAmount DESC`,
        params,
      ),
      query<Record<string, unknown>>(
        `SELECT COALESCE(e.id, 0) AS employeeId, COALESCE(e.full_name, 'Unassigned') AS employeeName,
                COALESCE(e.employee_code, '') AS employeeCode,
                COUNT(*) AS billCount,
                COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.grand_total ELSE 0 END), 0) AS totalAmount,
                COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.paid_amount ELSE 0 END), 0) AS receivedAmount,
                COALESCE(SUM(CASE WHEN b.status IN ('pending','partially_paid','overdue') THEN b.pending_amount ELSE 0 END), 0) AS pendingAmount
         FROM bills b
         LEFT JOIN employees e ON e.id = b.employee_id
         WHERE ${whereSql}
         GROUP BY e.id, e.full_name, e.employee_code
         ORDER BY totalAmount DESC
         LIMIT 50`,
        params,
      ),
      query<Record<string, unknown>>(
        `SELECT p.payment_method AS paymentMethod,
                COUNT(*) AS txCount,
                COALESCE(SUM(p.amount), 0) AS totalCollected
         FROM bill_payments p
         JOIN bills b ON b.id = p.bill_id
         WHERE ${whereSql} AND p.verification_status IN ('recorded', 'verified')
         GROUP BY p.payment_method
         ORDER BY totalCollected DESC`,
        params,
      ),
      query<Record<string, unknown>>(
        `SELECT b.customer_name AS customerName, b.customer_phone AS customerPhone,
                COUNT(*) AS pendingBills,
                COALESCE(SUM(b.grand_total), 0) AS totalBilled,
                COALESCE(SUM(b.paid_amount), 0) AS totalPaid,
                COALESCE(SUM(b.pending_amount), 0) AS totalOutstanding
         FROM bills b
         WHERE ${whereSql} AND b.status IN ('pending', 'partially_paid', 'overdue') AND b.pending_amount > 0
         GROUP BY b.customer_name, b.customer_phone
         ORDER BY totalOutstanding DESC
         LIMIT 50`,
        params,
      ),
      query<Record<string, unknown>>(
        `SELECT DATE_FORMAT(b.bill_date, '%Y-%m-%d') AS date,
                COUNT(*) AS billCount,
                COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.grand_total ELSE 0 END), 0) AS totalAmount,
                COALESCE(SUM(CASE WHEN b.status <> 'cancelled' THEN b.paid_amount ELSE 0 END), 0) AS receivedAmount,
                COALESCE(SUM(CASE WHEN b.status IN ('pending','partially_paid','overdue') THEN b.pending_amount ELSE 0 END), 0) AS pendingAmount
         FROM bills b
         WHERE ${whereSql}
         GROUP BY DATE_FORMAT(b.bill_date, '%Y-%m-%d')
         ORDER BY date DESC
         LIMIT 31`,
        params,
      ),
    ]);

    return { byLocation, byEmployee, byPaymentMethod, byCustomerOutstanding, dailySummary };
  }

  static async exportBills(
    user: AuthUser,
    format: 'xlsx' | 'pdf',
    filters: Parameters<typeof BillingService.listBills>[1],
  ): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
    assertBillingPerm(user, 'billing.export');
    const data = await this.listBills(user, { ...filters, page: 1, pageSize: EXPORT_MAX }, EXPORT_MAX);
    if (data.total > EXPORT_MAX) throw ApiError.badRequest(`More than ${EXPORT_MAX} bills match. Choose a shorter period.`);
    const rows = data.items as Array<Record<string, unknown>>;
    const label = filters.mode === 'pending' ? 'pending-bills' : 'billing-register';
    const stamp = today();

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(filters.mode === 'pending' ? 'Pending Bills' : 'Billing Register');
      ws.columns = [
        { header: 'Bill Number', key: 'billNumber', width: 22 },
        { header: 'Bill Date', key: 'billDate', width: 13 },
        { header: 'Due Date', key: 'dueDate', width: 13 },
        { header: 'Customer Name', key: 'customerName', width: 24 },
        { header: 'Phone', key: 'customerPhone', width: 15 },
        { header: 'Store', key: 'locationCode', width: 10 },
        { header: 'Section', key: 'departmentName', width: 22 },
        { header: 'Employee', key: 'employeeName', width: 22 },
        { header: 'Total (₹)', key: 'grandTotal', width: 14 },
        { header: 'Paid (₹)', key: 'paidAmount', width: 14 },
        { header: 'Pending (₹)', key: 'pendingAmount', width: 14 },
        { header: 'Status', key: 'status', width: 16 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const r of rows) {
        ws.addRow({
          billNumber: r.billNumber,
          billDate: String(r.billDate).slice(0, 10),
          dueDate: String(r.dueDate).slice(0, 10),
          customerName: r.customerName,
          customerPhone: r.customerPhone ?? '',
          locationCode: r.locationCode,
          departmentName: r.departmentName ?? '',
          employeeName: r.employeeName ?? '',
          grandTotal: Number(r.grandTotal ?? 0),
          paidAmount: Number(r.paidAmount ?? 0),
          pendingAmount: Number(r.pendingAmount ?? 0),
          status: String(r.status).replace(/_/g, ' '),
        });
      }
      const arrBuf = await wb.xlsx.writeBuffer();
      return {
        buffer: Buffer.from(arrBuf),
        filename: `bsc-${label}-${stamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
    }

    const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

    doc.fontSize(15).font('Helvetica-Bold').text(`BSC Textiles — ${filters.mode === 'pending' ? 'Pending Bills Report' : 'Billing Register'}`);
    doc.fontSize(9).font('Helvetica').text(`Generated on ${stamp} · Total records: ${rows.length}`);
    doc.moveDown(0.8);

    const totalBilled = rows.reduce((s, r) => s + Number(r.grandTotal ?? 0), 0);
    const totalPaid = rows.reduce((s, r) => s + Number(r.paidAmount ?? 0), 0);
    const totalPending = rows.reduce((s, r) => s + Number(r.pendingAmount ?? 0), 0);
    doc.fontSize(10).font('Helvetica-Bold').text(
      `Total Billed: Rs.${totalBilled.toFixed(2)}   |   Received: Rs.${totalPaid.toFixed(2)}   |   Pending: Rs.${totalPending.toFixed(2)}`,
    );
    doc.moveDown(0.6);

    doc.fontSize(8).font('Helvetica');
    for (const r of rows) {
      doc.text(
        `${r.billNumber} | ${String(r.billDate).slice(0, 10)} | ${r.locationCode}${r.departmentName ? ` / ${r.departmentName}` : ''} | ${r.customerName} (${r.customerPhone ?? '-'}) | Total: ${Number(r.grandTotal).toFixed(2)} | Paid: ${Number(r.paidAmount).toFixed(2)} | Pending: ${Number(r.pendingAmount).toFixed(2)} | ${String(r.status).toUpperCase()}`,
      );
    }
    doc.end();
    const buffer = await done;
    return {
      buffer,
      filename: `bsc-${label}-${stamp}.pdf`,
      contentType: 'application/pdf',
    };
  }
}
