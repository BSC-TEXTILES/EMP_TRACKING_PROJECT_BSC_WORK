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
let bills: number;
let sarees: number;
let mens: number;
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
  bills = await dept('BILLERS', 1);
  sarees = await dept('GF – SAREES', 2);
  mens = await dept('FF – MENS', 3);
  const add = async (key: string, role: string, location: number, department?: number) => {
    const p = await addEmployee(role, { location, department });
    if (department) await makeHead(p.id, store, { department });
    as[key] = await signIn(app, p.email);
  };
  await add('manager', 'store_manager', store);
  await add('far', 'store_manager', other);
  await add('biller', 'billing_supervisor', store, bills);
  await add('head', 'section_supervisor', store, sarees);
  await add('mensHead', 'mens_supervisor', store, mens);
  await add('assistant', 'assistant_store_manager', store);
  await add('staff', 'employee', store);
  await add('farStaff', 'employee', other);
});
afterAll(closePool);

describe('billing', () => {
  it('opens for the store manager, the biller and the heads, and for nobody else by default', async () => {
    for (const key of ['manager', 'biller', 'head', 'mensHead']) {
      expect((await as[key].get('/api/billing/dashboard?preset=30d')).body.summary, key).toBeTruthy();
      expect((await as[key].get('/api/billing/bills?mode=all')).status, key).toBe(200);
    }
    for (const key of ['staff', 'assistant']) {
      expect((await as[key].get('/api/billing/bills?mode=all')).status, key).toBe(403);
      for (const page of ['reports', 'sections', 'export?mode=pending']) expect((await as[key].get(`/api/billing/${page}`)).status, page).toBe(403);
    }
  });

  it('shows the pending bills of a store to everybody in it, without the takings or the customer number', async () => {
    const id = await newBill({ customerPhone: '9999900000', departmentId: sarees });
    for (const key of ['staff', 'assistant', 'mensHead']) {
      const list = await as[key].get('/api/billing/bills?mode=pending&sortBy=updated_at&pageSize=100');
      expect(list.status, key).toBe(200);
      expect(list.body.items.find((b: { id: number }) => b.id === id), key).toMatchObject({ pendingAmount: expect.anything(), departmentName: 'GF – SAREES', customerPhone: key === 'mensHead' ? '9999900000' : null });
    }
    const dash = (await as.staff.get('/api/billing/dashboard')).body;
    expect(dash).toMatchObject({ summary: null, recentBills: [], recentPayments: [], permissions: { canView: false, canCreate: false, canPay: false } });
    expect(dash.pendingSummary.totalPendingBills).toBeGreaterThan(0);
    expect((await as.staff.get(`/api/billing/bills/${id}`)).status).toBe(403);
    expect((await pay('staff', id, 10)).status).toBe(403);
    expect((await bill('staff')).status).toBe(403);
    expect((await as.farStaff.get('/api/billing/bills?mode=pending')).body.items.map((b: { id: number }) => b.id)).not.toContain(id);
    await pay('manager', id, 1000);
    expect((await as.staff.get('/api/billing/bills?mode=pending&pageSize=100')).body.items.map((b: { id: number }) => b.id)).not.toContain(id);
  });

  it('lets every head upload for their own section only, and lists every section', async () => {
    expect((await as.head.get('/api/billing/options')).body).toMatchObject({ uploadSectionIds: [sarees], defaultSectionId: sarees });
    const made = await bill('head', { departmentId: sarees, attachments: [{ fileId: await upload('head') }] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await bill('mensHead', { departmentId: mens, attachments: [{ fileId: await upload('mensHead') }] })).status).toBe(201);
    expect((await bill('head', { departmentId: mens })).status).toBe(400);
    expect((await bill('far', { locationId: other, departmentId: sarees })).status).toBe(400);
    const rows = async (key: string) => (await as[key].get(`/api/billing/sections?preset=30d`)).body.sections as { departmentId: number | null; billCount: number; fileCount: number; canUpload: boolean }[];
    const all = await rows('manager');
    expect(all.map((r) => r.departmentId)).toEqual(expect.arrayContaining([bills, sarees, mens]));
    expect(all.find((r) => r.departmentId === mens)).toMatchObject({ billCount: 1, fileCount: 1, canUpload: true });
    expect((await rows('head')).filter((r) => r.departmentId).map((r) => r.departmentId)).toEqual([sarees]);
    // A settled bill is seen by its own section, not by another one.
    await pay('manager', made.body.billId, 1000);
    expect((await as.head.get(`/api/billing/bills/${made.body.billId}`)).body.bill.departmentName).toBe('GF – SAREES');
    expect((await as.mensHead.get(`/api/billing/bills/${made.body.billId}`)).status).toBe(403);
    const ids = async (key: string) => (await as[key].get('/api/billing/bills?mode=all&pageSize=100')).body.items.map((b: { id: number }) => b.id);
    expect(await ids('head')).toContain(made.body.billId);
    expect(await ids('mensHead')).not.toContain(made.body.billId);
    expect((await as.manager.get(`/api/billing/bills?mode=all&departmentId=${mens}`)).body.total).toBe(1);
  });

  it('keeps the section when a bill is changed without naming one, and lists the period that was asked for', async () => {
    const id = await newBill({ departmentId: mens, billDate: addDays(today(), -60), dueDate: today() });
    const change = { customerName: 'Changed', billDate: addDays(today(), -60), dueDate: today(), locationId: store, lineItems: [{ description: 'Shirt', quantity: 1, unitPrice: 500 }] };
    expect((await as.manager.put(`/api/billing/bills/${id}`).send(change)).status).toBe(200);
    expect((await as.manager.get(`/api/billing/bills/${id}`)).body.bill).toMatchObject({ customerName: 'Changed', departmentId: mens });
    const ids = async (preset: string) => (await as.manager.get(`/api/billing/bills?preset=${preset}&pageSize=100`)).body.items.map((b: { id: number }) => b.id);
    expect(await ids('30d')).not.toContain(id);
    expect(await ids('all')).toContain(id);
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
    for (const key of ['far', 'staff']) expect((await as[key].get(`/api/files/${mine}`)).status, key).toBe(404);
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
