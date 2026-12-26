import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
let bel: number;
let dav: number;
let from: Unit; // Belagavi sarees, the sender
let to: Unit; // Davanagere sarees, the receiver
let kids: Unit; // another department in Davanagere
const who: Record<string, { id: number; agent: Agent }> = {};

const base = '/api/department-stock/transfers';
const fromPlace = () => ({ locationId: bel, departmentId: from.department_id, sectionId: from.id });
const toPlace = (section: number | null = to.id) => ({ locationId: dav, departmentId: to.department_id, sectionId: section });
const send = (agent: Agent, more: Record<string, unknown> = {}) => agent.post(base).send({ from: fromPlace(), to: toPlace(), parcels: 2, pieces: 10, ...more });
const receive = (agent: Agent, id: number, more: Record<string, unknown> = {}) => agent.post(`${base}/${id}/receive`).send({ parcels: 2, goodPieces: 10, damagedPieces: 0, ...more });
const cancel = (agent: Agent, id: number, reason = 'Wrong parcels') => agent.post(`${base}/${id}/cancel`).send({ reason });
const sent = async (more: Record<string, unknown> = {}) => {
  const res = await send(who.sender.agent, more);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as number;
};
async function stock(unit: Unit) {
  const row = await queryOne<Record<string, number>>('SELECT * FROM department_stock_daily WHERE stock_date = ? AND department_id = ? AND section_id = ?', [today(), unit.department_id, unit.id]);
  return { inward: Number(row?.inward_qty ?? 0), outward: Number(row?.outward_qty ?? 0), damaged: Number(row?.damaged_qty ?? 0), closing: Number(row?.closing_stock ?? 0), parcels: Number(row?.cartons_received ?? 0) };
}
const notices = (employeeId: number, type: string) => query<{ title: string; body: string; link: string; priority: string }>(
  'SELECT n.title, n.body, n.link, n.priority FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.notif_type = ? ORDER BY n.id DESC', [employeeId, type]);

beforeAll(async () => {
  await syncRbac();
  [bel, dav] = [await storeId('BEL'), await storeId('DAV')];
  [from, to, kids] = [await sectionOf(bel, 'Saree'), await sectionOf(dav, 'Saree'), await sectionOf(dav, 'Kids')];
  const add = async (key: string, role: string, store: number, unit?: { section?: number; department?: number }) => {
    const person = await addEmployee(role, { location: store });
    if (unit) await makeHead(person.id, store, unit);
    who[key] = { id: person.id, agent: await signIn(app, person.email) };
  };
  await add('sender', 'saree_section_supervisor', bel, { section: from.id });
  await add('receiver', 'saree_section_supervisor', dav, { section: to.id });
  await add('deptHead', 'saree_department_head', dav, { department: to.department_id });
  await add('kidsHead', 'kids_supervisor', dav, { section: kids.id });
  await add('belManager', 'store_manager', bel);
  await add('davManager', 'store_manager', dav);
  await add('employee', 'employee', dav);
  await add('admin', 'super_admin', dav);
  const opening = await who.sender.agent.post('/api/department-stock/opening').send({ stockDate: today(), ...fromPlace(), openingQuantity: 1000 });
  expect(opening.status, JSON.stringify(opening.body)).toBe(201);
});
afterAll(async () => { await closePool(); });

