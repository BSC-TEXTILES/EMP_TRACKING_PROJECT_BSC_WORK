import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { FollowUpService } from '../src/services/FollowUpService.js';
import { SupportRequestService } from '../src/services/SupportRequestService.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const day = today();
const back = (n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
let dav: number;
let unit: Unit;
let deptUnit: number;
let sectUnit: number;
const attend = (p: Person, date: string, status: string) => execute(
  "INSERT INTO attendance (employee_id, work_date, status, source, marked_by) VALUES (?, ?, ?, 'register', ?) ON DUPLICATE KEY UPDATE status = VALUES(status)", [p.id, date, status, who.head.id]);
const told = (id: number, title: string) => query<{ body: string }>(
  'SELECT n.body FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE ?', [id, title]);

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  unit = await sectionOf(dav, 'Saree');
  const place = { location: dav, department: unit.department_id, section: unit.id };
  for (const key of ['a', 'b', 'c', 'd']) who[key] = await addEmployee('employee', place);
  who.head = await addEmployee('department_head', { location: dav, department: unit.department_id });
  who.sect = await addEmployee('section_supervisor', place);
  who.jam = await addEmployee('junior_admin_manager', { location: dav });
  who.hr = await addEmployee('hr_manager', { location: dav });
  who.fix = await addEmployee('floor_maintenance_supervisor', { location: dav });
  who.sm = await addEmployee('store_manager', { location: dav });
  who.far = await addEmployee('hr_manager', { location: await storeId('SHI') });
  who.stranger = await addEmployee('employee', { location: await storeId('SHI') });
  await execute('UPDATE employees SET app_access = 1 WHERE id IN (?)', [['head', 'sect', 'jam', 'hr', 'fix', 'sm', 'far'].map((k) => who[k].id)]);
  await execute('UPDATE employees SET app_access = 0 WHERE id IN (?)', [['a', 'b', 'c', 'd'].map((k) => who[k].id)]);
  // Heads that other test files made for this department would get its questions too.
  await execute("UPDATE supervisor_assignments SET is_active = 0 WHERE scope_type = 'department' AND department_id = ?", [unit.department_id]);
  await makeHead(who.head.id, dav, { department: unit.department_id });
  await makeHead(who.sect.id, dav, { section: unit.id });
  const idOf = async (p: Person) => Number((await queryOne<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ?', [p.id]))!.id);
  [deptUnit, sectUnit] = [await idOf(who.head), await idOf(who.sect)];
  // Nobody has a usual day off in the days looked at.
  await execute('UPDATE employees SET weekly_off_day = 9');
  for (const key of ['head', 'sect', 'jam', 'hr', 'fix', 'sm', 'far']) as[key] = await signIn(app, who[key].email);
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
});
afterAll(async () => {
  await execute('UPDATE employees SET weekly_off_day = 0');
  // The section and its people are used by other test files as well.
  await execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [Object.values(who).map((p) => p.id)]);
  await execute('DELETE m FROM section_checklist_marks m JOIN section_checklist_items i ON i.id = m.item_id WHERE i.section_id = ?', [unit.id]);
  await execute('DELETE FROM section_checklist_items WHERE section_id = ?', [unit.id]);
  await closePool();
});

