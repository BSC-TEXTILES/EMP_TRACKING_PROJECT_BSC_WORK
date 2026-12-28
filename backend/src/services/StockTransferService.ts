import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { nextSequence, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { BILLER_ROLE } from '../lib/billing.js';
import { dayBounds, toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, rawAllowedLocationIds, structuralScope } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { DepartmentStockService, canVerifyStock } from './DepartmentStockService.js';
import { NotificationService } from './NotificationService.js';

export type TransferStatus = 'in_transit' | 'received' | 'received_with_difference' | 'cancelled';
export const TRANSFER_STATUSES = ['in_transit', 'received', 'received_with_difference', 'cancelled'] as const;
export const TRANSFER_STATUS_LABEL: Record<TransferStatus, string> = {
  in_transit: 'On the way',
  received: 'Received',
  received_with_difference: 'Received with a difference',
  cancelled: 'Cancelled',
};

/** A parcel still on the way after this many days is late. */
const LATE_DAYS = 2;
const LIST_LIMIT = 300;

export interface PlaceInput { locationId: number; departmentId: number; sectionId?: number | null }
export interface TransferFilters {
  from?: string;
  to?: string;
  fromLocationId?: number;
  toLocationId?: number;
  /** Either side, for the reports. */
  locationId?: number;
  departmentId?: number;
  status?: TransferStatus;
  direction?: 'in' | 'out';
  /** Parcels still on the way are listed whatever the dates. */
  includeOpen?: boolean;
}

interface Place extends PlaceInput { floorId: number | null }
interface NamedPlace { locationId: number; locationName: string; departmentId: number; departmentName: string; sectionId: number | null; sectionName: string | null }

/** What the user may touch. null means no limit at that level. */
interface StockAccess {
  locations: number[] | null;
  floors: number[] | null;
  departments: number[] | null;
  sections: number[] | null;
  /** Departments the user's own sections belong to. */
  sectionDepartments: number[];
}

export const placeName = (p: { locationName: string; departmentName: string; sectionName: string | null }) =>
  [p.locationName, p.departmentName, p.sectionName].filter(Boolean).join(', ');

export function canManageStock(user: AuthUser): boolean {
  return user.roleSlug === 'super_admin' || user.permissions.includes('*') || user.permissions.includes('stock.manage');
}

/** Reading any stock needs a stock permission or full administrator access. */
export function canViewStock(user: AuthUser): boolean {
  return canManageStock(user) || (user.roleLevel ?? 0) >= 80 || user.permissions.includes('stock.view') || user.permissions.includes('stock.verify');
}

async function accessOf(user: AuthUser, locations: number[] | null): Promise<StockAccess> {
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  const parents = sectionIds
    ? await query<{ department_id: number }>('SELECT DISTINCT department_id FROM mall_sections WHERE department_id IS NOT NULL AND id IN (?)', [sectionIds])
    : [];
  return { locations, floors: floorIds, departments: departmentIds, sections: sectionIds, sectionDepartments: parents.map((r) => Number(r.department_id)) };
}

/** Everything about one place except its section. */
function coversDepartment(a: StockAccess, p: Place): boolean {
  if (a.locations && !a.locations.includes(p.locationId)) return false;
  if (a.floors && p.floorId && !a.floors.includes(p.floorId)) return false;
  if (a.departments && !a.departments.includes(p.departmentId)) return false;
  return !a.sections || a.sectionDepartments.includes(p.departmentId);
}

const covers = (a: StockAccess, p: Place) => coversDepartment(a, p) && (!a.sections || (p.sectionId ? a.sections.includes(p.sectionId) : false));
/** A parcel sent to a department without a section may be received by any section head of it. */
const canReceiveAt = (a: StockAccess, p: Place) => coversDepartment(a, p) && (!a.sections || !p.sectionId || a.sections.includes(p.sectionId));

/** The same rules as above, as SQL over one side of a transfer. */
function sideSql(a: StockAccess, side: 'from' | 'to'): { sql: string; params: unknown[] } {
  const dept = side === 'from' ? 'fd' : 'td';
  const parts = ['1 = 1'];
  const params: unknown[] = [];
  const within = (column: string, ids: number[]) => {
    if (ids.length === 0) parts.push('1 = 0');
    else { parts.push(`${column} IN (?)`); params.push(ids); }
  };
  if (a.locations) within(`t.${side}_location_id`, a.locations);
  if (a.floors) { parts.push(`(${dept}.floor_id IS NULL OR ${dept}.floor_id IN (?))`); params.push(a.floors); }
  if (a.departments) within(`t.${side}_department_id`, a.departments);
  if (a.sections) {
    within(`t.${side}_department_id`, a.sectionDepartments);
    parts.push(side === 'to'
      // Once received, a parcel belongs to the section that took it in.
      ? "(t.to_section_id IN (?) OR t.received_section_id IN (?) OR (t.to_section_id IS NULL AND t.status IN ('in_transit','cancelled')))"
      : 't.from_section_id IN (?)');
    params.push(a.sections);
    if (side === 'to') params.push(a.sections);
  }
  return { sql: `(${parts.join(' AND ')})`, params };
}

const FROM_SQL = `
  FROM department_stock_transfers t
  LEFT JOIN locations fl ON fl.id = t.from_location_id
  LEFT JOIN departments fd ON fd.id = t.from_department_id
  LEFT JOIN mall_sections fs ON fs.id = t.from_section_id
  LEFT JOIN locations tl ON tl.id = t.to_location_id
  LEFT JOIN departments td ON td.id = t.to_department_id
  LEFT JOIN mall_sections ts ON ts.id = COALESCE(t.to_section_id, t.received_section_id)
  LEFT JOIN employees sb ON sb.id = t.sent_by
  LEFT JOIN employees rb ON rb.id = t.received_by
  LEFT JOIN employees cb ON cb.id = t.cancelled_by`;
const SELECT_SQL = `
  SELECT t.*, fl.name AS from_location_name, fd.name AS from_department_name, fd.floor_id AS from_floor_id, fs.name AS from_section_name,
         tl.name AS to_location_name, td.name AS to_department_name, td.floor_id AS to_floor_id, ts.name AS to_section_name,
         sb.full_name AS sent_by_name, rb.full_name AS received_by_name, cb.full_name AS cancelled_by_name,
         (t.status = 'in_transit' AND t.sent_at < NOW(3) - INTERVAL ${LATE_DAYS} DAY) AS is_late ${FROM_SQL}`;

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

function placeOf(r: Row, side: 'from' | 'to'): Place & NamedPlace {
  return {
    locationId: Number(r[`${side}_location_id`]),
    locationName: str(r[`${side}_location_name`]) ?? 'Removed store',
    departmentId: Number(r[`${side}_department_id`]),
    departmentName: str(r[`${side}_department_name`]) ?? 'Removed department',
    sectionId: num(r[`${side}_section_id`]),
    sectionName: str(r[`${side}_section_name`]),
    floorId: num(r[`${side}_floor_id`]),
  };
}

function toTransfer(r: Row) {
  const { floorId: _f, ...from } = placeOf(r, 'from');
  const { floorId: _t, ...to } = placeOf(r, 'to');
  return {
    id: Number(r.id),
    transferNo: String(r.transfer_no),
    from,
    to,
    parcelsSent: Number(r.parcels_sent),
    piecesSent: Number(r.pieces_sent),
    unit: String(r.unit),
    invoiceNo: str(r.invoice_no),
    lrNumber: str(r.lr_number),
    remarks: str(r.remarks),
    status: String(r.status) as TransferStatus,
    isLate: Boolean(Number(r.is_late)),
    sentByName: str(r.sent_by_name) ?? 'Unknown',
    sentAt: toIso(String(r.sent_at)),
    parcelsReceived: num(r.parcels_received),
    piecesReceived: num(r.pieces_received),
    piecesDamaged: num(r.pieces_damaged),
    piecesMissing: num(r.pieces_missing),
    receivedByName: str(r.received_by_name),
    receivedAt: r.received_at ? toIso(String(r.received_at)) : null,
    differenceNote: str(r.difference_note),
    cancelledByName: str(r.cancelled_by_name),
    cancelledAt: r.cancelled_at ? toIso(String(r.cancelled_at)) : null,
    cancelReason: str(r.cancel_reason),
  };
}

function mayCancel(user: AuthUser, access: StockAccess, r: Row): boolean {
  if (r.status !== 'in_transit' || !canManageStock(user)) return false;
  if (Number(r.sent_by) === user.id) return true;
  // A manager of the sending store, not another head in it.
  return canVerifyStock(user) && covers(access, placeOf(r, 'from'));
}

const round = (n: number) => Math.round(n * 100) / 100;
const amounts = (parcels: number, pieces: number, unit: string) =>
  `${parcels > 0 ? `${parcels} parcel${parcels === 1 ? '' : 's'}, ` : ''}${pieces} ${unit === 'pcs' ? 'pieces' : unit}`;

export class StockTransferService {
  private static assertView(user: AuthUser): void {
    if (!canViewStock(user)) throw ApiError.forbidden('You do not have permission to see department stock.');
  }

  private static assertManage(user: AuthUser): void {
    if (!canManageStock(user)) throw ApiError.forbidden('You do not have permission to send or receive stock.');
  }

  /** Names only, so a head can pick any store without gaining access to it. */
  static async destinations(user: AuthUser) {
    this.assertView(user);
    const [stores, departments, sections] = await Promise.all([
      query<{ id: number; name: string }>("SELECT id, name FROM locations WHERE is_active = 1 AND code <> 'ALL' ORDER BY name"),
      query<{ id: number; name: string; location_id: number }>(
        'SELECT d.id, d.name, d.location_id FROM departments d JOIN locations l ON l.id = d.location_id AND l.is_active = 1 WHERE d.is_active = 1 ORDER BY d.name'),
      query<{ id: number; name: string; department_id: number }>(
        `SELECT s.id, s.name, s.department_id FROM mall_sections s JOIN departments d ON d.id = s.department_id AND d.is_active = 1
         LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.is_active = 1 AND COALESCE(s.location_id, f.location_id, d.location_id) = d.location_id ORDER BY s.name`),
    ]);
    return {
      stores: stores.map((r) => ({ id: Number(r.id), name: r.name })),
      departments: departments.map((r) => ({ id: Number(r.id), name: r.name, storeId: Number(r.location_id) })),
      sections: sections.map((r) => ({ id: Number(r.id), name: r.name, departmentId: Number(r.department_id) })),
    };
  }

  /** Checks that store, department and section exist, are active and belong together. */
  private static async loadPlace(input: PlaceInput, side: 'sending' | 'receiving'): Promise<Place & NamedPlace & { locationCode: string }> {
    const store = await queryOne<{ name: string; code: string }>("SELECT name, code FROM locations WHERE id = ? AND is_active = 1 AND code <> 'ALL'", [input.locationId]);
    if (!store) throw ApiError.badRequest(`Choose an active ${side} store.`);
    const department = await queryOne<{ name: string; floor_id: number | null }>(
      `SELECT name, floor_id FROM departments WHERE id = ? AND is_active = 1 AND ${side === 'sending' ? '(location_id = ? OR location_id IS NULL)' : 'location_id = ?'}`,
      [input.departmentId, input.locationId]);
    if (!department) throw ApiError.badRequest(`The ${side} department does not belong to ${store.name}.`);
    let sectionName: string | null = null;
    if (input.sectionId) {
      const section = await queryOne<{ name: string }>('SELECT name FROM mall_sections WHERE id = ? AND department_id = ? AND is_active = 1', [input.sectionId, input.departmentId]);
      if (!section) throw ApiError.badRequest(`The ${side} section does not belong to ${department.name}.`);
      sectionName = section.name;
    }
    return {
      locationId: input.locationId, locationName: store.name, locationCode: store.code,
      departmentId: input.departmentId, departmentName: department.name, floorId: num(department.floor_id),
      sectionId: input.sectionId ?? null, sectionName,
    };
  }

  static async send(
    user: AuthUser,
    input: { from: PlaceInput; to: PlaceInput; invoiceNo?: string | null; parcels?: number; pieces: number; unit?: string; lrNumber?: string | null; remarks?: string | null },
    ip?: string,
  ) {
    this.assertManage(user);
    // 0 means the parcels were not counted; the invoice then says which goods these are.
    const parcels = input.parcels ?? 0;
    const invoiceNo = input.invoiceNo?.trim().toUpperCase() || null;
    if (parcels === 0 && !invoiceNo) throw ApiError.badRequest('Enter the invoice number.');
    const [from, access] = await Promise.all([this.loadPlace(input.from, 'sending'), rawAllowedLocationIds(user).then((l) => accessOf(user, l))]);
    if (!coversDepartment(access, from)) throw ApiError.forbidden('You can only send stock from your own section or department.');
    if (!covers(access, from)) throw ApiError.forbidden(from.sectionId ? 'You can only send stock from your own section.' : 'Choose which of your sections is sending.');
    const to = await this.loadPlace(input.to, 'receiving');
    if (from.locationId === to.locationId && from.departmentId === to.departmentId && from.sectionId === to.sectionId) {
      throw ApiError.badRequest('This is the place it is being sent from. Choose another department or section.');
    }
    const stockDate = today();
    const day = stockDate.replace(/-/g, '').slice(2);

    const result = await transaction(async (conn) => {
      const sequence = await nextSequence(conn, `stock_transfer_seq_${from.locationCode}_${day}`);
      const transferNo = `TRF-${from.locationCode}-${day}-${String(sequence).padStart(4, '0')}`.toUpperCase();
      const unit = (input.unit || 'pcs').trim().toLowerCase();
      const [res] = await conn.query<ResultSetHeader>(
        `INSERT INTO department_stock_transfers
         (transfer_no, from_location_id, from_department_id, from_section_id, to_location_id, to_department_id, to_section_id,
          parcels_sent, pieces_sent, unit, invoice_no, lr_number, remarks, sent_by, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))`,
        [transferNo, from.locationId, from.departmentId, from.sectionId, to.locationId, to.departmentId, to.sectionId,
          parcels, input.pieces, unit, invoiceNo, input.lrNumber?.trim() || null, input.remarks?.trim() || null, user.id],
      );
      const { closingStock } = await DepartmentStockService.postOutward(conn, user.id, {
        stockDate, locationId: from.locationId, floorId: from.floorId, departmentId: from.departmentId, sectionId: from.sectionId, unit,
        quantity: input.pieces, cartonsCount: parcels, destinationDepartmentId: to.departmentId, destinationName: placeName(to).slice(0, 160),
        referenceNo: transferNo, remarks: input.remarks?.trim() || null, transferId: res.insertId,
      });
      return { id: Number(res.insertId), transferNo, closingStock, unit };
    }, { retryDeadlocks: true });

    await recordAudit({ actorId: user.id, action: 'stock_transfer.sent', entityType: 'department_stock_transfer', entityId: result.id, after: { ...input, transferNo: result.transferNo }, ip });
    await this.tellDestination(user, to, {
      type: 'stock_transfer_sent',
      title: `Parcels coming from ${from.locationName}`,
      body: `${result.transferNo}: ${amounts(parcels, input.pieces, result.unit)}${invoiceNo ? `, invoice ${invoiceNo},` : ''} from ${placeName(from)}. Receive them when they arrive.`,
    });
    this.refresh();
    return result;
  }

  static async receive(
    user: AuthUser,
    id: number,
    input: { parcels: number; goodPieces: number; damagedPieces: number; sectionId?: number | null; note?: string | null },
    ip?: string,
  ) {
    this.assertManage(user);
    const access = await accessOf(user, await rawAllowedLocationIds(user));
    const note = input.note?.trim() || null;

    const result = await transaction(async (conn) => {
      // The lock makes a second receive wait, then find the parcel already closed.
      const [locked] = await conn.query<RowDataPacket[]>('SELECT id FROM department_stock_transfers WHERE id = ? FOR UPDATE', [id]);
      if (locked.length === 0) throw ApiError.notFound('This parcel no longer exists.');
      const [[row]] = await conn.query<RowDataPacket[]>(`${SELECT_SQL} WHERE t.id = ?`, [id]);
      const from = placeOf(row, 'from');
      const to = placeOf(row, 'to');
      if (!canReceiveAt(access, to)) throw ApiError.forbidden('These parcels are for another section or store.');
      if (row.status !== 'in_transit') {
        throw ApiError.conflict(row.status === 'cancelled' ? 'The sender cancelled these parcels.' : `${row.transfer_no} was already received by ${row.received_by_name ?? 'someone else'}.`);
      }

      let sectionId = to.sectionId;
      if (!sectionId && input.sectionId) {
        const [sections] = await conn.query<RowDataPacket[]>('SELECT id FROM mall_sections WHERE id = ? AND department_id = ? AND is_active = 1', [input.sectionId, to.departmentId]);
        if (sections.length === 0) throw ApiError.badRequest('That section does not belong to this department.');
        sectionId = input.sectionId;
      }
      if (access.sections && (!sectionId || !access.sections.includes(sectionId))) throw ApiError.forbidden('Choose one of your own sections to receive into.');
      if (from.locationId === to.locationId && from.departmentId === to.departmentId && from.sectionId === sectionId) {
        throw ApiError.badRequest('These parcels came from this section. Another section must receive them.');
      }

      const sent = Number(row.pieces_sent);
      const arrived = round(input.goodPieces + input.damagedPieces);
      if (arrived > sent) throw ApiError.badRequest(`Good and damaged pieces together cannot be more than the ${sent} sent.`);
      if (input.parcels > Number(row.parcels_sent)) throw ApiError.badRequest(`Only ${row.parcels_sent} parcels were sent.`);
      const missing = round(sent - arrived);
      if ((input.damagedPieces > 0 || missing > 0) && !note) throw ApiError.badRequest('Write a note about the damaged or missing pieces.');
      const different = input.damagedPieces > 0 || missing > 0 || input.parcels !== Number(row.parcels_sent);

      const place = {
        stockDate: today(), locationId: to.locationId, floorId: to.floorId, departmentId: to.departmentId, sectionId,
        unit: String(row.unit), transferId: id, remarks: note,
      };
      if (arrived > 0 || input.parcels > 0) {
        await DepartmentStockService.postInward(conn, user.id, {
          ...place, itemsReceived: arrived, cartonsReceived: input.parcels, supplierName: placeName(from).slice(0, 160), referenceNo: String(row.transfer_no),
        });
      }
      if (input.damagedPieces > 0) {
        await DepartmentStockService.postDamaged(conn, user.id, {
          ...place, quantity: input.damagedPieces, damageReason: `Damaged on the way: ${note}`.slice(0, 255), referenceNo: String(row.transfer_no),
        });
      }
      const status: TransferStatus = different ? 'received_with_difference' : 'received';
      await conn.query(
        `UPDATE department_stock_transfers
         SET status = ?, parcels_received = ?, pieces_received = ?, pieces_damaged = ?, pieces_missing = ?, received_section_id = ?,
             received_by = ?, received_at = NOW(3), difference_note = ? WHERE id = ?`,
        [status, input.parcels, input.goodPieces, input.damagedPieces, missing, sectionId, user.id, note, id],
      );
      return { row, to, status, missing };
    }, { retryDeadlocks: true });

    const { row, to, status, missing } = result;
    await recordAudit({ actorId: user.id, action: 'stock_transfer.received', entityType: 'department_stock_transfer', entityId: id, after: { ...input, status, missing }, ip });
    const problems = [input.damagedPieces > 0 && `${input.damagedPieces} damaged`, missing > 0 && `${missing} missing`].filter(Boolean).join(' and ');
    await this.tell(user, [Number(row.sent_by)], {
      type: 'stock_transfer_received',
      title: problems ? `Parcels received at ${to.locationName}: ${problems}` : `Parcels received at ${to.locationName}`,
      body: `${row.transfer_no}: ${input.goodPieces} of ${Number(row.pieces_sent)} pieces arrived in good condition${problems ? `, ${problems}. ${note}` : '.'}`,
      priority: problems ? 'high' : 'normal',
    });
    this.refresh();
    return { id, status, piecesMissing: missing };
  }

  static async cancel(user: AuthUser, id: number, reason: string, ip?: string) {
    this.assertManage(user);
    const access = await accessOf(user, await rawAllowedLocationIds(user));
    const row = await transaction(async (conn) => {
      const [locked] = await conn.query<RowDataPacket[]>('SELECT id FROM department_stock_transfers WHERE id = ? FOR UPDATE', [id]);
      if (locked.length === 0) throw ApiError.notFound('This parcel no longer exists.');
      const [[current]] = await conn.query<RowDataPacket[]>(`${SELECT_SQL} WHERE t.id = ?`, [id]);
      if (!mayCancel(user, access, { ...current, status: 'in_transit' })) throw ApiError.forbidden('Only the sender or a manager of the sending store can cancel.');
      if (current.status !== 'in_transit') {
        throw ApiError.conflict(current.status === 'cancelled' ? 'These parcels are already cancelled.' : 'These parcels are already received, so they cannot be cancelled.');
      }
      const from = placeOf(current, 'from');
      // Back in as today's inward entry. The day they were sent stays as it was.
      await DepartmentStockService.postInward(conn, user.id, {
        stockDate: today(), locationId: from.locationId, floorId: from.floorId, departmentId: from.departmentId, sectionId: from.sectionId,
        unit: String(current.unit), itemsReceived: Number(current.pieces_sent), cartonsReceived: 0, supplierName: 'Returned: sending cancelled',
        referenceNo: String(current.transfer_no), remarks: reason, transferId: id,
      });
      await conn.query("UPDATE department_stock_transfers SET status = 'cancelled', cancelled_by = ?, cancelled_at = NOW(3), cancel_reason = ? WHERE id = ?", [user.id, reason, id]);
      return current;
    }, { retryDeadlocks: true });

    await recordAudit({ actorId: user.id, action: 'stock_transfer.cancelled', entityType: 'department_stock_transfer', entityId: id, after: { reason }, ip });
    await this.tellDestination(user, placeOf(row, 'to'), {
      type: 'stock_transfer_cancelled',
      title: `Parcels from ${row.from_location_name} cancelled`,
      body: `${row.transfer_no} is not coming. Reason: ${reason}`,
    });
    // A manager may cancel a head's parcel. The head has the goods, so they must know.
    await this.tell(user, [Number(row.sent_by)], {
      type: 'stock_transfer_cancelled',
      title: `Your parcels to ${row.to_location_name} were cancelled`,
      body: `${row.transfer_no} was cancelled by ${user.fullName}. The pieces are back in your stock. Reason: ${reason}`,
    });
    this.refresh();
    return { id, status: 'cancelled' as const };
  }

  // ------------------------------------------------------------------ Lists and totals

  private static async visible(user: AuthUser, f: TransferFilters) {
    this.assertView(user);
    const access = await accessOf(user, await allowedLocationIds(user));
    const out = sideSql(access, 'from');
    const into = sideSql(access, 'to');
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, ...values: unknown[]) => { where.push(sql); params.push(...values); };
    if (f.direction === 'out') add(out.sql, ...out.params);
    else if (f.direction === 'in') add(into.sql, ...into.params);
    else add(`(${out.sql} OR ${into.sql})`, ...out.params, ...into.params);
    if (f.fromLocationId) add('t.from_location_id = ?', f.fromLocationId);
    if (f.toLocationId) add('t.to_location_id = ?', f.toLocationId);
    if (f.locationId) add('(t.from_location_id = ? OR t.to_location_id = ?)', f.locationId, f.locationId);
    if (f.departmentId) add('(t.from_department_id = ? OR t.to_department_id = ?)', f.departmentId, f.departmentId);
    if (f.status) add('t.status = ?', f.status);
    const range: string[] = [];
    const rangeParams: unknown[] = [];
    if (f.from) { range.push('t.sent_at >= ?'); rangeParams.push(dayBounds(f.from).start); }
    if (f.to) { range.push('t.sent_at < ?'); rangeParams.push(dayBounds(f.to).end); }
    if (range.length > 0) add(f.includeOpen ? `((${range.join(' AND ')}) OR t.status = 'in_transit')` : range.join(' AND '), ...rangeParams);
    return { access, out, into, where: where.join(' AND '), params };
  }

  static async list(user: AuthUser, filters: TransferFilters = {}) {
    const { where, params } = await this.visible(user, filters);
    const rows = await query<Row>(`${SELECT_SQL} WHERE ${where} ORDER BY t.sent_at DESC, t.id DESC LIMIT ${LIST_LIMIT}`, params);
    // Buttons follow the person's real access, not the store picked in the header.
    const access = await accessOf(user, await rawAllowedLocationIds(user));
    return rows.map((r) => {
      const to = placeOf(r, 'to');
      const canReceive = r.status === 'in_transit' && canManageStock(user) && canReceiveAt(access, to);
      return { ...toTransfer(r), canReceive, mustChooseSection: canReceive && !to.sectionId && access.sections !== null, canCancel: mayCancel(user, access, r) };
    });
  }

  /** Every transfer of the period for the Excel and PDF files. */
  static async forReport(user: AuthUser, filters: TransferFilters) {
    const { where, params } = await this.visible(user, filters);
    return (await query<Row>(`${SELECT_SQL} WHERE ${where} ORDER BY t.sent_at DESC, t.id DESC`, params)).map(toTransfer);
  }

  static async summary(user: AuthUser, filters: Pick<TransferFilters, 'from' | 'to'>) {
    const { access, out, into } = await this.visible(user, {});
    const day = dayBounds(today());
    const start = filters.from ? dayBounds(filters.from).start : '1970-01-01';
    const end = filters.to ? dayBounds(filters.to).end : '9999-12-31';
    const open = "t.status = 'in_transit'";
    const inPeriod = 't.sent_at >= ? AND t.sent_at < ?';
    const total = (condition: string, column: string) => `COALESCE(SUM(CASE WHEN ${condition} THEN ${column} ELSE 0 END), 0)`;

    const one = async (side: { sql: string; params: unknown[] }, condition: string, extra: unknown[], pieces = 't.pieces_sent', parcels = 't.parcels_sent') => {
      const r = await queryOne<Row>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(${parcels}), 0) AS parcels, COALESCE(SUM(${pieces}), 0) AS pieces ${FROM_SQL} WHERE ${side.sql} AND ${condition}`,
        [...side.params, ...extra]);
      return { transfers: Number(r?.n ?? 0), parcels: Number(r?.parcels ?? 0), pieces: Number(r?.pieces ?? 0) };
    };
    const either = { sql: `(${out.sql} OR ${into.sql})`, params: [...out.params, ...into.params] };
    const [onTheWayOut, onTheWayIn, receivedToday, difference, late, sending, receiving, stores] = await Promise.all([
      one(out, open, []),
      one(into, open, []),
      one(into, 't.received_at >= ? AND t.received_at < ?', [day.start, day.end], 't.pieces_received + t.pieces_damaged', 't.parcels_received'),
      one(either, `t.status = 'received_with_difference' AND ${inPeriod}`, [start, end], 't.pieces_damaged + t.pieces_missing', 'GREATEST(t.parcels_sent - t.parcels_received, 0)'),
      one(either, `${open} AND t.sent_at < NOW(3) - INTERVAL ${LATE_DAYS} DAY`, []),
      query<Row>(
        `SELECT t.from_location_id AS id,
                ${total(`t.status <> 'cancelled' AND ${inPeriod}`, 't.pieces_sent')} AS sent, ${total(`t.status <> 'cancelled' AND ${inPeriod}`, 't.parcels_sent')} AS sent_parcels,
                ${total(open, 't.pieces_sent')} AS way_out, ${total(open, 't.parcels_sent')} AS way_out_parcels
         ${FROM_SQL} WHERE ${out.sql} GROUP BY t.from_location_id`, [start, end, start, end, ...out.params]),
      query<Row>(
        `SELECT t.to_location_id AS id,
                ${total(`t.received_at IS NOT NULL AND ${inPeriod}`, 't.pieces_received + t.pieces_damaged')} AS received, ${total(`t.received_at IS NOT NULL AND ${inPeriod}`, 't.parcels_received')} AS received_parcels,
                ${total(`t.received_at IS NOT NULL AND ${inPeriod}`, 't.pieces_missing')} AS missing,
                ${total(open, 't.pieces_sent')} AS way_in, ${total(open, 't.parcels_sent')} AS way_in_parcels
         ${FROM_SQL} WHERE ${into.sql} GROUP BY t.to_location_id`, [start, end, start, end, start, end, ...into.params]),
      access.locations && access.locations.length === 0
        ? Promise.resolve([])
        : query<{ id: number; name: string }>(
          `SELECT id, name FROM locations WHERE code <> 'ALL' AND is_active = 1 ${access.locations ? 'AND id IN (?)' : ''} ORDER BY name`, access.locations ? [access.locations] : []),
    ]);
    const sendingBy = new Map(sending.map((r) => [Number(r.id), r]));
    const receivingBy = new Map(receiving.map((r) => [Number(r.id), r]));
    const pair = (r: Row | undefined, key: string) => ({ pieces: Number(r?.[key] ?? 0), parcels: Number(r?.[`${key}_parcels`] ?? 0) });
    return {
      lateDays: LATE_DAYS,
      cards: { onTheWayOut, onTheWayIn, receivedToday, difference, late },
      stores: stores.map((s) => {
        const from = sendingBy.get(Number(s.id));
        const to = receivingBy.get(Number(s.id));
        return {
          locationId: Number(s.id), locationName: s.name,
          sent: pair(from, 'sent'), received: pair(to, 'received'), wayOut: pair(from, 'way_out'), wayIn: pair(to, 'way_in'), missingPieces: Number(to?.missing ?? 0),
        };
      }),
    };
  }

  // ------------------------------------------------------------------ Messages

  private static refresh(): void {
    broadcastEvent('mall:updated', { module: 'stock_transfer' });
  }

  /** The stock is already saved, so a failed message must not look like a failed parcel. */
  private static async tell(actor: AuthUser, employeeIds: number[], message: { type: string; title: string; body: string; priority?: 'normal' | 'high' }) {
    const ids = [...new Set(employeeIds)].filter((id) => id !== actor.id);
    if (ids.length === 0) return;
    try {
      const heads = new Set((await query<{ employee_id: number }>(
        "SELECT DISTINCT employee_id FROM supervisor_assignments WHERE is_active = 1 AND scope_type IN ('department','section') AND employee_id IN (?)", [ids])).map((r) => Number(r.employee_id)));
      const send = (to: number[], link: string) => NotificationService.notify({ ...message, employeeIds: to, link, actorId: actor.id });
      await send(ids.filter((id) => heads.has(id)), '/my-section/stock');
      await send(ids.filter((id) => !heads.has(id)), '/department-stock?tab=transit');
    } catch (error) {
      console.error('[stock-transfer] notification failed', (error as Error)?.message);
    }
  }

  /** Heads who can receive at this place, and the managers of its store. */
  private static async tellDestination(actor: AuthUser, to: PlaceInput, message: { type: string; title: string; body: string }) {
    const people = await query<{ id: number }>(
      `SELECT DISTINCT e.id FROM employees e JOIN roles hr ON hr.id = e.role_id AND hr.slug <> '${BILLER_ROLE}' JOIN supervisor_assignments sa ON sa.employee_id = e.id AND sa.is_active = 1
       LEFT JOIN mall_sections s ON s.id = sa.section_id
       WHERE e.status = 'active' AND sa.location_id = ?
         AND ((sa.scope_type = 'department' AND sa.department_id = ?) OR (sa.scope_type = 'section' AND s.department_id = ? AND (? IS NULL OR sa.section_id = ?)))
       UNION
       SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.status = 'active' AND r.slug IN ('store_manager','location_manager')
         AND (e.location_id = ? OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?))`,
      [to.locationId, to.departmentId, to.departmentId, to.sectionId ?? null, to.sectionId ?? null, to.locationId, to.locationId],
    ).catch((error) => { console.error('[stock-transfer] recipients', (error as Error)?.message); return []; });
    await this.tell(actor, people.map((p) => Number(p.id)), message);
  }
}
