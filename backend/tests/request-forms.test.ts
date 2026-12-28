import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { percent } from '../src/services/HealthReportService.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const day = today();
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
let dav: number;
let shi: number;
let unit: Unit;
let deptUnit: number;
let sectUnit: number;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const binary = (agent: Agent, url: string) => agent.get(url).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
const ask = (agent: Agent, body: object) => agent.post('/api/support-requests').send(body);
const one = async (agent: Agent, id: number) => ((await agent.get('/api/support-requests')).body.requests as Record<string, unknown>[]).find((r) => r.id === id);
const told = (id: number, title: string) => query('SELECT n.id FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE ?', [id, title]);

beforeAll(async () => {
  await syncRbac();
  // Safe to run again on a database that already has everything.
  await ensureStoreOpsSchema();
  dav = await storeId('DAV');
  shi = await storeId('SHI');
  unit = await sectionOf(dav, 'Saree');
  const place = { location: dav, department: unit.department_id, section: unit.id };
  who.a = await addEmployee('employee', place);
  who.b = await addEmployee('employee', { location: dav, department: unit.department_id });
  who.head = await addEmployee('department_head', { location: dav, department: unit.department_id });
  who.sect = await addEmployee('section_supervisor', place);
  who.jam = await addEmployee('junior_admin_manager', { location: dav });
  who.hr = await addEmployee('hr_manager', { location: dav });
  who.fix = await addEmployee('floor_maintenance_supervisor', { location: dav });
  who.sm = await addEmployee('store_manager', { location: dav });
  who.farJam = await addEmployee('junior_admin_manager', { location: shi });
  who.stranger = await addEmployee('employee', { location: shi });
  await execute('UPDATE employees SET app_access = 1 WHERE id IN (?)', [Object.values(who).map((p) => p.id)]);
  await makeHead(who.head.id, dav, { department: unit.department_id });
  await makeHead(who.sect.id, dav, { section: unit.id });
  const idOf = async (p: Person) => Number((await queryOne<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ?', [p.id]))!.id);
  [deptUnit, sectUnit] = [await idOf(who.head), await idOf(who.sect)];
  for (const key of ['a', 'head', 'sect', 'jam', 'hr', 'fix', 'sm', 'farJam']) as[key] = await signIn(app, who[key].email);
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
});
afterAll(async () => {
  // The section and its people are used by other test files as well.
  await execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [Object.values(who).map((p) => p.id)]);
  await execute('DELETE m FROM section_checklist_marks m JOIN section_checklist_items i ON i.id = m.item_id WHERE i.section_id = ?', [unit.id]);
  await execute('DELETE FROM section_checklist_items WHERE section_id = ?', [unit.id]);
  await closePool();
});

describe('a request to HR', () => {
  it('names employees of the own team, and HR sees who they are', async () => {
    const form = (await as.head.get(`/api/support-requests/form?unitId=${deptUnit}`)).body;
    const offered = form.people.map((p: { id: number }) => p.id);
    expect(offered).toEqual(expect.arrayContaining([who.a.id, who.b.id]));
    expect(offered).not.toContain(who.stranger.id);
    expect(offered).not.toContain(who.head.id);
    const inSection = (await as.sect.get(`/api/support-requests/form?unitId=${sectUnit}`)).body.people.map((p: { id: number }) => p.id);
    expect(inSection).toContain(who.a.id);
    expect(inSection).not.toContain(who.b.id);
    expect((await as.sect.get(`/api/support-requests/form?unitId=${deptUnit}`)).status).toBe(403);

    const made = await ask(as.head, { kind: 'hr', unitId: deptUnit, subject: 'Salary slips missing', employeeIds: [who.a.id, who.b.id, who.a.id] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const seen = await one(as.hr, made.body.id);
    expect((seen!.people as { name: string }[]).map((p) => p.name).sort()).toEqual([who.a.name, who.b.name].sort());
    expect((await ask(as.head, { kind: 'hr', unitId: deptUnit, subject: 'Not mine', employeeIds: [who.stranger.id] })).status).toBe(403);
    expect((await ask(as.sect, { kind: 'hr', unitId: sectUnit, subject: 'Not mine', employeeIds: [who.b.id] })).status).toBe(403);
    // Somebody without a team still asks, about nobody but themselves.
    expect((await as.a.get('/api/support-requests/form')).body.people).toEqual([]);
    expect((await ask(as.a, { kind: 'hr', subject: 'My payslip' })).status).toBe(201);
    expect((await ask(as.a, { kind: 'hr', subject: 'Somebody else', employeeIds: [who.b.id] })).status).toBe(403);
  });
});

describe('a request to maintenance', () => {
  const upload = (agent: Agent) => agent.post('/api/files/upload').attach('file', PNG, { filename: 'lamp.png', contentType: 'image/png' });

  it('says floor, section and kind of problem, with photos only the right people open', async () => {
    const form = (await as.sect.get(`/api/support-requests/form?unitId=${sectUnit}`)).body;
    expect(form.place).toEqual({ floorId: Number(unit.floor_id), sectionId: unit.id });
    expect(form.problems.length).toBeGreaterThan(8);
    const photo = await upload(as.sect);
    expect(photo.status, JSON.stringify(photo.body)).toBe(201);
    const body = { kind: 'maintenance', unitId: sectUnit, subject: 'Tube light is off', floorId: Number(unit.floor_id), sectionId: unit.id, problem: 'lights', photoIds: [photo.body.id] };
    const made = await ask(as.sect, body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const seen = await one(as.fix, made.body.id);
    expect(seen).toMatchObject({ problem: 'Lights', photoIds: [photo.body.id], canAnswer: true });
    expect(seen!.floorName).toBeTruthy();
    const url = `/api/files/${photo.body.id}`;
    expect((await as.fix.get(url)).status).toBe(200);
    expect((await as.sm.get(url)).status).toBe(200);
    expect((await as.sect.get(url)).status).toBe(200);
    expect((await as.a.get(url)).status).toBe(404);
    expect((await as.farJam.get(url)).status).toBe(404);

    const refused = async (change: object) => (await ask(as.sect, { ...body, ...change })).status;
    expect(await refused({ photoIds: [(await upload(as.a)).body.id] }), 'a photo of somebody else').toBe(400);
    expect(await refused({ problem: 'magic' })).toBe(400);
    expect(await refused({ floorId: 999_999 })).toBe(400);
    expect(await refused({ photoIds: [1, 2, 3, 4] })).toBe(400);
    const other = await queryOne<{ id: number }>('SELECT id FROM mall_sections WHERE location_id = ? AND floor_id <> ? AND is_active = 1 LIMIT 1', [dav, unit.floor_id]);
    if (other) expect(await refused({ sectionId: other.id }), 'a section of another floor').toBe(400);
  });
});

describe('stationery', () => {
  it('is chosen from the list of the store, and what is missing is asked for as a purchase', async () => {
    const list = '/api/support-requests/stationery';
    const at = `/api/support-requests/form?unitId=${deptUnit}`;
    expect((await as.head.get(at)).body.stationery).toEqual([]);
    // Without a list everything is written down, as before.
    const words = await ask(as.head, { kind: 'stationery', unitId: deptUnit, items: [{ name: 'Bill rolls', quantity: 2 }] });
    expect(await one(as.jam, words.body.id)).toMatchObject({ purchase: false, canAnswer: true });

    for (const key of ['head', 'hr', 'a']) expect((await as[key].get(list)).status, key).toBe(403);
    expect((await as.farJam.post(list).send({ locationId: dav, items: [{ name: 'Pens', quantity: 1 }] })).status).toBe(403);
    expect((await as.jam.get('/api/support-requests')).body.managesStationery).toBe(true);
    expect((await as.head.get('/api/support-requests')).body.managesStationery).toBe(false);
    const added = await as.jam.post(list).send({ locationId: dav, items: [{ name: 'Pens', quantity: 10 }, { name: 'Bill  rolls', quantity: 0 }] });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect((await as.jam.post(list).send({ locationId: dav, items: [{ name: 'pens', quantity: 1 }] })).status).toBe(409);
    const [rolls, pens] = (await as.head.get(at)).body.stationery;
    expect([rolls, pens]).toMatchObject([{ name: 'Bill rolls', quantity: 0 }, { name: 'Pens', quantity: 10 }]);

    const tooMany = await ask(as.head, { kind: 'stationery', unitId: deptUnit, items: [{ itemId: pens.id, quantity: 11 }] });
    expect(tooMany.status).toBe(400);
    expect(JSON.stringify(tooMany.body)).toContain('Only 10 of Pens are left');
    const both = await ask(as.head, { kind: 'stationery', unitId: deptUnit, items: [{ itemId: pens.id, quantity: 4 }, { name: 'Bill rolls', quantity: 20 }] });
    expect(both.status, JSON.stringify(both.body)).toBe(201);
    expect(both.body.ids).toHaveLength(2);
    expect(await one(as.jam, both.body.ids[0])).toMatchObject({ purchase: false, subject: '4 Pens' });
    expect(await one(as.sm, both.body.ids[1])).toMatchObject({ purchase: true, subject: '20 Bill rolls', canAnswer: true });
    expect(await told(who.sm.id, 'Purchase request')).toHaveLength(1);
    expect(await told(who.jam.id, 'Purchase request')).toHaveLength(1);

    // Handing it over lowers the number, once.
    expect((await as.jam.post(`/api/support-requests/${both.body.ids[0]}`).send({ status: 'done' })).status).toBe(200);
    expect((await as.jam.post(`/api/support-requests/${both.body.ids[0]}`).send({ status: 'done' })).status).toBe(409);
    expect((await as.jam.get(list)).body.items.find((i: { id: number }) => i.id === pens.id).quantity).toBe(6);
    expect((await as.head.patch(`${list}/${pens.id}`).send({ quantity: 99 })).status).toBe(403);
    expect((await as.farJam.patch(`${list}/${pens.id}`).send({ quantity: 99 })).status).toBe(403);
    expect((await as.jam.patch(`${list}/${pens.id}`).send({ active: false })).body.items).toHaveLength(1);
    // Back under the same name, with its new number.
    expect((await as.jam.post(list).send({ locationId: dav, items: [{ name: 'Pens', quantity: 3 }] })).body.items.find((i: { name: string }) => i.name === 'Pens')).toEqual({ id: pens.id, name: 'Pens', quantity: 3 });
  });
});

describe('the checklist of a head', () => {
  it('is submitted, stays as it is, and is downloaded as PDF and Excel', async () => {
    const url = `/api/my-unit/${sectUnit}/checklist`;
    expect((await as.sect.post(`${url}/submit`).send({})).status, 'an empty list').toBe(400);
    await as.sect.post(url).send({ titles: ['Counter is clean', 'Lights are on'] });
    const [first, second] = (await as.sect.get(url)).body.items;
    await as.sect.put(`${url}/${first.id}/mark`).send({ done: true });
    expect((await as.sect.get(`${url}/export?format=pdf`)).status, 'not before it is submitted').toBe(409);
    expect((await as.head.post(`${url}/submit`).send({})).status).toBe(403);
    const sent = await as.sect.post(`${url}/submit`).send({ remarks: 'One lamp is broken' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ canMark: false, submission: { by: who.sect.name, remarks: 'One lamp is broken' } });
    expect((await as.sect.put(`${url}/${second.id}/mark`).send({ done: true })).status).toBe(409);
    expect((await as.sect.post(url).send({ titles: ['One more'] })).status).toBe(409);
    expect((await as.sect.post(`${url}/submit`).send({})).status).toBe(409);

    const pdf = await binary(as.sect, `${url}/export?format=pdf`);
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await binary(as.sect, `${url}/export?format=xlsx`)).body);
    const text = JSON.stringify(book.worksheets[0].getSheetValues());
    for (const part of ['Counter is clean', 'Not answered', 'One lamp is broken', who.sect.name]) expect(text).toContain(part);
    expect((await as.head.get(`${url}/export`)).status).toBe(403);

    expect((await as.sect.post(`${url}/reopen`).send({})).body).toMatchObject({ canMark: true, submission: null });
    expect((await as.sect.post(`${url}/reopen`).send({})).status).toBe(409);
    expect((await as.sect.put(`${url}/${second.id}/mark`).send({ done: true })).status).toBe(200);
  });
});

describe('the health report', () => {
  type Row = { name: string; employees: number; score: number | null; level: string; attendance: number | null; sops: number | null; tasks: number | null; checklist: number | null; repairs: number };
  const read = async (agent: Agent, q: string) => (await agent.get(`/api/health-reports?${q}`)).body as { groupBy: string; groups: string[]; rows: Row[]; total: Row };

  it('says 100% only when nothing is missing', () => {
    expect([percent({ done: 278, all: 279 }), percent({ done: 279, all: 279 }), percent({ done: 0, all: 0 })]).toEqual([99, 100, null]);
  });

  it('counts what is written down, for the own part of the store only', async () => {
    const name = (await queryOne<{ name: string }>('SELECT name FROM mall_sections WHERE id = ?', [unit.id]))!.name;
    await execute('UPDATE employees SET weekly_off_day = 9 WHERE id IN (?)', [[who.a.id, who.sect.id]]);
    for (const [p, status] of [[who.a, 'absent'], [who.sect, 'present']] as const) await execute("INSERT INTO attendance (employee_id, work_date, status, source, marked_by) VALUES (?, ?, ?, 'register', ?) ON DUPLICATE KEY UPDATE status = VALUES(status)", [p.id, day, status, who.head.id]);
    const mine = await read(as.sect, `date=${day}`);
    expect(mine.groups).toEqual(['section']);
    expect(mine.rows).toHaveLength(1);
    // One of two came; both lines of the checklist are ticked; nothing else has figures.
    expect(mine.rows[0]).toMatchObject({ name, attendance: 50, checklist: 100, repairs: 1 });
    const parts = [mine.rows[0].attendance, mine.rows[0].sops, mine.rows[0].tasks, mine.rows[0].checklist].filter((n): n is number => n !== null);
    expect(mine.rows[0].score).toBe(Math.round(parts.reduce((a, b) => a + b, 0) / parts.length));
    expect((await as.sect.get(`/api/health-reports?date=${day}&groupBy=store`)).status).toBe(403);
    expect((await read(as.head, `date=${day}`)).groups).toEqual(['department', 'section']);
    expect((await as.a.get('/api/health-reports')).status).toBe(403);
    expect((await as.head.get('/api/health-reports?date=2999-01-01')).status).toBe(400);
  });

  it('shows a manager the store, its floors, departments and sections, as PDF and Excel', async () => {
    const store = await read(as.sm, 'groupBy=store');
    expect(store.groups).toEqual(['store', 'floor', 'department', 'section']);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ employees: store.total.employees, score: store.total.score });
    const sections = await read(as.sm, `groupBy=section&date=${day}`);
    // The whole is the same, however it is divided.
    for (const g of ['store', 'floor', 'department']) expect((await read(as.sm, `groupBy=${g}&date=${day}`)).total, g).toEqual(sections.total);
    expect(sections.rows.reduce((n, r) => n + r.employees, 0)).toBe(sections.total.employees);
    expect((await read(as.admin, 'groupBy=store')).rows.length).toBeGreaterThan(1);
    for (const g of ['store', 'floor', 'department', 'section']) {
      const pdf = await binary(as.sm, `/api/health-reports/export?groupBy=${g}&format=pdf`);
      expect(pdf.status, g).toBe(200);
      expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    }
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await binary(as.sm, '/api/health-reports/export?groupBy=floor&format=xlsx')).body);
    expect(book.worksheets[0].rowCount).toBeGreaterThan(5);
  });
});