describe('sections of a department', () => {
  it('are added and renamed by the head of the department, in their own department only', async () => {
    const list = (await as.head.get(`/api/my-unit/${deptUnit}/sections`)).body;
    expect(list.canAdd).toBe(true);
    const add = await as.head.post(`/api/my-unit/${deptUnit}/sections`).send({ name: '  Wedding   Sarees ', floorId: list.floors[0].id });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    expect(await queryOne('SELECT name, department_id, location_id FROM mall_sections WHERE id = ?', [add.body.id])).toMatchObject({ name: 'Wedding Sarees', department_id: unit.department_id, location_id: dav });
    expect((await as.head.post(`/api/my-unit/${deptUnit}/sections`).send({ name: 'wedding sarees', floorId: list.floors[0].id })).status).toBe(409);
    expect((await as.head.patch(`/api/my-unit/${deptUnit}/sections/${add.body.id}`).send({ name: 'Bridal Sarees 2' })).status).toBe(200);
    const other = await queryOne<{ id: number }>('SELECT id FROM mall_sections WHERE department_id <> ? AND is_active = 1 LIMIT 1', [unit.department_id]);
    expect((await as.head.patch(`/api/my-unit/${deptUnit}/sections/${other!.id}`).send({ name: 'Mine now' })).status).toBe(403);
    // The head of one section renames it, and adds none.
    expect((await as.sect.post(`/api/my-unit/${sectUnit}/sections`).send({ name: 'Another', floorId: list.floors[0].id })).status).toBe(403);
    expect((await as.sect.patch(`/api/my-unit/${sectUnit}/sections/${add.body.id}`).send({ name: 'Another' })).status).toBe(403);
    expect((await as.sect.get(`/api/my-unit/${deptUnit}/sections`)).status).toBe(403);
    expect((await as.hr.get(`/api/my-unit/${deptUnit}/sections`)).status).toBe(403);
  });

  it('are listed when people of the department work there, even if nobody linked the section to it', async () => {
    const loose = Number((await execute("INSERT INTO mall_sections (location_id, name, code, is_active) VALUES (?, 'Loose Counter', 'T-LOOSE', 1)", [dav])).insertId);
    const find = async (agent: Agent, id: number) => (await agent.get(`/api/my-unit/${id}/sections`)).body.sections.find((s: { id: number }) => s.id === loose);
    expect(await find(as.head, deptUnit), 'nobody of the department is in it').toBeUndefined();
    await execute('UPDATE employees SET section_id = ? WHERE id = ?', [loose, who.d.id]);
    expect(await find(as.head, deptUnit)).toMatchObject({ name: 'Loose Counter', people: 1, linked: false });
    expect(await find(as.sect, sectUnit), 'a section head sees the own section only').toBeUndefined();
    expect((await as.head.patch(`/api/my-unit/${deptUnit}/sections/${loose}`).send({ name: 'Mine now' })).status).toBe(403);
    // The section filter of the documents page finds the same person.
    const docs = (await as.head.get(`/api/employee-documents?locationId=${dav}&departmentId=${unit.department_id}&sectionId=${loose}`)).body;
    expect(docs.employees.map((e: { id: number }) => e.id)).toEqual([who.d.id]);
    await execute('UPDATE mall_sections SET department_id = ? WHERE id = ?', [unit.department_id, loose]);
    expect(await find(as.head, deptUnit)).toMatchObject({ people: 1, linked: true });
    await execute('UPDATE employees SET section_id = ? WHERE id = ?', [unit.id, who.d.id]);
  });
});

