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
const yesterday = addDays(today(), -1);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let dav: number;
let bel: number;
let unit: Unit;
let away: Unit;
const who: Record<string, { id: number; agent: Agent }> = {};
let serial = 0;

/** A daily task as the generator makes it, for the billing head unless told otherwise. */
async function task(more: { day?: string; photo?: boolean; number?: boolean; person?: string } = {}) {
  const { day = today(), photo = false, number = false, person = 'biller' } = more;
  const { insertId } = await execute(
    `INSERT INTO tasks (task_no, title, status, priority, created_by, manager_id, location_id, start_date, due_date, due_time, requires_evidence, requires_metric, metric_label)
     VALUES (?, 'Check unsettled bills', 'assigned', 'high', ?, ?, ?, ?, ?, '11:00:00', ?, ?, 'Pending Bills')`,
    [`BT-${Date.now()}-${++serial}`, who.manager.id, who.manager.id, dav, day, day, photo ? 1 : 0, number ? 1 : 0]);
  await execute("INSERT INTO task_assignments (task_id, employee_id, assigned_by, status) VALUES (?, ?, ?, 'assigned')", [insertId, who[person].id, who.manager.id]);
  return insertId;
}
const act = (who_: string, id: number, body: Record<string, unknown>) => who[who_].agent.post(`/api/tasks/${id}/action`).send(body);
const upload = async (key: string) => {
  const res = await who[key].agent.post('/api/files/upload').attach('file', PNG, { filename: '1798435214090649958486.png', contentType: 'image/png' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
};
const finish = async (id: number, body: Record<string, unknown> = {}, person = 'biller') => {
  expect((await act(person, id, { action: 'start' })).status).toBe(200);
  return act(person, id, { action: 'submit', completionNote: 'Completed', ...body });
};
const saved = (id: number) => queryOne<{ status: string; metric_value: number | null; evidence_file_id: number | null; note: string }>(
  'SELECT t.status, t.metric_value, t.evidence_file_id, ta.completion_note AS note FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id WHERE t.id = ?', [id]);

beforeAll(async () => {
  await syncRbac();
  [dav, bel] = [await storeId('DAV'), await storeId('BEL')];
  [unit, away] = [await sectionOf(dav, 'Saree'), await sectionOf(bel, 'Saree')];
  const add = async (key: string, role: string, store: number, place?: { section?: number; department?: number }) => {
    const person = await addEmployee(role, { location: store });
    if (place) await makeHead(person.id, store, place);
    who[key] = { id: person.id, agent: await signIn(app, person.email) };
  };
  await add('manager', 'store_manager', dav);
  await add('biller', 'billing_supervisor', dav, { department: unit.department_id });
  await add('other', 'billing_supervisor', bel, { department: away.department_id });
  await add('keeper', 'section_supervisor', dav, { department: unit.department_id });
  await add('receiver', 'section_supervisor', bel, { department: away.department_id });
  await add('employee', 'employee', dav);
  await add('admin', 'super_admin', dav);
});
afterAll(async () => { await closePool(); });

describe('photo with a task', () => {
  it('is accepted when the server has no virus scanner', async () => {
    const file = await upload('biller');
    expect((await queryOne<{ scan_status: string }>('SELECT scan_status FROM files WHERE id = ?', [file]))!.scan_status).toBe('validated');
    const id = await task({ photo: true, number: true });
    const res = await finish(id, { evidenceFileId: file, metricValue: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await saved(id)).toMatchObject({ status: 'pending_approval', metric_value: 2, evidence_file_id: file });
    expect((await who.manager.agent.get(`/api/files/${file}`)).status).toBe(200);
  });
  it('still refuses the photo of someone else, a blocked file and a false picture', async () => {
    const theirs = await upload('other');
    const id = await task({ photo: true });
    expect((await finish(id, { evidenceFileId: theirs })).status).toBe(403);
    const mine = await upload('biller');
    await execute("UPDATE files SET scan_status = 'infected' WHERE id = ?", [mine]).catch(() => execute("UPDATE files SET scan_status = 'pending' WHERE id = ?", [mine]));
    expect((await act('biller', id, { action: 'submit', completionNote: 'Completed', evidenceFileId: mine })).status).toBe(403);
    const fake = await who.biller.agent.post('/api/files/upload').attach('file', Buffer.from('<script>1</script>'), { filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(fake.status).toBe(400);
    expect((await saved(id))!.status).toBe('in_progress');
  });
  it('can be added when a manager gives out a task', async () => {
    const file = await upload('admin');
    const res = await who.admin.agent.post('/api/tasks').send({ title: 'Count the bill rolls', assigneeIds: [who.biller.id], dueDate: today(), attachmentIds: [file] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });
});

describe('figures of the day before', () => {
  const day = async (date?: string, person = 'biller') => (await who[person].agent.get(`/api/store-tasks/my-day${date ? `?date=${date}` : ''}`)).body.tasks as { id: number; overdue: boolean; canCorrect: boolean; numberValue: string | null }[];

  it('shows yesterday on its own and lets the head finish it', async () => {
    const [old, now] = [await task({ day: yesterday, number: true }), await task()];
    const list = (await day(yesterday)).map((t) => t.id);
    expect(list).toContain(old);
    expect(list).not.toContain(now);
    expect((await day()).map((t) => t.id)).toEqual(expect.arrayContaining([old, now]));
    expect((await finish(old, { metricValue: 7 })).status).toBe(200);
    expect((await day(yesterday)).find((t) => t.id === old)).toMatchObject({ canCorrect: true, numberValue: '7', overdue: false });
    expect((await who.biller.agent.get(`/api/store-tasks/my-day?date=${addDays(today(), 1)}`)).status).toBe(400);
  });
  it('lets the answer of yesterday be changed until the manager has checked it', async () => {
    const id = await task({ day: yesterday, number: true });
    await finish(id, { metricValue: 7 });
    expect((await act('other', id, { action: 'correct', metricValue: 1 })).status).toBeGreaterThanOrEqual(400);
    expect((await act('manager', id, { action: 'correct', metricValue: 1 })).status).toBe(403);
    expect((await act('biller', id, { action: 'correct' })).status).toBe(400);
    const res = await act('biller', id, { action: 'correct', metricValue: 9 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await saved(id)).toMatchObject({ status: 'pending_approval', metric_value: 9, note: 'Completed' });
    expect((await queryOne<{ notes: string }>("SELECT notes FROM task_history WHERE task_id = ? AND event_type = 'correct'", [id]))!.notes).toBe('Answer changed from 7 to 9');
    expect((await act('manager', id, { action: 'approve' })).status).toBe(200);
    expect((await act('biller', id, { action: 'correct', metricValue: 1 })).status).toBe(409);
    expect((await saved(id))!.metric_value).toBe(9);
  });
  it('does not open older days', async () => {
    const id = await task({ day: addDays(today(), -2), number: true });
    await finish(id, { metricValue: 7 });
    expect((await act('biller', id, { action: 'correct', metricValue: 9 })).status).toBe(400);
    expect((await day(addDays(today(), -2))).find((t) => t.id === id)!.canCorrect).toBe(false);
  });
});

describe('a number the biller cannot see', () => {
  it('may be left out with a reason, by a head only', async () => {
    const id = await task({ number: true });
    expect((await finish(id)).status).toBe(400);
    expect((await act('biller', id, { action: 'submit', completionNote: 'no', metricUnavailable: true })).status).toBe(400);
    const res = await act('biller', id, { action: 'submit', completionNote: 'Billing software does not show it', metricUnavailable: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await saved(id)).toMatchObject({ status: 'pending_approval', metric_value: null, note: 'Number not available: Billing software does not show it' });
    const plain = await task({ number: true, person: 'employee' });
    expect((await finish(plain, { completionNote: 'I cannot see this', metricUnavailable: true }, 'employee')).status).toBe(400);
  });
});

describe('invoice number and section of stock', () => {
  const place = (section: number | null = unit.id) => ({ stockDate: today(), locationId: dav, departmentId: unit.department_id, sectionId: section });
  const post = (kind: string, body: Record<string, unknown>) => who.keeper.agent.post(`/api/department-stock/${kind}`).send(body);
  const send = (more: Record<string, unknown>) => post('transfers', { from: { locationId: dav, departmentId: unit.department_id, sectionId: unit.id }, to: { locationId: bel, departmentId: away.department_id, sectionId: null }, pieces: 10, ...more });

  it('keeps the opening stock of a section apart from the whole department', async () => {
    expect((await post('opening', { ...place(), openingQuantity: 100 })).status).toBe(201);
    expect((await post('opening', { ...place(null), openingQuantity: 40 })).status).toBe(201);
    const rows = await query<{ section_id: number | null; n: string }>('SELECT section_id, opening_stock_balance AS n FROM department_stock_daily WHERE stock_date = ? AND location_id = ? AND department_id = ? AND unit = \'pcs\' AND (section_id IS NULL OR section_id = ?) ORDER BY section_id', [today(), dav, unit.department_id, unit.id]);
    expect(rows.map((r) => [r.section_id && Number(r.section_id), Number(r.n)])).toEqual([[null, 40], [unit.id, 100]]);
    expect((await post('opening', { ...place(away.id), openingQuantity: 1 })).status).toBeGreaterThanOrEqual(400);
  });
  it('takes an invoice number and pieces for opened stock', async () => {
    expect((await post('opened', { ...place(), itemsTakenOut: 5 })).status).toBe(400);
    expect((await post('opened', { ...place(), referenceNo: 'inv-77' })).status).toBe(400);
    // Other test files may have received stock in this section today: opening what is there never changes how much there is.
    const before = Number((await queryOne<{ n: string }>('SELECT closing_stock AS n FROM department_stock_daily WHERE stock_date = ? AND location_id = ? AND section_id = ? AND unit = \'pcs\'', [today(), dav, unit.id]))!.n);
    const res = await post('opened', { ...place(), itemsTakenOut: 5, referenceNo: 'inv-77' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ itemsOpenedFromCartons: 5, cartonsOpened: 0, closingStock: before });
    const list = (await who.keeper.agent.get(`/api/department-stock/transactions?from=${today()}&to=${today()}&departmentId=${unit.department_id}&txType=opened`)).body.transactions;
    expect(list[0]).toMatchObject({ referenceNo: 'INV-77', quantity: 5 });
    // A page that was open before the change still sends cartons.
    expect((await post('opened', { ...place(), cartonsOpened: 2 })).status).toBe(201);
  });
  it('sends and receives stock by invoice number, with or without a parcel count', async () => {
    expect((await send({})).status).toBe(400);
    const res = await send({ invoiceNo: 'inv-88' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const seen = (await who.receiver.agent.get('/api/department-stock/transfers?direction=in&status=in_transit')).body.transfers.find((t: { id: number }) => t.id === res.body.id);
    expect(seen).toMatchObject({ invoiceNo: 'INV-88', parcelsSent: 0, piecesSent: 10, canReceive: true });
    const note = await queryOne<{ body: string }>("SELECT body FROM notifications WHERE notif_type = 'stock_transfer_sent' ORDER BY id DESC LIMIT 1");
    expect(note!.body).toContain('10 pieces, invoice INV-88,');
    expect(note!.body).not.toContain('0 parcels');
    const got = await who.receiver.agent.post(`/api/department-stock/transfers/${res.body.id}/receive`).send({ parcels: 0, goodPieces: 10, damagedPieces: 0 });
    expect(got.body.status, JSON.stringify(got.body)).toBe('received');
    expect((await send({ parcels: 2 })).status).toBe(201);
  });
  it('puts the invoice number into the Excel file', async () => {
    const res = await who.manager.agent.get(`/api/department-stock/export/excel?from=${today()}&to=${today()}`).buffer(true).parse((r, done) => { const all: Buffer[] = []; r.on('data', (c: Buffer) => all.push(c)); r.on('end', () => done(null, Buffer.concat(all))); });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.body);
    const sheet = book.getWorksheet('Transfers')!;
    const column = (sheet.getRow(1).values as string[]).indexOf('Invoice No.');
    expect(column).toBeGreaterThan(0);
    expect(sheet.getColumn(column).values).toContain('INV-88');
    expect((await who.manager.agent.get(`/api/department-stock/export/pdf?from=${today()}&to=${today()}`)).status).toBe(200);
  });
  it('adds the column safely, twice', async () => {
    const sql = await fs.readFile(path.resolve('../database/migrations/103_transfer_invoice_number.sql'), 'utf8');
    expect(() => assertNonDestructive('103_transfer_invoice_number.sql', sql)).not.toThrow();
    const before = await query('SELECT id, invoice_no FROM department_stock_transfers');
    await ensureStoreOpsSchema();
    await ensureStoreOpsSchema();
    expect(await query('SELECT id, invoice_no FROM department_stock_transfers')).toEqual(before);
  });
});
