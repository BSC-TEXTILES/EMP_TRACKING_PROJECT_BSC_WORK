import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { formatLocal, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import {
  allowedLocationIds,
  assertDepartmentAccess,
  assertLocationAccess,
  assertSectionAccess,
  structuralScope,
} from '../lib/scope.js';
import type { AuthUser } from './AuthService.js';
import { StockTransferService, TRANSFER_STATUS_LABEL, canViewStock, placeName } from './StockTransferService.js';

const PDF_TRANSFER_ROWS = 100;

export type StockTxType = 'opening' | 'inward' | 'opened' | 'outward' | 'damaged' | 'correction';

function assertStockManage(user: AuthUser): void {
  const perms = user.permissions ?? [];
  if (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('stock.manage') ||
    perms.includes('org.manage') ||
    (user.roleLevel ?? 0) >= 30
  ) {
    return;
  }
  throw ApiError.forbidden('You do not have permission to submit or manage department stock.');
}

/** The store, department and section an entry is for. A section head may only write to a section of their own. */
async function assertStockPlace(user: AuthUser, place: { locationId: number; departmentId: number; sectionId?: number | null }): Promise<void> {
  await assertLocationAccess(user, place.locationId);
  await assertDepartmentAccess(user, place.departmentId);
  if (!place.sectionId) {
    if ((await structuralScope(user)).sectionIds !== null) throw ApiError.badRequest('Choose your section. You can only record stock for your own section.');
    return;
  }
  await assertSectionAccess(user, place.sectionId);
  const section = await queryOne<{ department_id: number | null }>('SELECT department_id FROM mall_sections WHERE id = ?', [place.sectionId]);
  if (section?.department_id && Number(section.department_id) !== place.departmentId) throw ApiError.badRequest('That section belongs to another department.');
}

export function canVerifyStock(user: AuthUser): boolean {
  const perms = user.permissions ?? [];
  return (
    user.roleSlug === 'super_admin' ||
    perms.includes('*') ||
    perms.includes('stock.verify') ||
    ['store_manager', 'assistant_store_manager', 'general_manager', 'company_owner'].includes(user.roleSlug) ||
    (user.roleLevel ?? 0) >= 48
  );
}

function assertStockVerify(user: AuthUser): void {
  if (!canVerifyStock(user)) throw ApiError.forbidden('Only Store Manager or authorized reviewers can verify department stock reports.');
}

function computeClosing(opening: number, inward: number, outward: number, damaged: number): number {
  return Math.round((opening + inward - outward - damaged) * 100) / 100;
}

/** Where, when and in which unit pieces are posted. */
export interface StockPosting {
  stockDate: string;
  locationId: number;
  floorId?: number | null;
  departmentId: number;
  sectionId?: number | null;
  unit?: string;
  remarks?: string | null;
  transferId?: number | null;
}

export class DepartmentStockService {
  private static async buildScopeWhere(
    user: AuthUser,
    filters: {
      date?: string;
      from?: string;
      to?: string;
      locationId?: number;
      departmentId?: number;
      sectionId?: number;
      verificationStatus?: string;
    },
    alias = 'd',
  ) {
    if (!canViewStock(user)) throw ApiError.forbidden('You do not have permission to view department stock.');
    if (filters.locationId) await assertLocationAccess(user, filters.locationId);
    if (filters.departmentId) await assertDepartmentAccess(user, filters.departmentId);
    if (filters.sectionId) await assertSectionAccess(user, filters.sectionId);

    const allowedLocs = await allowedLocationIds(user);
    const struct = await structuralScope(user);

    const clauses: string[] = ['1 = 1'];
    const params: unknown[] = [];

    if (filters.date) {
      clauses.push(`${alias}.stock_date = ?`);
      params.push(filters.date);
    } else if (filters.from && filters.to) {
      clauses.push(`${alias}.stock_date BETWEEN ? AND ?`);
      params.push(filters.from, filters.to);
    }

    if (filters.locationId) {
      clauses.push(`${alias}.location_id = ?`);
      params.push(filters.locationId);
    } else if (allowedLocs !== null) {
      if (allowedLocs.length === 0) clauses.push('1 = 0');
      else {
        clauses.push(`${alias}.location_id IN (${allowedLocs.map(() => '?').join(',')})`);
        params.push(...allowedLocs);
      }
    }

    if (filters.departmentId) {
      clauses.push(`${alias}.department_id = ?`);
      params.push(filters.departmentId);
    } else if (struct.departmentIds) {
      clauses.push(`${alias}.department_id IN (${struct.departmentIds.map(() => '?').join(',')})`);
      params.push(...struct.departmentIds);
    }

    if (struct.floorIds) {
      clauses.push(`${alias}.department_id IN (SELECT id FROM departments WHERE floor_id IS NULL OR floor_id IN (${struct.floorIds.map(() => '?').join(',')}))`);
      params.push(...struct.floorIds);
    }

    if (filters.sectionId) {
      clauses.push(`${alias}.section_id = ?`);
      params.push(filters.sectionId);
    } else if (struct.sectionIds) {
      // Entries without a section are the whole department's figure, not this head's.
      clauses.push(`${alias}.section_id IN (${struct.sectionIds.map(() => '?').join(',')})`);
      params.push(...struct.sectionIds);
    }

    if (filters.verificationStatus && alias === 'd') {
      clauses.push(`${alias}.verification_status = ?`);
      params.push(filters.verificationStatus);
    }

    return { where: clauses.join(' AND '), params };
  }

  private static async getOrCreateDailyRow(
    conn: PoolConnection,
    userId: number,
    input: {
      stockDate: string;
      locationId: number;
      floorId?: number | null;
      departmentId: number;
      sectionId?: number | null;
      unit?: string;
    },
  ) {
    const unit = (input.unit || 'pcs').trim().toLowerCase();
    const [existingRows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM department_stock_daily
       WHERE stock_date = ? AND location_id = ? AND department_id = ?
         AND IFNULL(section_id, 0) = IFNULL(?, 0) AND unit = ?
       FOR UPDATE`,
      [input.stockDate, input.locationId, input.departmentId, input.sectionId ?? null, unit],
    );

    if (existingRows.length > 0) {
      return existingRows[0];
    }

    const [prevRows] = await conn.query<RowDataPacket[]>(
      `SELECT closing_stock FROM department_stock_daily
       WHERE stock_date < ? AND location_id = ? AND department_id = ?
         AND IFNULL(section_id, 0) = IFNULL(?, 0) AND unit = ?
       ORDER BY stock_date DESC LIMIT 1`,
      [input.stockDate, input.locationId, input.departmentId, input.sectionId ?? null, unit],
    );
    const prevClosing = prevRows[0] ? Number(prevRows[0].closing_stock) : 0;

    const [res] = await conn.execute<ResultSetHeader>(
      `INSERT INTO department_stock_daily
       (stock_date, location_id, floor_id, department_id, section_id, unit,
        opening_stock_balance, opening_stock_date, prev_closing_balance, closing_stock, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.stockDate,
        input.locationId,
        input.floorId ?? null,
        input.departmentId,
        input.sectionId ?? null,
        unit,
        prevClosing,
        input.stockDate,
        prevClosing,
        prevClosing,
        userId,
      ],
    );

    const [created] = await conn.query<RowDataPacket[]>('SELECT * FROM department_stock_daily WHERE id = ?', [
      res.insertId,
    ]);
    return created[0];
  }

  /** Adds pieces to the ledger. Runs inside the caller's transaction. */
  static async postInward(
    conn: PoolConnection,
    userId: number,
    input: StockPosting & {
      itemsReceived: number;
      cartonsReceived: number;
      supplierName: string;
      referenceNo: string;
      receivedByEmployeeId?: number | null;
      evidenceUrl?: string | null;
    },
  ) {
    const row = await this.getOrCreateDailyRow(conn, userId, input);
    const inward = Number(row.inward_qty) + input.itemsReceived;
    const closing = computeClosing(Number(row.opening_stock_balance), inward, Number(row.outward_qty), Number(row.damaged_qty));
    await conn.execute(
      'UPDATE department_stock_daily SET inward_qty = ?, cartons_received = ?, closing_stock = ?, updated_by = ? WHERE id = ?',
      [inward, Number(row.cartons_received) + input.cartonsReceived, closing, userId, row.id],
    );
    const [tx] = await conn.execute<ResultSetHeader>(
      `INSERT INTO department_stock_transactions
       (daily_id, stock_date, location_id, floor_id, department_id, section_id, tx_type,
        quantity, cartons_count, unit, supplier_name, reference_no, transfer_id, evidence_url,
        responsible_employee_id, remarks, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'inward', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id, input.stockDate, input.locationId, input.floorId ?? null, input.departmentId, input.sectionId ?? null,
        input.itemsReceived, input.cartonsReceived, row.unit, input.supplierName.trim(), input.referenceNo, input.transferId ?? null,
        input.evidenceUrl ?? null, input.receivedByEmployeeId ?? userId, input.remarks ?? null, userId,
      ],
    );
    return { dailyId: Number(row.id), txId: Number(tx.insertId), closingStock: closing };
  }

  /** Takes pieces out of the ledger, never below zero. Runs inside the caller's transaction. */
  static async postOutward(
    conn: PoolConnection,
    userId: number,
    input: StockPosting & {
      quantity: number;
      cartonsCount?: number;
      destinationDepartmentId?: number | null;
      destinationName?: string | null;
      referenceNo: string;
      authorizedEmployeeId?: number | null;
    },
  ) {
    const row = await this.getOrCreateDailyRow(conn, userId, input);
    const outward = Number(row.outward_qty) + input.quantity;
    const closing = computeClosing(Number(row.opening_stock_balance), Number(row.inward_qty), outward, Number(row.damaged_qty));
    if (closing < 0) {
      throw ApiError.badRequest(`Insufficient stock. Available closing balance is ${row.closing_stock}.`);
    }
    await conn.execute('UPDATE department_stock_daily SET outward_qty = ?, closing_stock = ?, updated_by = ? WHERE id = ?', [
      outward, closing, userId, row.id,
    ]);
    const [tx] = await conn.execute<ResultSetHeader>(
      `INSERT INTO department_stock_transactions
       (daily_id, stock_date, location_id, floor_id, department_id, section_id, tx_type,
        quantity, cartons_count, unit, reference_no, transfer_id, destination_department_id, destination_name,
        authorized_by_employee_id, remarks, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'outward', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id, input.stockDate, input.locationId, input.floorId ?? null, input.departmentId, input.sectionId ?? null,
        input.quantity, input.cartonsCount ?? 0, row.unit, input.referenceNo.trim().toUpperCase(), input.transferId ?? null,
        input.destinationDepartmentId ?? null, input.destinationName ?? null, input.authorizedEmployeeId ?? userId, input.remarks ?? null, userId,
      ],
    );
    return { dailyId: Number(row.id), txId: Number(tx.insertId), closingStock: closing };
  }

  /** Moves pieces from good stock to damaged. Runs inside the caller's transaction. */
  static async postDamaged(
    conn: PoolConnection,
    userId: number,
    input: StockPosting & { quantity: number; damageReason: string; evidenceUrl?: string | null; reportedByEmployeeId?: number | null; referenceNo?: string | null },
  ) {
    const row = await this.getOrCreateDailyRow(conn, userId, input);
    const damaged = Number(row.damaged_qty) + input.quantity;
    const closing = computeClosing(Number(row.opening_stock_balance), Number(row.inward_qty), Number(row.outward_qty), damaged);
    if (closing < 0) {
      throw ApiError.badRequest(`Damaged quantity exceeds available closing balance (${row.closing_stock}).`);
    }
    await conn.execute('UPDATE department_stock_daily SET damaged_qty = ?, closing_stock = ?, updated_by = ? WHERE id = ?', [
      damaged, closing, userId, row.id,
    ]);
    const [tx] = await conn.execute<ResultSetHeader>(
      `INSERT INTO department_stock_transactions
       (daily_id, stock_date, location_id, floor_id, department_id, section_id, tx_type,
        quantity, unit, damage_reason, reference_no, transfer_id, evidence_url, responsible_employee_id, remarks, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 'damaged', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id, input.stockDate, input.locationId, input.floorId ?? null, input.departmentId, input.sectionId ?? null,
        input.quantity, row.unit, input.damageReason.trim(), input.referenceNo ?? null, input.transferId ?? null,
        input.evidenceUrl ?? null, input.reportedByEmployeeId ?? userId, input.remarks ?? null, userId,
      ],
    );
    return { dailyId: Number(row.id), txId: Number(tx.insertId), closingStock: closing };
  }

  // ------------------------------------------------------------------ Dashboard & Listing
  static async listDaily(
    user: AuthUser,
    filters: {
      date?: string;
      from?: string;
      to?: string;
      locationId?: number;
      departmentId?: number;
      sectionId?: number;
      verificationStatus?: string;
    } = {},
  ) {
    const { where, params } = await this.buildScopeWhere(user, filters, 'd');
    const rows = await query<Record<string, unknown>>(
      `SELECT d.*, DATE_FORMAT(d.stock_date, '%Y-%m-%d') AS stock_date_str,
              DATE_FORMAT(d.opening_stock_date, '%Y-%m-%d') AS opening_stock_date_str,
              l.name AS location_name, l.code AS location_code,
              f.name AS floor_name,
              dep.name AS department_name,
              s.name AS section_name,
              vb.full_name AS verified_by_name
       FROM department_stock_daily d
       JOIN locations l ON l.id = d.location_id
       LEFT JOIN mall_floors f ON f.id = d.floor_id
       JOIN departments dep ON dep.id = d.department_id
       LEFT JOIN mall_sections s ON s.id = d.section_id
       LEFT JOIN employees vb ON vb.id = d.verified_by
       WHERE ${where}
       ORDER BY d.stock_date DESC, l.name ASC, dep.name ASC`,
      params,
    );

    return rows.map((r) => ({
      id: Number(r.id),
      stockDate: String(r.stock_date_str),
      locationId: Number(r.location_id),
      locationName: String(r.location_name),
      locationCode: String(r.location_code),
      floorId: r.floor_id ? Number(r.floor_id) : null,
      floorName: r.floor_name ? String(r.floor_name) : null,
      departmentId: Number(r.department_id),
      departmentName: String(r.department_name),
      sectionId: r.section_id ? Number(r.section_id) : null,
      sectionName: r.section_name ? String(r.section_name) : null,
      unit: String(r.unit),
      openingStockBalance: Number(r.opening_stock_balance),
      openingStockDate: String(r.opening_stock_date_str),
      prevClosingBalance: Number(r.prev_closing_balance),
      inwardQty: Number(r.inward_qty),
      cartonsReceived: Number(r.cartons_received),
      cartonsOpened: Number(r.cartons_opened),
      itemsOpenedFromCartons: Number(r.items_opened_from_cartons),
      outwardQty: Number(r.outward_qty),
      damagedQty: Number(r.damaged_qty),
      closingStock: Number(r.closing_stock),
      verificationStatus: String(r.verification_status),
      verifiedByName: r.verified_by_name ? String(r.verified_by_name) : null,
      verifiedAt: r.verified_at ? String(r.verified_at) : null,
      verificationNote: r.verification_note ? String(r.verification_note) : null,
    }));
  }

  static async getDashboard(
    user: AuthUser,
    filters: { date?: string; locationId?: number; departmentId?: number; sectionId?: number } = {},
  ) {
    const stockDate = filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date) ? filters.date : today();
    const records = await this.listDaily(user, { ...filters, date: stockDate });

    const summary = records.reduce(
      (acc, r) => {
        acc.openingStock += r.openingStockBalance;
        acc.inwardQty += r.inwardQty;
        acc.cartonsReceived += r.cartonsReceived;
        acc.cartonsOpened += r.cartonsOpened;
        acc.itemsOpenedFromCartons += r.itemsOpenedFromCartons;
        acc.outwardQty += r.outwardQty;
        acc.damagedQty += r.damagedQty;
        acc.closingStock += r.closingStock;
        if (r.verificationStatus === 'pending') acc.pendingVerification += 1;
        return acc;
      },
      {
        openingStock: 0,
        inwardQty: 0,
        cartonsReceived: 0,
        cartonsOpened: 0,
        itemsOpenedFromCartons: 0,
        outwardQty: 0,
        damagedQty: 0,
        closingStock: 0,
        pendingVerification: 0,
      },
    );

    return { date: stockDate, summary, records };
  }

  // ------------------------------------------------------------------ Stock Entry Operations
  static async recordOpening(
    user: AuthUser,
    input: {
      stockDate: string;
      locationId: number;
      floorId?: number | null;
      departmentId: number;
      sectionId?: number | null;
      unit?: string;
      openingQuantity: number;
      prevClosingBalance?: number;
      remarks?: string | null;
    },
    ip?: string,
  ) {
    assertStockManage(user);
    await assertStockPlace(user, input);
    if (input.openingQuantity < 0) throw ApiError.badRequest('Opening stock quantity cannot be negative.');

    const result = await transaction(async (conn) => {
      const row = await this.getOrCreateDailyRow(conn, user.id, {
        stockDate: input.stockDate,
        locationId: input.locationId,
        floorId: input.floorId,
        departmentId: input.departmentId,
        sectionId: input.sectionId,
        unit: input.unit,
      });
      const closing = computeClosing(
        input.openingQuantity,
        Number(row.inward_qty),
        Number(row.outward_qty),
        Number(row.damaged_qty),
      );
      if (closing < 0) {
        throw ApiError.badRequest('Resulting closing stock cannot be negative.');
      }
      const prevRef = input.prevClosingBalance ?? Number(row.prev_closing_balance);
      await conn.execute(
        `UPDATE department_stock_daily
         SET opening_stock_balance = ?, opening_stock_date = ?, prev_closing_balance = ?, closing_stock = ?, updated_by = ?
         WHERE id = ?`,
        [input.openingQuantity, input.stockDate, prevRef, closing, user.id, row.id],
      );

      const [txRes] = await conn.execute<ResultSetHeader>(
        `INSERT INTO department_stock_transactions
         (daily_id, stock_date, location_id, floor_id, department_id, section_id, tx_type,
          quantity, unit, responsible_employee_id, remarks, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 'opening', ?, ?, ?, ?, ?)`,
        [
          row.id,
          input.stockDate,
          input.locationId,
          input.floorId ?? null,
          input.departmentId,
          input.sectionId ?? null,
          input.openingQuantity,
          row.unit,
          user.id,
          input.remarks ?? null,
          user.id,
        ],
      );
      return { dailyId: Number(row.id), txId: Number(txRes.insertId), closingStock: closing };
    });

    await recordAudit({
      actorId: user.id,
      action: 'department_stock.opening_recorded',
      entityType: 'department_stock_daily',
      entityId: result.dailyId,
      after: input,
      ip,
    });
    return result;
  }

  static async recordInward(
    user: AuthUser,
    input: {
      stockDate: string;
      locationId: number;
      floorId?: number | null;
      departmentId: number;
      sectionId?: number | null;
      unit?: string;
      itemsReceived: number;
      cartonsReceived: number;
      supplierName: string;
      referenceNo: string;
      receivedByEmployeeId?: number | null;
      evidenceUrl?: string | null;
      remarks?: string | null;
    },
    ip?: string,
  ) {
    assertStockManage(user);
    await assertStockPlace(user, input);
    if (input.itemsReceived < 0 || input.cartonsReceived < 0) {
      throw ApiError.badRequest('Inward quantities and cartons cannot be negative.');
    }
    if (input.itemsReceived === 0 && input.cartonsReceived === 0) {
      throw ApiError.badRequest('Provide at least items received or cartons received.');
    }

    const refNo = input.referenceNo.trim().toUpperCase();
    const dup = await queryOne<{ id: number }>(
      "SELECT id FROM department_stock_transactions WHERE location_id = ? AND tx_type = 'inward' AND reference_no = ? LIMIT 1",
      [input.locationId, refNo],
    );
    if (dup) {
      throw ApiError.conflict(`Duplicate inward invoice/reference number "${refNo}" for this store.`);
    }
    // Typing a parcel in by hand as well would count its pieces twice.
    if (await queryOne('SELECT id FROM department_stock_transfers WHERE transfer_no = ?', [refNo])) {
      throw ApiError.conflict(`${refNo} is a parcel sent from another store or department. Use Receive to add it.`);
    }

    const result = await transaction((conn) => this.postInward(conn, user.id, { ...input, referenceNo: refNo }));

    await recordAudit({
      actorId: user.id,
      action: 'department_stock.inward_recorded',
      entityType: 'department_stock_daily',
      entityId: result.dailyId,
      after: { ...input, referenceNo: refNo },
      ip,
    });
    return result;
  }

  /**
   * Records Stock Opened (cartons/packages opened & items taken out of cartons).
   * IMPORTANT: Stock Opened is a separate operational metric and MUST NOT subtract from closing_stock.
   */
  static async recordOpened(
    user: AuthUser,
    input: {
      stockDate: string;
      locationId: number;
      floorId?: number | null;
      departmentId: number;
      sectionId?: number | null;
      unit?: string;
      cartonsOpened?: number;
      itemsTakenOut?: number;
      /** The invoice the opened goods belong to. */
      referenceNo?: string | null;
      responsibleEmployeeId?: number | null;
      remarks?: string | null;
    },
    ip?: string,
  ) {
    assertStockManage(user);
    await assertStockPlace(user, input);
    const itemsOut = input.itemsTakenOut ?? 0;
    const cartons = input.cartonsOpened ?? 0;
    const invoice = input.referenceNo?.trim().toUpperCase() || null;
    if (cartons < 0 || itemsOut < 0) {
      throw ApiError.badRequest('Opened cartons and items cannot be negative.');
    }
    if (cartons === 0 && itemsOut === 0) throw ApiError.badRequest('Enter the number of pieces.');
    if (cartons === 0 && !invoice) throw ApiError.badRequest('Enter the invoice number.');

    const result = await transaction(async (conn) => {
      const row = await this.getOrCreateDailyRow(conn, user.id, {
        stockDate: input.stockDate,
        locationId: input.locationId,
        floorId: input.floorId,
        departmentId: input.departmentId,
        sectionId: input.sectionId,
        unit: input.unit,
      });

      const nextCartonsOpened = Number(row.cartons_opened) + cartons;
      const nextItemsOpened = Number(row.items_opened_from_cartons) + itemsOut;

      // Intentionally do NOT modify closing_stock here!
      await conn.execute(
        `UPDATE department_stock_daily
         SET cartons_opened = ?, items_opened_from_cartons = ?, updated_by = ?
         WHERE id = ?`,
        [nextCartonsOpened, nextItemsOpened, user.id, row.id],
      );

      const [txRes] = await conn.execute<ResultSetHeader>(
        `INSERT INTO department_stock_transactions
         (daily_id, stock_date, location_id, floor_id, department_id, section_id, tx_type,
          quantity, cartons_count, unit, reference_no, responsible_employee_id, remarks, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 'opened', ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          input.stockDate,
          input.locationId,
          input.floorId ?? null,
          input.departmentId,
          input.sectionId ?? null,
          itemsOut,
          cartons,
          row.unit,
          invoice,
          input.responsibleEmployeeId ?? user.id,
          input.remarks ?? null,
          user.id,
        ],
      );

      return {
        dailyId: Number(row.id),
        txId: Number(txRes.insertId),
        cartonsOpened: nextCartonsOpened,
        itemsOpenedFromCartons: nextItemsOpened,
        closingStock: Number(row.closing_stock),
      };
    });

    await recordAudit({
      actorId: user.id,
      action: 'department_stock.opened_recorded',
      entityType: 'department_stock_daily',
      entityId: result.dailyId,
      after: input,
      ip,
    });
    return result;
  }

  static async recordOutward(
    user: AuthUser,
    input: {
      stockDate: string;
      locationId: number;
      floorId?: number | null;
      departmentId: number;
      sectionId?: number | null;
      unit?: string;
      quantity: number;
      destinationDepartmentId?: number | null;
      destinationName?: string | null;
      referenceNo: string;
      authorizedEmployeeId?: number | null;
      remarks?: string | null;
    },
    ip?: string,
  ) {
    assertStockManage(user);
    await assertStockPlace(user, input);
    if (input.quantity <= 0) throw ApiError.badRequest('Outward quantity must be greater than zero.');

    const result = await transaction((conn) => this.postOutward(conn, user.id, input));

    await recordAudit({
      actorId: user.id,
      action: 'department_stock.outward_recorded',
      entityType: 'department_stock_daily',
      entityId: result.dailyId,
      after: input,
      ip,
    });
    return result;
  }

  static async recordDamaged(
    user: AuthUser,
    input: {
      stockDate: string;
      locationId: number;
      floorId?: number | null;
      departmentId: number;
      sectionId?: number | null;
      unit?: string;
      quantity: number;
      damageReason: string;
      evidenceUrl?: string | null;
      reportedByEmployeeId?: number | null;
      remarks?: string | null;
    },
    ip?: string,
  ) {
    assertStockManage(user);
    await assertStockPlace(user, input);
    if (input.quantity <= 0) throw ApiError.badRequest('Damaged quantity must be greater than zero.');

    const result = await transaction((conn) => this.postDamaged(conn, user.id, input));

    await recordAudit({
      actorId: user.id,
      action: 'department_stock.damaged_recorded',
      entityType: 'department_stock_daily',
      entityId: result.dailyId,
      after: input,
      ip,
    });
    return result;
  }

  static async recordCorrection(
    user: AuthUser,
    input: {
      dailyId: number;
      field: 'opening' | 'inward' | 'outward' | 'damaged' | 'cartons_opened';
      newValue: number;
      reason: string;
    },
    ip?: string,
  ) {
    assertStockVerify(user);
    if (input.newValue < 0) throw ApiError.badRequest('Corrected value cannot be negative.');

    const result = await transaction(async (conn) => {
      const [rows] = await conn.query<RowDataPacket[]>('SELECT * FROM department_stock_daily WHERE id = ? FOR UPDATE', [
        input.dailyId,
      ]);
      const row = rows[0];
      if (!row) throw ApiError.notFound('Daily stock record not found.');
      await assertLocationAccess(user, Number(row.location_id));

      let opening = Number(row.opening_stock_balance);
      let inward = Number(row.inward_qty);
      let outward = Number(row.outward_qty);
      let damaged = Number(row.damaged_qty);
      let cartonsOpened = Number(row.cartons_opened);

      if (input.field === 'opening') opening = input.newValue;
      if (input.field === 'inward') inward = input.newValue;
      if (input.field === 'outward') outward = input.newValue;
      if (input.field === 'damaged') damaged = input.newValue;
      if (input.field === 'cartons_opened') cartonsOpened = Math.round(input.newValue);

      const closing = computeClosing(opening, inward, outward, damaged);
      if (closing < 0) throw ApiError.badRequest('Correction would result in a negative closing stock.');

      await conn.execute(
        `UPDATE department_stock_daily
         SET opening_stock_balance = ?, inward_qty = ?, outward_qty = ?, damaged_qty = ?, cartons_opened = ?, closing_stock = ?, updated_by = ?
         WHERE id = ?`,
        [opening, inward, outward, damaged, cartonsOpened, closing, user.id, input.dailyId],
      );

      await conn.execute(
        `INSERT INTO department_stock_transactions
         (daily_id, stock_date, location_id, floor_id, department_id, section_id, tx_type,
          quantity, unit, remarks, is_correction, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 'correction', ?, ?, ?, 1, ?)`,
        [
          input.dailyId,
          row.stock_date,
          row.location_id,
          row.floor_id,
          row.department_id,
          row.section_id,
          input.newValue,
          row.unit,
          `${input.field}: ${input.reason}`,
          user.id,
        ],
      );

      return { before: { opening: row.opening_stock_balance, inward: row.inward_qty, outward: row.outward_qty, damaged: row.damaged_qty, closing: row.closing_stock }, after: { opening, inward, outward, damaged, cartonsOpened, closing } };
    });

    await recordAudit({
      actorId: user.id,
      action: 'department_stock.corrected',
      entityType: 'department_stock_daily',
      entityId: input.dailyId,
      before: result.before,
      after: { ...result.after, reason: input.reason },
      ip,
    });
    return { ok: true, closingStock: result.after.closing };
  }

  static async verifyDaily(
    user: AuthUser,
    dailyId: number,
    input: { status: 'verified' | 'rejected'; note?: string | null },
    ip?: string,
  ) {
    assertStockVerify(user);
    const row = await queryOne<{ id: number; location_id: number }>('SELECT id, location_id FROM department_stock_daily WHERE id = ?', [
      dailyId,
    ]);
    if (!row) throw ApiError.notFound('Daily stock record not found.');
    await assertLocationAccess(user, Number(row.location_id));

    await query(
      'UPDATE department_stock_daily SET verification_status = ?, verified_by = ?, verified_at = NOW(3), verification_note = ? WHERE id = ?',
      [input.status, user.id, input.note ?? null, dailyId],
    );
    await recordAudit({
      actorId: user.id,
      action: `department_stock.${input.status}`,
      entityType: 'department_stock_daily',
      entityId: dailyId,
      after: input,
      ip,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ Transactions & Reports
  static async listTransactions(
    user: AuthUser,
    filters: { from?: string; to?: string; locationId?: number; departmentId?: number; sectionId?: number; txType?: string } = {},
  ) {
    const { where, params } = await this.buildScopeWhere(user, filters, 't');
    const extra: string[] = [];
    const extraParams: unknown[] = [];
    if (filters.txType) {
      extra.push('t.tx_type = ?');
      extraParams.push(filters.txType);
    }

    const rows = await query<Record<string, unknown>>(
      `SELECT t.*, DATE_FORMAT(t.stock_date, '%Y-%m-%d') AS stock_date_str,
              l.name AS location_name, dep.name AS department_name, s.name AS section_name,
              cb.full_name AS created_by_name, re.full_name AS responsible_name
       FROM department_stock_transactions t
       JOIN locations l ON l.id = t.location_id
       JOIN departments dep ON dep.id = t.department_id
       LEFT JOIN mall_sections s ON s.id = t.section_id
       JOIN employees cb ON cb.id = t.created_by
       LEFT JOIN employees re ON re.id = t.responsible_employee_id
       WHERE ${where} ${extra.length ? `AND ${extra.join(' AND ')}` : ''}
       ORDER BY t.created_at DESC
       LIMIT 250`,
      [...params, ...extraParams],
    );

    return rows.map((r) => ({
      id: Number(r.id),
      dailyId: Number(r.daily_id),
      stockDate: String(r.stock_date_str),
      locationName: String(r.location_name),
      departmentName: String(r.department_name),
      sectionName: r.section_name ? String(r.section_name) : null,
      txType: String(r.tx_type) as StockTxType,
      quantity: Number(r.quantity),
      cartonsCount: Number(r.cartons_count),
      unit: String(r.unit),
      supplierName: r.supplier_name ? String(r.supplier_name) : null,
      referenceNo: r.reference_no ? String(r.reference_no) : null,
      destinationName: r.destination_name ? String(r.destination_name) : null,
      transferId: r.transfer_id ? Number(r.transfer_id) : null,
      damageReason: r.damage_reason ? String(r.damage_reason) : null,
      evidenceUrl: r.evidence_url ? String(r.evidence_url) : null,
      remarks: r.remarks ? String(r.remarks) : null,
      isCorrection: Boolean(r.is_correction),
      createdByName: String(r.created_by_name),
      responsibleName: r.responsible_name ? String(r.responsible_name) : null,
      createdAt: String(r.created_at),
    }));
  }

  static async getReports(
    user: AuthUser,
    filters: { from?: string; to?: string; locationId?: number; departmentId?: number } = {},
  ) {
    const toDate = filters.to && /^\d{4}-\d{2}-\d{2}$/.test(filters.to) ? filters.to : today();
    const fromDate =
      filters.from && /^\d{4}-\d{2}-\d{2}$/.test(filters.from)
        ? filters.from
        : new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);

    const daily = await this.listDaily(user, { ...filters, from: fromDate, to: toDate });

    const byDepartment = new Map<string, { departmentName: string; locationName: string; opening: number; inward: number; cartonsReceived: number; cartonsOpened: number; outward: number; damaged: number; closing: number }>();
    const byLocation = new Map<string, { locationName: string; opening: number; inward: number; cartonsReceived: number; cartonsOpened: number; outward: number; damaged: number; closing: number }>();

    for (const r of daily) {
      const dk = `${r.locationId}-${r.departmentId}`;
      const d = byDepartment.get(dk) ?? {
        departmentName: r.departmentName,
        locationName: r.locationName,
        opening: 0,
        inward: 0,
        cartonsReceived: 0,
        cartonsOpened: 0,
        outward: 0,
        damaged: 0,
        closing: 0,
      };
      d.opening += r.openingStockBalance;
      d.inward += r.inwardQty;
      d.cartonsReceived += r.cartonsReceived;
      d.cartonsOpened += r.cartonsOpened;
      d.outward += r.outwardQty;
      d.damaged += r.damagedQty;
      d.closing += r.closingStock;
      byDepartment.set(dk, d);

      const lk = String(r.locationId);
      const l = byLocation.get(lk) ?? {
        locationName: r.locationName,
        opening: 0,
        inward: 0,
        cartonsReceived: 0,
        cartonsOpened: 0,
        outward: 0,
        damaged: 0,
        closing: 0,
      };
      l.opening += r.openingStockBalance;
      l.inward += r.inwardQty;
      l.cartonsReceived += r.cartonsReceived;
      l.cartonsOpened += r.cartonsOpened;
      l.outward += r.outwardQty;
      l.damaged += r.damagedQty;
      l.closing += r.closingStock;
      byLocation.set(lk, l);
    }

    return {
      from: fromDate,
      to: toDate,
      daily,
      departmentWise: [...byDepartment.values()],
      locationWise: [...byLocation.values()],
    };
  }

  static async exportExcel(
    user: AuthUser,
    filters: { from?: string; to?: string; locationId?: number; departmentId?: number } = {},
  ): Promise<Buffer> {
    const report = await this.getReports(user, filters);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Department Stock');
    ws.addRow([
      'Date',
      'Store',
      'Department',
      'Section',
      'Unit',
      'Opening Stock Balance',
      'Inward Qty',
      'Cartons Received',
      'Cartons Opened (Separate)',
      'Items Opened (Separate)',
      'Outward Qty',
      'Damaged Qty',
      'Closing Stock',
      'Verification',
    ]);
    for (const r of report.daily) {
      ws.addRow([
        r.stockDate,
        r.locationName,
        r.departmentName,
        r.sectionName ?? 'All',
        r.unit,
        r.openingStockBalance,
        r.inwardQty,
        r.cartonsReceived,
        r.cartonsOpened,
        r.itemsOpenedFromCartons,
        r.outwardQty,
        r.damagedQty,
        r.closingStock,
        r.verificationStatus,
      ]);
    }
    const transfers = await StockTransferService.forReport(user, { ...filters, from: report.from, to: report.to });
    const ts = wb.addWorksheet('Transfers');
    ts.addRow([
      'Transfer No.', 'Sent On', 'From Store', 'From Department', 'From Section', 'To Store', 'To Department', 'To Section', 'Unit',
      'Parcels Sent', 'Pieces Sent', 'Status', 'Parcels Received', 'Good Pieces', 'Damaged Pieces', 'Missing Pieces',
      'Received On', 'Received By', 'Sent By', 'LR / Vehicle', 'Note', 'Invoice No.',
    ]);
    ts.getRow(1).font = { bold: true };
    for (const t of transfers) {
      ts.addRow([
        t.transferNo, formatLocal(t.sentAt), t.from.locationName, t.from.departmentName, t.from.sectionName ?? '', t.to.locationName, t.to.departmentName, t.to.sectionName ?? '', t.unit,
        t.parcelsSent, t.piecesSent, TRANSFER_STATUS_LABEL[t.status], t.parcelsReceived ?? '', t.piecesReceived ?? '', t.piecesDamaged ?? '', t.piecesMissing ?? '',
        t.receivedAt ? formatLocal(t.receivedAt) : '', t.receivedByName ?? '', t.sentByName, t.lrNumber ?? '', t.differenceNote ?? t.cancelReason ?? '', t.invoiceNo ?? '',
      ]);
    }
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  static async exportPdf(
    user: AuthUser,
    filters: { from?: string; to?: string; locationId?: number; departmentId?: number } = {},
  ): Promise<Buffer> {
    const report = await this.getReports(user, filters);
    const transfers = await StockTransferService.forReport(user, { ...filters, from: report.from, to: report.to });
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(14).text('BSC Textiles - Department-Wise Daily Stock Report', { align: 'left' });
      doc.fontSize(9).text(`Period: ${report.from} to ${report.to}  |  Note: Stock Opened is tracked separately and not subtracted from Closing Stock.`);
      doc.moveDown(0.75);

      for (const r of report.daily.slice(0, 60)) {
        doc
          .fontSize(8)
          .text(
            `${r.stockDate} | ${r.locationCode} | ${r.departmentName} (${r.unit}) | Open: ${r.openingStockBalance} | In: ${r.inwardQty} (${r.cartonsReceived} ctns) | Opened: ${r.itemsOpenedFromCartons} (${r.cartonsOpened} ctns) | Out: ${r.outwardQty} | Dmg: ${r.damagedQty} | Close: ${r.closingStock} | ${r.verificationStatus}`,
          );
      }
      doc.moveDown(1).fontSize(12).text('Parcels between stores and departments');
      doc.moveDown(0.4).fontSize(8);
      if (transfers.length === 0) doc.text('No parcels in this period.');
      for (const t of transfers.slice(0, PDF_TRANSFER_ROWS)) {
        const result = t.piecesReceived === null
          ? TRANSFER_STATUS_LABEL[t.status]
          : `${TRANSFER_STATUS_LABEL[t.status]} | Good: ${t.piecesReceived} | Dmg: ${t.piecesDamaged} | Missing: ${t.piecesMissing}`;
        doc.text(`${t.transferNo} | ${formatLocal(t.sentAt)} | ${placeName(t.from)} -> ${placeName(t.to)} | ${t.invoiceNo ? `Invoice ${t.invoiceNo}, ` : ''}${t.parcelsSent > 0 ? `${t.parcelsSent} parcels, ` : ''}${t.piecesSent} ${t.unit} | ${result}`);
      }
      if (transfers.length > PDF_TRANSFER_ROWS) doc.text(`${transfers.length - PDF_TRANSFER_ROWS} more in the Excel export.`);
      doc.end();
    });
  }
}