describe('information of an employee', () => {
  const url = (p: Person) => `/api/my-unit/employees/${p.id}`;
  it('is completed by the head for their own people', async () => {
    const target = (await as.head.get(`/api/my-unit/${deptUnit}/sections`)).body.sections.find((s: { id: number }) => s.id !== unit.id);
    const res = await as.head.patch(url(who.a)).send({ fullName: 'Asha New', phone: '9812345670', gender: 'female', dateOfBirth: '1998-04-02', bloodGroup: 'O+', address: '12 Main Road', emergencyContact: '9812345671', panNumber: 'ABCDE1234F', sectionId: target.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.employee).toMatchObject({ fullName: 'Asha New', phone: '9812345670', bloodGroup: 'O+', address: '12 Main Road', panNumber: 'ABCDE1234F', sectionId: target.id });
    expect((await query('SELECT field_key FROM employee_profile_history WHERE employee_id = ? AND changed_by = ?', [who.a.id, who.head.id])).length).toBeGreaterThan(4);
    expect((await as.head.patch(url(who.a)).send({ sectionId: unit.id })).status).toBe(200);
  });

  it('keeps store, role, Emp ID, sign-in and other teams out of reach', async () => {
    for (const body of [{ employeeCode: 'X-1' }, { locationId: 1 }, { roleId: 1 }, { email: 'x@y.z' }, { status: 'inactive' }]) expect((await as.head.patch(url(who.a)).send(body)).status).toBe(400);
    expect((await as.head.patch(url(who.stranger)).send({ fullName: 'Nobody' })).status).toBe(403);
    expect((await as.head.patch(url(who.sect)).send({ fullName: 'Nobody' })).status).toBe(403);
    expect((await as.sect.patch(url(who.head)).send({ fullName: 'Nobody' })).status).toBe(403);
    expect((await as.head.patch(url(who.head)).send({ fullName: 'Nobody' })).status).toBe(403);
    const elsewhere = await queryOne<{ id: number }>('SELECT id FROM mall_sections WHERE department_id <> ? AND is_active = 1 LIMIT 1', [unit.department_id]);
    expect((await as.head.patch(url(who.a)).send({ sectionId: elsewhere!.id })).status).toBe(400);
    await execute('UPDATE employees SET app_access = 1 WHERE id = ?', [who.b.id]);
    expect((await as.head.patch(url(who.b)).send({ phone: '9812345699' })).status).toBe(403);
    expect((await as.head.patch(url(who.b)).send({ bloodGroup: 'A+' })).status).toBe(200);
    await execute('UPDATE employees SET app_access = 0 WHERE id = ?', [who.b.id]);
    expect((await as.hr.get(url(who.a))).status).toBe(403);
  });
});

describe('people and tasks of the unit', () => {
  it('puts several people into a section at once, own department only', async () => {
    const sections = (await as.head.get(`/api/my-unit/${deptUnit}/sections`)).body.sections as { id: number }[];
    const to = sections.find((s) => s.id !== unit.id)!.id;
    const url = `/api/my-unit/${deptUnit}/sections/${to}/people`;
    const res = await as.head.post(url).send({ employeeIds: [who.a.id, who.b.id, who.sect.id] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.moved).toBe(2);
    expect(res.body.refused).toHaveLength(1);
    expect((await as.head.post(url).send({ employeeIds: [who.stranger.id] })).status).toBe(403);
    expect((await as.sect.post(`/api/my-unit/${sectUnit}/sections/${unit.id}/people`).send({ employeeIds: [who.a.id] })).status).toBe(403);
    expect((await as.head.post(`/api/my-unit/${deptUnit}/sections/${unit.id}/people`).send({ employeeIds: [who.a.id, who.b.id] })).body.moved).toBe(2);
  });

  it('lets a head add a task for their people and tick it off for somebody without a login', async () => {
    const task = (ids: number[]) => as.sect.post('/api/tasks').send({ title: 'Fold the sarees', assigneeIds: ids, dueDate: day });
    const made = await task([who.a.id]);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await task([who.stranger.id])).status).toBe(403);
    const mine = await task([who.sect.id]);
    expect(mine.status).toBe(201);
    const row = (await as.sect.get('/api/store-tasks/team-progress')).body.people.find((p: { id: number }) => p.id === who.a.id);
    expect(row.openTasks).toContainEqual({ id: made.body.id, title: 'Fold the sarees', canFinish: true });
    expect((await as.sect.post(`/api/store-tasks/team-tasks/${mine.body.id}/done`).send({})).status).toBe(403);
    expect((await as.hr.post(`/api/store-tasks/team-tasks/${made.body.id}/done`).send({})).status).toBe(403);
    expect((await as.sect.post(`/api/store-tasks/team-tasks/${made.body.id}/done`).send({})).status).toBe(200);
    expect((await as.sect.post(`/api/store-tasks/team-tasks/${made.body.id}/done`).send({})).status).toBe(409);
    expect(await queryOne('SELECT status FROM tasks WHERE id = ?', [made.body.id])).toMatchObject({ status: 'completed' });
  });
});

describe('checklist of a section', () => {
  it('is made and ticked by its head, and a line taken off keeps its days', async () => {
    const url = `/api/my-unit/${sectUnit}/checklist`;
    const empty = (await as.sect.get(url)).body;
    expect(empty.items).toEqual([]);
    expect(empty.usual.length).toBeGreaterThan(4);
    expect((await as.sect.post(url).send({ titles: ['Clean the counter', 'Lights on', 'lights on '] })).status).toBe(201);
    const [one] = (await as.sect.get(url)).body.items;
    expect((await as.sect.put(`${url}/${one.id}/mark`).send({ done: true })).status).toBe(200);
    expect((await as.head.put(`/api/my-unit/${deptUnit}/checklist/${one.id}/mark`).send({ done: true })).status).toBe(404);
    expect((await as.sect.patch(`${url}/${one.id}`).send({ active: false })).status).toBe(200);
    const after = (await as.sect.get(url)).body.items;
    expect(after.find((i: { id: number }) => i.id === one.id)).toMatchObject({ active: false, done: true });
    expect((await as.sect.get(`${url}?date=${back(1)}`)).body.items.some((i: { id: number }) => i.id === one.id)).toBe(false);
  });
});

