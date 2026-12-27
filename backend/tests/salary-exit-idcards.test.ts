import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query } from '../src/db/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const day = today();
let dav: number;
let unit: Unit;
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  unit = await sectionOf(dav, 'Saree');
  const place = { location: dav, department: unit.department_id, section: unit.id };
  for (const key of ['a', 'b', 'left']) who[key] = await addEmployee('employee', place);
  who.head = await addEmployee('section_supervisor', place);
  await makeHead(who.head.id, dav, { section: unit.id });
  who.sm = await addEmployee('store_manager', { location: dav });
  who.hr = await addEmployee('hr_manager', { location: dav });
  who.other = await addEmployee('store_manager', { location: await storeId('SHI') });
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  for (const key of ['a', 'head', 'sm', 'hr', 'other']) as[key] = await signIn(app, who[key].email);
});
afterAll(closePool);

describe('salary sheet', () => {
  // A month that is over, without a store holiday in the first days.
  const month = '2025-06';
  const sheet = async (agent: Agent, search: string) => {
    const res = await agent.get(`/api/mall/attendance/monthly/salary?month=${month}&search=${encodeURIComponent(search)}`).buffer(true).parse((r, done) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const ws = wb.worksheets[0];
    const titles = (ws.getRow(4).values as string[]).slice(1);
    const rows = Array.from({ length: Math.max(0, ws.rowCount - 4) }, (_, i) => Object.fromEntries(titles.map((t, c) => [t, ws.getRow(5 + i).getCell(c + 1).value])));
    return { titles, rows };
  };

  beforeAll(async () => {
    await execute("UPDATE employees SET joining_date = '2024-01-01' WHERE id IN (?)", [[who.a.id, who.left.id]]);
    await execute("UPDATE employees SET status = 'inactive', exit_date = '2025-06-10' WHERE id = ?", [who.left.id]);
    const mark = (date: string, status: string, arrival: string | null = null, session: string | null = null) => execute(
      'INSERT INTO attendance (employee_id, work_date, status, arrival_time, shift_start_time, half_day_session) VALUES (?, ?, ?, ?, ?, ?)', [who.a.id, date, status, arrival, '10:00', session]);
    await mark('2025-06-02', 'present', '10:05');
    await mark('2025-06-03', 'present', '10:40');
    await mark('2025-06-04', 'half_day', null, 'morning');
    await mark('2025-06-05', 'absent');
    await execute("INSERT INTO employee_bank_details (employee_id, bank_name, account_number, ifsc) VALUES (?, 'Test Bank', '0012345678', 'TEST0001234')", [who.a.id]);
  });

  it('counts the days to pay, late days and keeps the account number as text', async () => {
    const { rows } = await sheet(as.hr, who.a.name);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ 'Emp ID': expect.any(String), 'Days in month': 30, Present: 2, 'Half days': 1, Absent: 1, 'Late days': 1, 'Days to pay': 28.5, 'Account number': '0012345678' });
    expect(Number(rows[0]['Not marked'])).toBeGreaterThan(10);
  });

  it('includes somebody who left in the month, paid until the last day', async () => {
    const { rows } = await sheet(as.hr, who.left.name);
    expect(rows[0]).toMatchObject({ 'Last day': '2025-06-10', 'Days to pay': 10 });
  });

  it('shows no bank account to a store manager, nobody of another store, and nothing to an employee', async () => {
    const mine = await sheet(as.sm, who.a.name);
    expect(mine.rows).toHaveLength(1);
    expect(mine.titles).not.toContain('Account number');
    expect((await sheet(as.other, who.a.name)).rows).toHaveLength(0);
    expect((await as.a.get(`/api/mall/attendance/monthly/salary?month=${month}`)).status).toBe(403);
  });
});

describe('exit checklist', () => {
  const lastDay = addDays(day, 5);
  const mine = async (agent: Agent) => (await agent.get('/api/exits')).body.people.find((p: { employeeId: number }) => p.employeeId === who.b.id);

  it('starts when the resignation is accepted', async () => {
    const [assignment] = await query<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ?', [who.head.id]);
    const req = await as.head.post('/api/employee-requests/resignation').send({ unitId: assignment.id, employeeId: who.b.id, lastDay });
    expect(await mine(as.head)).toBeUndefined();
    expect((await as.sm.post(`/api/employee-requests/${req.body.id}/review`).send({ approve: true })).status).toBe(200);
    const row = await mine(as.head);
    expect(row).toMatchObject({ lastDay, left: false });
    expect(row.items.map((i: { status: string }) => i.status)).toEqual(['open', 'open', 'open', 'open']);
    expect(row.items.find((i: { key: string }) => i.key === 'final_payment').canChange).toBe(false);
  });

  it('is ticked by the head, paid by the manager, and closed to everybody else', async () => {
    const set = (agent: Agent, item: string, status = 'done') => agent.put(`/api/exits/${who.b.id}/${item}`).send({ lastDay, status });
    expect((await set(as.head, 'final_payment')).status).toBe(403);
    expect((await set(as.other, 'uniform')).status).toBe(403);
    expect((await set(as.a, 'uniform')).status).toBe(403);
    expect(await mine(as.other)).toBeUndefined();
    expect((await as.a.get('/api/exits')).body.people).toEqual([]);
    expect((await set(as.head, 'id_card')).status).toBe(200);
    expect((await set(as.head, 'uniform', 'not_needed')).status).toBe(200);
    expect((await set(as.head, 'handover')).status).toBe(200);
    const told = await query("SELECT n.id FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE 'Final payment due%'", [who.sm.id]);
    expect(told).toHaveLength(1);
    expect((await set(as.sm, 'final_payment')).status).toBe(200);
    expect((await mine(as.sm)).items.every((i: { status: string }) => i.status !== 'open')).toBe(true);
    expect((await set(as.head, 'uniform', 'open')).status).toBe(200);
  });
});

describe('ID cards', () => {
  const row = async (agent: Agent) => (await agent.get('/api/id-cards').query({ search: who.a.name })).body.employees?.[0];

  it('uses the photo the head took, and remembers what was printed', async () => {
    expect(await row(as.hr)).toMatchObject({ photoUrl: null, printed: false });
    const added = await as.head.post(`/api/employee-documents/${who.a.id}`).field('documentType', 'id_photo').attach('file', PNG, { filename: 'p.png', contentType: 'image/png' });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    const found = await row(as.hr);
    expect(found.photoUrl).toBe(`/api/id-cards/${who.a.id}/photo`);
    const photo = await as.hr.get(found.photoUrl);
    expect(photo.status).toBe(200);
    expect(photo.headers['content-type']).toBe('image/png');
    expect((await as.hr.post('/api/id-cards/printed').send({ employeeIds: [who.a.id] })).body).toEqual({ printed: 1 });
    expect((await row(as.hr)).printed).toBe(true);
  });

  it('is closed to heads and employees', async () => {
    for (const key of ['head', 'a']) {
      expect((await as[key].get('/api/id-cards')).status).toBe(403);
      expect((await as[key].get(`/api/id-cards/${who.b.id}/photo`)).status).toBe(403);
      expect((await as[key].post('/api/id-cards/printed').send({ employeeIds: [who.a.id] })).status).toBe(403);
    }
  });
});
