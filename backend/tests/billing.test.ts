import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, makeHead, signIn, type Agent } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-6);
const as: Record<string, Agent> = {};
let store: number;
let other: number;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const upload = async (key: string) => Number((await as[key].post('/api/files/upload').attach('file', PNG, { filename: 'bill.png', contentType: 'image/png' })).body.id);
const bill = (key: string, more: object = {}) => as[key].post('/api/billing/bills').send({
  customerName: 'Customer', billDate: today(), dueDate: today(), locationId: store, lineItems: [{ description: 'Saree', quantity: 1, unitPrice: 1000 }], ...more,
});
const newBill = async (more: object = {}) => {
  const res = await bill('manager', more);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.billId);
};
const pay = (key: string, id: number, amount: number) => as[key].post(`/api/billing/bills/${id}/payments`).send({ amount, paymentMethod: 'cash' });

beforeAll(async () => {
  await ensureStoreOpsSchema();
  await syncRbac();
  const place = async (n: string) => (await execute("INSERT INTO locations (name, code, city, state, country, timezone, is_active) VALUES (?, ?, 'X', 'KA', 'India', 'Asia/Kolkata', 1)", [`Billing ${n} ${tag}`, `${n}${tag}`])).insertId;
  store = await place('BA');
  other = await place('BB');
  const dept = async (name: string, i: number) => (await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [name, `BG${tag}${i}`, store])).insertId;
  const [bills, sarees] = [await dept('BILLERS', 1), await dept('GF – SAREES', 2)];
  const add = async (key: string, role: string, location: number, department?: number) => {
    const p = await addEmployee(role, { location, department });
    if (department) await makeHead(p.id, store, { department });
    as[key] = await signIn(app, p.email);
  };
  await add('manager', 'store_manager', store);
  await add('far', 'store_manager', other);
  await add('biller', 'billing_supervisor', store, bills);
  await add('head', 'section_supervisor', store, sarees);
  await add('assistant', 'assistant_store_manager', store);
});
afterAll(closePool);

describe('billing', () => {
  it('opens for the store manager and the biller, and for nobody else by default', async () => {
    for (const key of ['manager', 'biller']) {
      expect((await as[key].get('/api/billing/dashboard?preset=30d')).status, key).toBe(200);
      expect((await as[key].get('/api/billing/bills?mode=pending&sortBy=due_date&sortDir=asc')).status, key).toBe(200);
    }
    for (const key of ['head', 'assistant']) expect((await as[key].get('/api/billing/dashboard')).status, key).toBe(403);
  });

  it('lets a biller who is a head write a bill and take the payment', async () => {
    const made = await bill('biller');
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await pay('biller', made.body.billId, 400)).body).toMatchObject({ paidAmount: 400, pendingAmount: 600, status: 'partially_paid' });
    expect((await pay('biller', made.body.billId, 601)).status).toBe(400);
    expect((await pay('biller', made.body.billId, 600)).body.status).toBe('fully_paid');
    const detail = (await as.biller.get(`/api/billing/bills/${made.body.billId}`)).body;
    expect(detail.payments[0].paymentDate).toMatch(/Z$/);
    expect(Math.abs(Date.parse(detail.payments[0].paymentDate) - Date.now())).toBeLessThan(60_000);
  });

  it('keeps bills inside their store', async () => {
    expect((await as.far.get(`/api/billing/bills/${await newBill()}`)).status).toBe(403);
  });

  it('opens a receipt for the people of the store, and takes no file of somebody else', async () => {
    const mine = await upload('biller');
    const made = await bill('biller', { attachments: [{ fileId: mine }] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await as.manager.get(`/api/files/${mine}`)).status).toBe(200);
    for (const key of ['far', 'head']) expect((await as[key].get(`/api/files/${mine}`)).status, key).toBe(404);
    const secret = await upload('head');
    expect((await bill('manager', { attachments: [{ fileId: secret }] })).status).toBe(403);
    expect((await as.manager.post(`/api/billing/bills/${await newBill()}/attachments`).send({ attachments: [{ fileId: secret }] })).status).toBe(403);
  });

  it('refunds once, and a reversed payment stays reversed', async () => {
    const id = await newBill();
    const { paymentId } = (await pay('manager', id, 1000)).body;
    const mark = (status: string) => as.manager.post(`/api/billing/payments/${paymentId}/verify`).send({ status, note: 'test' });
    expect((await mark('reversed')).body).toMatchObject({ paidAmount: 0, pendingAmount: 1000 });
    expect((await mark('verified')).status).toBe(400);
    await pay('manager', id, 1000);
    const refund = () => as.manager.post(`/api/billing/bills/${id}/refund`).send({ reason: 'returned' });
    expect((await refund()).status).toBe(200);
    expect((await refund()).status).toBe(400);
  });

  it('counts due dates by the day in India', async () => {
    const late = await newBill({ billDate: addDays(today(), -2), dueDate: addDays(today(), -1) });
    const due = await newBill();
    const ids = async (dueOnly: string) => (await as.manager.get(`/api/billing/bills?mode=pending&dueOnly=${dueOnly}&pageSize=100`)).body.items.map((b: { id: number }) => b.id);
    expect(await ids('overdue')).toContain(late);
    expect(await ids('today')).toContain(due);
    expect(await ids('today')).not.toContain(late);
  });

  it('exports every bill, not only the first hundred', async () => {
    const manager = (await queryOne<{ id: number }>('SELECT created_by AS id FROM bills WHERE location_id = ? LIMIT 1', [store]))!.id;
    await query(`INSERT INTO bills (bill_number, customer_name, bill_date, due_date, location_id, grand_total, pending_amount, created_by) VALUES ${Array.from({ length: 120 }, () => '(?, ?, ?, ?, ?, 10, 10, ?)').join(',')}`,
      Array.from({ length: 120 }, (_, i) => [`X${tag}-${i}`, 'Many', today(), today(), store, manager]).flat());
    const { total } = (await as.manager.get('/api/billing/bills')).body;
    const res = await as.manager.get('/api/billing/export?format=xlsx').buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.body);
    expect(total).toBeGreaterThan(120);
    expect(book.worksheets[0].rowCount - 1).toBe(total);
    expect((await as.manager.get('/api/billing/export?format=pdf')).status).toBe(200);
  });

  it('does not give back a permission that was taken from a role', async () => {
    const link = `FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE slug = 'store_manager') AND permission_id = (SELECT id FROM permissions WHERE code = 'billing.refund')`;
    const count = async () => (await query(`SELECT 1 ${link}`)).length;
    expect(await count()).toBe(1);
    await execute(`DELETE ${link}`);
    await ensureStoreOpsSchema();
    await syncRbac();
    expect(await count()).toBe(0);
    await execute("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'billing.refund' WHERE r.slug = 'store_manager'");
  });
});