describe('Parcels between stores', () => {
  it('migration 091 only adds, and both copies are safe to run again', async () => {
    const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations/091_stock_transfers.sql'), 'utf8');
    expect(() => assertNonDestructive('091_stock_transfers.sql', sql)).not.toThrow();
    const columns = () => query<{ TABLE_NAME: string; COLUMN_NAME: string; COLUMN_TYPE: string }>(
      "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('department_stock_transfers','department_stock_transactions') ORDER BY 1, ORDINAL_POSITION");
    const before = await columns();
    const mysql = await import('mysql2/promise');
    const conn = await mysql.createConnection({ uri: process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL, multipleStatements: true });
    await conn.query(sql);
    await conn.query(sql);
    await conn.end();
    await ensureStoreOpsSchema();
    expect(await columns()).toEqual(before);
    // The mirror on its own builds the same table.
    await execute('RENAME TABLE department_stock_transfers TO transfers_kept');
    await ensureStoreOpsSchema();
    expect(await columns()).toEqual(before);
    await execute('DROP TABLE department_stock_transfers');
    await execute('RENAME TABLE transfers_kept TO department_stock_transfers');
  });

  it('sending reduces the sender only, receiving adds to the receiver', async () => {
    const [s0, r0] = [await stock(from), await stock(to)];
    const res = await send(who.sender.agent, { parcels: 3, pieces: 40, lrNumber: 'KA-22-1234' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.transferNo).toMatch(new RegExp(`^TRF-BEL-${today().slice(2).replace(/-/g, '')}-\\d{4}$`));
    expect(await stock(from)).toMatchObject({ outward: s0.outward + 40, closing: s0.closing - 40 });
    expect(await stock(to)).toEqual(r0);
    expect((await notices(who.receiver.id, 'stock_transfer_sent'))[0]).toMatchObject({ title: 'Parcels coming from Belagavi', link: '/my-section/stock' });
    expect((await notices(who.deptHead.id, 'stock_transfer_sent')).length).toBe(1);
    expect((await notices(who.davManager.id, 'stock_transfer_sent'))[0].link).toBe('/department-stock?tab=transit');
    for (const other of ['kidsHead', 'belManager', 'employee', 'sender']) expect(await notices(who[other].id, 'stock_transfer_sent'), other).toHaveLength(0);

    const got = await receive(who.receiver.agent, res.body.id, { parcels: 3, goodPieces: 40 });
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.body).toMatchObject({ status: 'received', piecesMissing: 0 });
    expect(await stock(to)).toEqual({ ...r0, inward: r0.inward + 40, closing: r0.closing + 40, parcels: r0.parcels + 3 });
    expect((await notices(who.sender.id, 'stock_transfer_received'))[0]).toMatchObject({ title: 'Parcels received at Davanagere', priority: 'normal' });
    const entries = (await who.receiver.agent.get(`/api/department-stock/transactions?from=${today()}&to=${today()}`)).body.transactions;
    expect(entries.find((t: { transferId: number }) => t.transferId === res.body.id)).toMatchObject({ txType: 'inward', supplierName: expect.stringContaining('Belagavi'), referenceNo: res.body.transferNo });
    // The same number typed in by hand would count the pieces twice.
    const typed = await who.receiver.agent.post('/api/department-stock/inward').send({ stockDate: today(), ...toPlace(), itemsReceived: 40, cartonsReceived: 3, supplierName: 'Belagavi', referenceNo: `${res.body.transferNo}` });
    expect(typed.status).toBe(409);
  });

  it('missing and damaged pieces need a note, and only good pieces stay in stock', async () => {
    const id = await sent();
    const r0 = await stock(to);
    expect((await receive(who.receiver.agent, id, { goodPieces: 9, damagedPieces: 2, note: 'x' })).status).toBe(400); // more than sent
    expect((await receive(who.receiver.agent, id, { parcels: 3 })).status).toBe(400);
    expect((await receive(who.receiver.agent, id, { goodPieces: 7, damagedPieces: 2 })).status).toBe(400); // no note
    expect((await receive(who.receiver.agent, id, { goodPieces: -1, damagedPieces: 2, note: 'x' })).status).toBe(400);
    expect(await stock(to)).toEqual(r0);
    const res = await receive(who.receiver.agent, id, { goodPieces: 7, damagedPieces: 2, note: 'One bundle wet' });
    expect(res.body).toMatchObject({ status: 'received_with_difference', piecesMissing: 1 });
    expect(await stock(to)).toEqual({ inward: r0.inward + 9, outward: r0.outward, damaged: r0.damaged + 2, closing: r0.closing + 7, parcels: r0.parcels + 2 });
    expect((await notices(who.sender.id, 'stock_transfer_received'))[0]).toMatchObject({ title: 'Parcels received at Davanagere: 2 damaged and 1 missing', body: expect.stringContaining('One bundle wet'), priority: 'high' });
  });

  it('a parcel is received once, even when two people press Receive together', async () => {
    const id = await sent();
    const r0 = await stock(to);
    const both = await Promise.all([receive(who.receiver.agent, id), receive(who.deptHead.agent, id), receive(who.davManager.agent, id)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await receive(who.receiver.agent, id)).status).toBe(409);
    expect((await stock(to)).inward).toBe(r0.inward + 10);
  });

  it('cancel returns the pieces today, only while on the way, and only for the sending side', async () => {
    const s0 = await stock(from);
    const id = await sent();
    for (const other of ['receiver', 'davManager', 'kidsHead', 'employee']) expect((await cancel(who[other].agent, id)).status, other).toBe(403);
    expect((await cancel(who.sender.agent, id, '')).status).toBe(400);
    expect((await cancel(who.sender.agent, id)).status).toBe(200);
    expect(await stock(from)).toEqual({ ...s0, inward: s0.inward + 10, outward: s0.outward + 10 });
    expect((await cancel(who.sender.agent, id)).status).toBe(409);
    expect((await receive(who.receiver.agent, id)).status).toBe(409);
    expect((await notices(who.receiver.id, 'stock_transfer_cancelled'))[0].body).toContain('Wrong parcels');

    const byManager = await sent();
    expect(await notices(who.sender.id, 'stock_transfer_cancelled')).toHaveLength(0);
    expect((await cancel(who.belManager.agent, byManager)).status).toBe(200);
    // The head who sent them is told, because someone else cancelled.
    expect(await notices(who.sender.id, 'stock_transfer_cancelled')).toMatchObject([{ title: 'Your parcels to Davanagere were cancelled', link: '/my-section/stock' }]);
    const done = await sent();
    expect((await receive(who.receiver.agent, done)).status).toBe(200);
    const after = await stock(from);
    expect((await cancel(who.sender.agent, done)).status).toBe(409);
    expect(await stock(from)).toEqual(after);
  });

  it('cancelling a parcel sent on an earlier day leaves that day unchanged', async () => {
    const id = await sent();
    const past = addDays(today(), -1);
    await execute("INSERT INTO department_stock_daily (stock_date, location_id, department_id, section_id, unit, opening_stock_balance, opening_stock_date, outward_qty, closing_stock, created_by) VALUES (?, ?, ?, ?, 'pcs', 100, ?, 10, 90, ?)", [past, bel, from.department_id, from.id, past, who.sender.id]);
    const read = () => queryOne('SELECT * FROM department_stock_daily WHERE stock_date = ? AND section_id = ?', [past, from.id]);
    const before = await read();
    await execute('UPDATE department_stock_transfers SET sent_at = NOW(3) - INTERVAL 1 DAY WHERE id = ?', [id]);
    expect((await cancel(who.sender.agent, id)).status).toBe(200);
    expect(await read()).toEqual(before);
  });

  it('refuses too many pieces, the same place, and mismatched places, and saves nothing', async () => {
    const [s0, n0] = [await stock(from), await queryOne('SELECT COUNT(*) AS n FROM department_stock_transfers')];
    const much = await send(who.sender.agent, { pieces: s0.closing + 1 });
    expect(much.status).toBe(400);
    expect(much.body.error).toContain('Insufficient stock');
    for (const [name, more] of Object.entries({
      same: { to: fromPlace() },
      noDepartment: { to: { locationId: dav } },
      otherStoresDepartment: { to: { locationId: dav, departmentId: from.department_id } },
      otherDepartmentsSection: { to: { ...toPlace(), sectionId: kids.id } },
      noParcels: { parcels: 0 },
      noPieces: { pieces: 0 },
    })) expect((await send(who.sender.agent, more)).status, name).toBe(400);
    expect(await stock(from)).toEqual(s0);
    expect(await queryOne('SELECT COUNT(*) AS n FROM department_stock_transfers')).toEqual(n0);
  });

  it('numbers stay unique when several people send at once', async () => {
    const all = await Promise.all(Array.from({ length: 8 }, () => send(who.sender.agent, { parcels: 1, pieces: 1 })));
    expect(all.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(new Set(all.map((r) => r.body.transferNo)).size).toBe(8);
  });
});

describe('Who may do what', () => {
  it('only the receiving side can receive', async () => {
    const id = await sent();
    for (const other of ['kidsHead', 'belManager', 'sender', 'employee']) expect((await receive(who[other].agent, id)).status, other).toBe(403);
    expect((await receive(who.davManager.agent, id)).status).toBe(200);
  });

  it('without a section, a section head of the department receives into their own section', async () => {
    const id = await sent({ to: toPlace(null) });
    const listed = (await who.receiver.agent.get(`${base}?direction=in&status=in_transit`)).body.transfers.find((t: { id: number }) => t.id === id);
    expect(listed).toMatchObject({ canReceive: true, mustChooseSection: true, canCancel: false });
    expect((await receive(who.kidsHead.agent, id, { sectionId: kids.id })).status).toBe(403);
    expect((await receive(who.receiver.agent, id)).status).toBe(403);
    expect((await receive(who.receiver.agent, id, { sectionId: kids.id })).status).toBe(400);
    const r0 = await stock(to);
    expect((await receive(who.receiver.agent, id, { sectionId: to.id })).status).toBe(200);
    expect((await stock(to)).inward).toBe(r0.inward + 10);
    expect((await who.receiver.agent.get(base)).body.transfers.map((t: { id: number }) => t.id)).toContain(id);
  });

  it('a head sends only from their own section, and can pick any store without reading it', async () => {
    const wrong = { from: { locationId: dav, departmentId: kids.department_id, sectionId: kids.id } };
    expect((await send(who.sender.agent, wrong)).status).toBe(403);
    expect((await send(who.sender.agent, { from: { ...fromPlace(), sectionId: null } })).status).toBe(403);
    expect((await send(who.employee.agent)).status).toBe(403);
    const list = await who.sender.agent.get(`${base}/destinations`);
    expect(list.status).toBe(200);
    expect(list.body.stores.map((s: { id: number }) => s.id)).toEqual(expect.arrayContaining([bel, dav]));
    expect(Object.keys(list.body.stores[0])).toEqual(['id', 'name']);
    expect(Object.keys(list.body.departments[0])).toEqual(['id', 'name', 'storeId']);
    expect(Object.keys(list.body.sections[0])).toEqual(['id', 'name', 'departmentId']);
    expect((await who.employee.agent.get(`${base}/destinations`)).status).toBe(403);
    for (const path of ['daily', 'dashboard', 'transactions', 'reports']) {
      expect((await who.sender.agent.get(`/api/department-stock/${path}?locationId=${dav}`)).status, path).toBe(403);
    }
  });

  it('everyone sees only parcels of their own side', async () => {
    const id = await sent();
    const own = await who.davManager.agent.post(base).send({ from: toPlace(), to: { locationId: dav, departmentId: kids.department_id, sectionId: kids.id }, parcels: 1, pieces: 1 });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const ids = async (key: string) => (await who[key].agent.get(base)).body.transfers.map((t: { id: number }) => t.id);
    for (const key of ['sender', 'receiver', 'deptHead', 'belManager', 'davManager', 'admin']) expect(await ids(key), key).toContain(id);
    expect(await ids('kidsHead')).toEqual([own.body.id]);
    expect(await ids('sender')).not.toContain(own.body.id);
    expect(await ids('belManager')).not.toContain(own.body.id);
    expect(await ids('admin')).toContain(own.body.id);
    expect((await who.employee.agent.get(base)).status).toBe(403);
    expect((await who.employee.agent.get(`${base}/summary`)).status).toBe(403);
  });
});

describe('Transit figures and exports', () => {
  it('cards and the store table add up, and late parcels are counted', async () => {
    const summary = async (key: string) => (await who[key].agent.get(`${base}/summary?from=${today()}&to=${today()}`)).body;
    const [b0, d0] = [await summary('belManager'), await summary('davManager')];
    const late = await sent({ parcels: 4, pieces: 20 });
    const [b1, d1] = [await summary('belManager'), await summary('davManager')];
    expect(b1.cards.onTheWayOut).toEqual({ transfers: b0.cards.onTheWayOut.transfers + 1, parcels: b0.cards.onTheWayOut.parcels + 4, pieces: b0.cards.onTheWayOut.pieces + 20 });
    expect(d1.cards.onTheWayIn.pieces).toBe(d0.cards.onTheWayIn.pieces + 20);
    expect(b1.stores.map((s: { locationId: number }) => s.locationId)).toEqual([bel]);
    expect(b1.stores[0].sent).toEqual({ pieces: b0.stores[0].sent.pieces + 20, parcels: b0.stores[0].sent.parcels + 4 });
    expect(b1.stores[0].wayOut.pieces).toBe(b0.stores[0].wayOut.pieces + 20);
    await execute('UPDATE department_stock_transfers SET sent_at = NOW(3) - INTERVAL 49 HOUR WHERE id = ?', [late]);
    expect((await summary('davManager')).cards.late.pieces).toBe(d1.cards.late.pieces + 20);
    // An old parcel is outside the dates but still on the way.
    const listed = async (extra: string) => (await who.sender.agent.get(`${base}?from=${today()}&to=${today()}${extra}`)).body.transfers.find((t: { id: number }) => t.id === late);
    expect(await listed('')).toBeUndefined();
    expect(await listed('&includeOpen=true')).toMatchObject({ isLate: true, sentAt: expect.stringMatching(/Z$/) });

    expect((await receive(who.receiver.agent, late, { parcels: 4, goodPieces: 15, damagedPieces: 2, note: 'Torn' })).status).toBe(200);
    const d2 = await summary('davManager');
    expect(d2.cards.receivedToday.pieces).toBe(d1.cards.receivedToday.pieces + 17);
    expect(d2.cards.onTheWayIn.pieces).toBe(d1.cards.onTheWayIn.pieces - 20);
    const all = (await who.admin.agent.get(`${base}/summary`)).body;
    for (const s of all.stores) expect(s.missingPieces).toBeGreaterThanOrEqual(0);
    const filtered = (await who.admin.agent.get(`${base}?fromLocationId=${bel}&toLocationId=${dav}&status=received_with_difference`)).body.transfers;
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((t: { status: string; from: { locationId: number } }) => t.status === 'received_with_difference' && t.from.locationId === bel)).toBe(true);
  });

  it('the Excel and PDF files include the transfers', async () => {
    const buffer = (url: string) => who.belManager.agent.get(url).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => done(null, Buffer.concat(chunks)));
    });
    const res = await buffer(`/api/department-stock/export/excel?from=${today()}&to=${today()}`);
    expect(res.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.body);
    const sheet = book.getWorksheet('Transfers')!;
    expect(sheet.getRow(2).getCell(1).value).toMatch(/^TRF-/);
    expect(sheet.rowCount).toBeGreaterThan(5);
    const pdf = await buffer(`/api/department-stock/export/pdf?from=${today()}&to=${today()}`);
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('outward entries to the outside keep their free text and create no parcel', async () => {
    const before = await queryOne('SELECT COUNT(*) AS n FROM department_stock_transfers');
    const res = await who.sender.agent.post('/api/department-stock/outward').send({ stockDate: today(), ...fromPlace(), quantity: 2, destinationName: 'Supplier return: Surat Mills', referenceNo: 'RET-77' });
    expect(res.status).toBe(201);
    expect(await queryOne('SELECT COUNT(*) AS n FROM department_stock_transfers')).toEqual(before);
    const entries = (await who.sender.agent.get(`/api/department-stock/transactions?from=${today()}&to=${today()}`)).body.transactions;
    expect(entries.find((t: { referenceNo: string }) => t.referenceNo === 'RET-77')).toMatchObject({ destinationName: 'Supplier return: Surat Mills', transferId: null, txType: 'outward' });
  });
});