describe('attendance reports', () => {
  it('group the month by section, floor and department, and nobody sees another team', async () => {
    await attend(who.a, day, 'present'); await attend(who.b, day, 'absent'); await attend(who.c, day, 'half_day');
    for (const groupBy of ['section', 'floor', 'department']) {
      const res = await as.head.get(`/api/attendance-reports?groupBy=${groupBy}&date=${day}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const people = res.body.groups.flatMap((g: { people: { id: number; status: string }[] }) => g.people);
      expect(people.find((p: { id: number }) => p.id === who.b.id).status).toBe('Absent');
      expect(people.some((p: { id: number }) => p.id === who.stranger.id)).toBe(false);
      expect(res.body.total.half).toBeGreaterThanOrEqual(1);
      expect(res.body.groups.reduce((n: number, g: { totals: { absent: number } }) => n + g.totals.absent, 0)).toBe(res.body.total.absent);
    }
    const month = (await as.admin.get('/api/attendance-reports?groupBy=department')).body;
    expect(month).toMatchObject({ to: day, from: `${day.slice(0, 7)}-01` });
    expect(month.groups.length).toBeGreaterThan(1);
    expect((await as.head.get('/api/attendance-reports?month=2099-01')).status).toBe(400);
  });

  it('show a head every day of the month so far for each of the own people', async () => {
    const r = (await as.head.get('/api/attendance-reports')).body;
    const people = r.groups.flatMap((g: { people: { id: number; days: string[]; share: number | null; totals: Record<string, number> }[] }) => g.people);
    const at = Number(day.slice(8)) - 1;
    const b = people.find((p: { id: number }) => p.id === who.b.id);
    expect(b.days).toHaveLength(at + 1);
    expect(b.days[at]).toBe('A');
    expect(people.find((p: { id: number }) => p.id === who.a.id).days[at]).toBe('P');
    for (const p of people) {
      // The marks and the totals say the same, for every person.
      expect(p.days.filter((c: string) => c === 'A').length).toBe(p.totals.absent);
      expect(p.days.filter((c: string) => c === 'NM').length).toBe(p.totals.notMarked);
    }
    expect(people.some((p: { id: number }) => p.id === who.stranger.id)).toBe(false);
    // One day has no sheet.
    expect((await as.head.get(`/api/attendance-reports?date=${day}`)).body.groups[0].people[0].days).toBeNull();
    const file = await as.head.get('/api/attendance-reports/export?format=xlsx').buffer(true).parse((res, done) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => done(null, Buffer.concat(c))); });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.body);
    const sheet = JSON.stringify(book.getWorksheet('Day by day')!.getSheetValues());
    expect(sheet).toContain(who.b.name);
    expect(sheet).not.toContain(who.stranger.name);
  });

  it('come as PDF and Excel', async () => {
    for (const q of [`date=${day}`, 'groupBy=floor']) {
      const pdf = await as.head.get(`/api/attendance-reports/export?${q}`).buffer(true).parse((r, done) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => done(null, Buffer.concat(c))); });
      expect(pdf.headers['content-type']).toContain('pdf');
      expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    }
    expect((await as.head.get('/api/attendance-reports/export?format=xlsx')).headers['content-type']).toContain('spreadsheet');
  });

  it('name who is away often, away now, away for a week, and off at the weekend', async () => {
    for (let i = 0; i < 9; i += 1) await attend(who.d, back(i), 'absent');
    await attend(who.c, back(2), 'present'); await attend(who.c, back(1), 'on_leave'); await attend(who.c, day, 'on_leave');
    await attend(who.b, back(1), 'present');
    const res = (await as.head.get('/api/attendance-reports/alerts')).body;
    const ids = (list: { id: number }[]) => list.map((p) => p.id);
    expect(res.long.find((p: { id: number }) => p.id === who.d.id)).toMatchObject({ days: 9, since: back(8) });
    expect(ids(res.long)).not.toContain(who.b.id);
    expect(res.away.find((p: { id: number }) => p.id === who.c.id)).toMatchObject({ days: 2, kind: 'leave' });
    // One day alone is not in the pop-up.
    expect(ids(res.away)).not.toContain(who.b.id);
    const inMonth = Math.min(9, Number(day.slice(8)));
    expect(ids(res.often).includes(who.d.id)).toBe(inMonth > 4);
    await attend(who.a, res.weekend[0], 'weekly_off');
    const again = (await as.head.get('/api/attendance-reports/alerts')).body;
    if (res.weekend[0].slice(0, 7) <= day.slice(0, 7)) expect(again.weekendOff.find((p: { id: number }) => p.id === who.a.id).dates).toContainEqual({ date: res.weekend[0], what: 'off' });
    if (res.weekend[1] === day) expect(again.weekendOff.find((p: { id: number }) => p.id === who.d.id).dates).toContainEqual({ date: day, what: 'absent' });
    expect(ids((await as.hr.get('/api/attendance-reports/alerts')).body.long)).toContain(who.d.id);
    expect(ids((await as.far.get('/api/attendance-reports/alerts')).body.long)).not.toContain(who.d.id);
  });
});

describe('somebody absent for more than a week', () => {
  it('is asked about once: a head asks HR, a manager asks the head', async () => {
    const url = (p: Person) => `/api/attendance-reports/alerts/${p.id}/query`;
    expect((await as.head.post(url(who.b)).send({})).status).toBe(404);
    expect((await as.far.post(url(who.d)).send({})).status).toBe(404);
    const sent = await as.sm.post(url(who.d)).send({ note: 'Please call' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const row = await queryOne<{ assigned_to: number; question: string }>("SELECT assigned_to, question FROM department_queries WHERE subject LIKE 'Long absence:%'");
    expect(Number(row!.assigned_to)).toBe(who.head.id);
    expect(row!.question).toContain('Please call');
    expect((await as.head.get('/api/attendance-reports/alerts')).body.long.find((p: { id: number }) => p.id === who.d.id).asked).toBe(true);
    expect((await as.head.post(url(who.d)).send({})).status).toBe(409);
    await execute("UPDATE department_queries SET status = 'closed' WHERE subject LIKE 'Long absence:%'");
    expect((await as.head.post(url(who.d)).send({})).body.sentTo).toBe('HR');
    expect(await told(who.hr.id, 'HR request')).toHaveLength(1);
  });
});

describe('requests to HR, maintenance and for stationery', () => {
  const ask = (body: object) => as.head.post('/api/support-requests').send({ unitId: deptUnit, ...body });
  const seen = async (agent: Agent, id: number) => ((await agent.get('/api/support-requests')).body.requests as { id: number; canAnswer: boolean; status: string }[]).find((r) => r.id === id);

  it('each go to the right person of the store', async () => {
    const hr = (await ask({ kind: 'hr', subject: 'Salary slip missing for Asha' })).body.id;
    const fix = (await ask({ kind: 'maintenance', subject: 'AC is not cooling', urgent: true, items: [{ name: 'Remote', quantity: 1 }] })).body.id;
    const paper = await ask({ kind: 'stationery', items: [{ name: 'Bill rolls', quantity: 10 }, { name: 'Pens', quantity: 5 }] });
    expect(paper.status, JSON.stringify(paper.body)).toBe(201);
    expect((await told(who.hr.id, 'HR request%')).some((n) => n.body.includes('Salary slip'))).toBe(true);
    const line = ((await as.head.get('/api/support-requests')).body.requests as { id: number; line: { role: string; names: string }[] }[]).find((r) => r.id === paper.body.id)!.line;
    expect(line.map((l) => l.role)).toEqual(['Junior Admin Manager or HR', 'Store Manager', 'Super Admin']);
    expect(await told(who.fix.id, 'Maintenance request, urgent')).toHaveLength(1);
    expect((await told(who.jam.id, 'Stationery request%'))[0].body).toContain('10 Bill rolls, 5 Pens');
    expect(await seen(as.hr, hr)).toMatchObject({ canAnswer: true });
    expect(await seen(as.hr, fix)).toBeUndefined();
    expect(await seen(as.far, hr)).toBeUndefined();
    expect(await seen(as.sm, fix)).toMatchObject({ canAnswer: true });
    expect(await seen(as.head, hr)).toMatchObject({ canAnswer: false });
    expect((await ask({ kind: 'stationery', items: [] })).status).toBe(400);
    expect((await as.sect.post('/api/support-requests').send({ unitId: deptUnit, kind: 'hr', subject: 'Not my unit' })).status).toBe(403);

    expect((await as.jam.post(`/api/support-requests/${hr}`).send({ status: 'done' })).status).toBe(404);
    expect((await as.hr.post(`/api/support-requests/${hr}`).send({ status: 'declined' })).status).toBe(400);
    expect((await as.hr.post(`/api/support-requests/${hr}`).send({ status: 'in_progress', note: 'Asking accounts' })).status).toBe(200);
    expect((await as.hr.post(`/api/support-requests/${hr}`).send({ status: 'done' })).status).toBe(200);
    expect((await as.hr.post(`/api/support-requests/${hr}`).send({ status: 'done' })).status).toBe(409);
    expect(await told(who.head.id, 'HR request%')).toHaveLength(2);
    expect((await as.head.post(`/api/support-requests/${fix}`).send({ status: 'done' })).status).toBe(403);
    expect((await as.head.post(`/api/support-requests/${fix}`).send({ status: 'cancelled' })).status).toBe(200);
  });

  it('go to the store manager after a day without an answer', async () => {
    await SupportRequestService.escalate(new Date(Date.now() + 25 * 3_600_000));
    await SupportRequestService.escalate(new Date(Date.now() + 25 * 3_600_000));
    expect(await told(who.sm.id, 'Stationery request: nobody%')).toHaveLength(1);
  });
});

describe('store directory', () => {
  it('lets a head add sections and products and change only their own', async () => {
    const dir = (await as.head.get('/api/mall/directory')).body;
    expect(dir).toMatchObject({ canManage: false, canAdd: true });
    expect(dir.floors[0].sections[0].department).toBe('Saree Department');
    expect((await as.head.post('/api/mall/directory/sections').send({ floorId: dir.floors[0].id, name: 'Wrong', department: 'Nowhere' })).status).toBe(400);
    const sec = await as.head.post('/api/mall/directory/sections').send({ floorId: dir.floors[0].id, name: 'Wedding corner', department: 'Saree Department' });
    expect(sec.status).toBe(201);
    const item = await as.head.post('/api/mall/directory/items').send({ sectionId: sec.body.id, name: 'Kanchi silk', notes: 'Second rack' });
    expect(item.status).toBe(201);
    expect((await as.head.patch(`/api/mall/directory/sections/${sec.body.id}`).send({ name: 'Wedding hall' })).status).toBe(200);
    expect((await as.head.patch(`/api/mall/directory/items/${item.body.id}`).send({ name: 'Kanchi silk saree' })).status).toBe(200);
    expect(await queryOne('SELECT name, notes FROM store_directory_items WHERE id = ?', [item.body.id])).toMatchObject({ name: 'Kanchi silk saree', notes: 'Second rack' });
    const old = dir.floors[0].sections[0];
    expect((await as.head.patch(`/api/mall/directory/sections/${old.id}`).send({ name: 'Changed' })).status).toBe(403);
    expect((await as.head.patch(`/api/mall/directory/items/${old.items[0].id}`).send({ name: 'Changed' })).status).toBe(403);
    expect((await as.head.delete(`/api/mall/directory/items/${item.body.id}`)).status).toBe(403);
    expect((await as.jam.post('/api/mall/directory/sections').send({ floorId: dir.floors[0].id, name: 'No' })).status).toBe(403);
  });
});

describe('messages for the heads', () => {
  it('say in the morning what waits, once', async () => {
    await as.sm.post('/api/department-issues/queries').send({ subject: 'Stock count', question: 'Is the count done?', locationId: dav, departmentId: unit.department_id, targetRole: 'department_head' });
    await FollowUpService.morning(day);
    await FollowUpService.morning(day);
    const mine = await told(who.head.id, 'Your work today');
    expect(mine.length).toBeLessThanOrEqual(1);
    const open = await queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM department_queries WHERE assigned_to = ? AND status = 'open'", [who.head.id]);
    if (Number(open!.n) > 0) expect(mine[0].body).toContain('to answer');
  });
});
