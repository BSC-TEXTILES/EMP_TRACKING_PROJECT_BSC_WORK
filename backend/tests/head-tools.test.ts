import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { createApp } from '../src/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { KpiService } from '../src/services/KpiService.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const day = today();
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
let dav: number;
let bel: number;
let unit: Unit;
let kids: Unit;
let deptUnit: number;
let sectUnit: number;
const told = (id: number, title: string) => query('SELECT n.id FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE ?', [id, title]);
const roleOf = async (id: number) => (await queryOne<{ slug: string }>('SELECT r.slug FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ?', [id]))!.slug;

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  bel = await storeId('BEL');
  unit = await sectionOf(dav, 'Saree');
  // A section of its own: other test files leave their checklist questions in the first one.
  unit = { ...unit, id: (await execute("INSERT INTO mall_sections (location_id, floor_id, department_id, name, code) VALUES (?, ?, ?, 'Head tools', 'T-HEADTOOLS')", [dav, unit.floor_id, unit.department_id])).insertId };
  kids = await sectionOf(dav, 'Kids');
  const place = { location: dav, department: unit.department_id, section: unit.id };
  for (const key of ['a', 'b', 'c', 'd', 'e']) who[key] = await addEmployee('employee', place);
  who.head = await addEmployee('department_head', { location: dav, department: unit.department_id });
  who.sect = await addEmployee('section_supervisor', place);
  who.kidsHead = await addEmployee('department_head', { location: dav, department: kids.department_id });
  who.kid = await addEmployee('employee', { location: dav, department: kids.department_id, section: kids.id });
  who.jam = await addEmployee('junior_admin_manager', { location: dav });
  who.sm = await addEmployee('store_manager', { location: dav });
  who.belSm = await addEmployee('store_manager', { location: bel });
  who.belStaff = await addEmployee('employee', { location: bel });
  who.hr = await addEmployee('hr_manager', { location: dav });
  const signing = ['head', 'sect', 'kidsHead', 'jam', 'sm', 'belSm', 'hr', 'b'];
  await execute('UPDATE employees SET app_access = (id IN (?)) WHERE id IN (?)', [signing.map((k) => who[k].id), Object.values(who).map((p) => p.id)]);
  await makeHead(who.head.id, dav, { department: unit.department_id });
  await makeHead(who.sect.id, dav, { section: unit.id });
  await makeHead(who.kidsHead.id, dav, { department: kids.department_id });
  const idOf = async (p: Person) => Number((await queryOne<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ?', [p.id]))!.id);
  [deptUnit, sectUnit] = [await idOf(who.head), await idOf(who.sect)];
  for (const key of signing) as[key] = await signIn(app, who[key].email);
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
});
afterAll(async () => { await closePool(); });

describe('own checklist with own questions', () => {
  const url = () => `/api/my-unit/${sectUnit}/checklist`;
  const add = (title: string, answerType?: string) => as.sect.post(url()).send({ titles: [title], answerType });
  const line = async (title: string) => (await as.sect.get(url())).body.items.find((i: { title: string }) => i.title === title);
  const answer = async (title: string, value: string | null) => as.sect.put(`${url()}/${(await line(title)).id}/mark`).send({ answer: value });

  it('starts empty, takes questions with a chosen kind of answer and stays with its own unit', async () => {
    expect((await as.sect.get(url())).body).toMatchObject({ items: [], answerTypes: expect.arrayContaining([expect.objectContaining({ key: 'yesno' }), expect.objectContaining({ key: 'number' })]) });
    for (const [title, kind] of [['Mannequins dressed'], ['Lights working', 'yesno'], ['Trial room', 'rating'], ['Customers', 'number'], ['Remark', 'text'], ['Escalator']]) expect((await add(title, kind)).status, title).toBe(201);
    expect((await add('Wrong', 'stars')).status).toBe(400);
    // Other test files may have left questions in the list of the department.
    expect((await as.head.get(`/api/my-unit/${deptUnit}/checklist`)).body.items.map((i: { title: string }) => i.title), 'the department has a list of its own').not.toContain('Mannequins dressed');
    expect((await as.head.get(url())).status).toBe(403);
  });

  it('takes the answers of the question and NA, and nothing else', async () => {
    expect((await answer('Mannequins dressed', 'done')).status).toBe(200);
    expect((await answer('Lights working', 'no')).status).toBe(200);
    expect((await answer('Lights working', 'good')).status).toBe(400);
    expect((await answer('Trial room', 'average')).status).toBe(200);
    expect((await answer('Customers', 'many')).status).toBe(400);
    expect((await answer('Customers', '120')).status).toBe(200);
    expect((await answer('Escalator', 'na')).status).toBe(200);
    expect(await line('Mannequins dressed')).toMatchObject({ label: 'Done', result: 'done', done: true });
    expect(await line('Lights working')).toMatchObject({ label: 'No', result: 'not_done', done: false });
    expect(await line('Customers')).toMatchObject({ label: '120', result: 'done' });
    expect(await line('Escalator')).toMatchObject({ label: 'NA', result: 'na', done: false });
    expect(await line('Remark')).toMatchObject({ label: null, result: 'open' });
    expect((await answer('Escalator', null)).status).toBe(200);
    expect(await line('Escalator')).toMatchObject({ result: 'open' });
    expect((await answer('Escalator', 'na')).status).toBe(200);
    // Phones that still have the old page open send only done or not.
    expect((await as.sect.put(`${url()}/${(await line('Remark')).id}/mark`).send({ done: true })).status).toBe(200);
    expect(await line('Remark')).toMatchObject({ result: 'done' });
  });

  it('is submitted and downloaded with the answers', async () => {
    expect((await as.sect.post(`${url()}/submit`).send({ remarks: null })).status).toBe(200);
    expect((await answer('Customers', '5')).status).toBe(409);
    for (const format of ['pdf', 'xlsx']) expect((await as.sect.get(`${url()}/export?date=${day}&format=${format}`)).status).toBe(200);
  });
});

describe('end-of-day report', () => {
  it('goes out without a stock entry and without a reason', async () => {
    const active = (await query<{ id: number }>('SELECT id FROM role_sop_templates WHERE is_active = 1')).map((t) => t.id);
    await execute('UPDATE role_sop_templates SET is_active = 0');
    await execute("INSERT INTO attendance (employee_id, work_date, status, source, marked_by) SELECT id, ?, 'present', 'register', ? FROM employees WHERE location_id = ? AND department_id = ? AND status = 'active' ON DUPLICATE KEY UPDATE status = 'present'", [day, who.head.id, dav, unit.department_id]);
    const draft = await as.head.post('/api/department-eod/generate').send({ businessDate: day, locationId: dav, departmentId: unit.department_id });
    expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
    expect(JSON.stringify(draft.body.warnings ?? draft.body.validationWarnings ?? [])).not.toMatch(/stock/i);
    // Only what was on before: some lists are switched off on purpose.
    await execute('UPDATE role_sop_templates SET is_active = 1 WHERE id IN (?)', [active]);
  });
});

describe('somebody is leaving', () => {
  const send = (key: string, employeeId: number, lastDay = addDays(day, 5)) => as[key].post('/api/exits').send({ employeeId, lastDay, reason: 'Moving away' });
  const names = async (key: string) => (await as[key].get('/api/exits/people')).body.people.map((p: { id: number }) => p.id);

  it('is reported by a head for the own team, and waits for a manager', async () => {
    const mine = await names('head');
    expect(mine).toContain(who.a.id);
    expect(mine).not.toContain(who.kid.id);
    expect(mine).not.toContain(who.head.id);
    expect((await send('head', who.kid.id)).status).toBe(403);
    expect((await send('head', who.head.id)).status).toBe(400);
    const res = await send('head', who.a.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.status ?? 'pending').toBe('pending');
    expect((await told(who.sm.id, 'Resignation%')).length).toBeGreaterThan(0);
    expect(await names('head')).not.toContain(who.a.id);
    expect((await send('head', who.a.id)).status).toBe(409);
    // Still at work until a manager says yes.
    expect((await as.head.get('/api/exits')).body.people.map((p: { employeeId: number }) => p.employeeId)).not.toContain(who.a.id);
  });

  it('is recorded at once by HR, in the own store only', async () => {
    expect((await as.b.get('/api/exits/people')).body.people).toEqual([]);
    expect((await send('b', who.c.id)).status).toBe(403);
    expect(await names('hr')).not.toContain(who.belStaff.id);
    expect((await send('hr', who.belStaff.id)).status).toBe(403);
    expect((await send('hr', who.hr.id)).status).toBe(400);
    const res = await send('hr', who.c.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.status).toBe('approved');
    expect((await as.hr.get('/api/exits')).body.people.map((p: { employeeId: number }) => p.employeeId)).toContain(who.c.id);
    expect((await queryOne<{ status: string }>('SELECT status FROM employees WHERE id = ?', [who.c.id]))!.status).toBe('active');
  });

  it('lets a store manager without the employee right send it for approval', async () => {
    const res = await send('sm', who.d.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const manages = (await as.sm.get('/api/auth/me')).body.user.permissions.includes('employees.manage');
    expect(res.body.status).toBe(manages ? 'approved' : 'pending');
    expect((await send('belSm', who.e.id)).status).toBe(403);
    expect((await send('sm', who.sm.id)).status).toBe(400);
  });
});

describe('a department head chooses section heads', () => {
  const url = (id = unit.id, u = deptUnit) => `/api/my-unit/${u}/sections/${id}/head`;
  const headsOf = async () => (await as.head.get(`/api/my-unit/${deptUnit}/sections`)).body.sections.find((s: { id: number }) => s.id === unit.id).headList as { assignmentId: number; employeeId: number; canSignIn: boolean; canRemove: boolean }[];

  it('from the own team, for the own sections, with the plain section role', async () => {
    expect((await as.head.post(url()).send({ employeeId: who.kid.id })).status).toBe(403);
    expect((await as.head.post(url(kids.id)).send({ employeeId: who.b.id })).status).toBe(403);
    expect((await as.sect.post(url(unit.id, sectUnit)).send({ employeeId: who.b.id })).status).toBe(403);
    expect((await as.head.post(url()).send({ employeeId: who.head.id })).status).toBe(400);
    const res = await as.head.post(url()).send({ employeeId: who.b.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.canSignIn).toBe(true);
    expect(await roleOf(who.b.id)).toBe('section_supervisor');
    expect((await told(who.b.id, 'You are now head of%')).length).toBe(1);
    const other = await as.head.post(url()).send({ employeeId: who.e.id });
    expect(other.body.canSignIn).toBe(false);
    expect((await told(who.sm.id, '%is now head of%')).length).toBe(2);
    // The usual page stays closed to department heads.
    expect((await as.head.post('/api/store-org/section-heads').send({ employeeId: who.d.id, locationId: dav, scopeType: 'section', sectionId: unit.id })).status).toBeGreaterThanOrEqual(400);
  });

  it('and takes back only those they chose', async () => {
    const list = await headsOf();
    const mine = list.find((h) => h.employeeId === who.e.id)!;
    const given = list.find((h) => h.employeeId === who.sect.id)!;
    expect(mine).toMatchObject({ canSignIn: false, canRemove: true });
    expect(given.canRemove).toBe(false);
    expect((await as.head.delete(`${url()}/${given.assignmentId}`)).status).toBe(403);
    const res = await as.head.delete(`${url()}/${mine.assignmentId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await roleOf(who.e.id)).toBe('employee');
    expect((await headsOf()).map((h) => h.employeeId)).not.toContain(who.e.id);
  });
});

describe('heads at work', () => {
  const ids = async (key: string, q = '') => (await as[key].get(`/api/heads-work${q}`)).body.people.map((p: { id: number }) => p.id) as number[];

  it('shows each viewer the heads below them', async () => {
    const own = await ids('head');
    expect(own).toEqual(expect.arrayContaining([who.sect.id, who.b.id]));
    for (const p of [who.head, who.kidsHead, who.jam]) expect(own).not.toContain(p.id);
    const store = await ids('sm');
    expect(store).toEqual(expect.arrayContaining([who.sect.id, who.head.id, who.kidsHead.id, who.jam.id]));
    expect(store).not.toContain(who.sm.id);
    const elsewhere = await ids('belSm');
    for (const p of [who.head, who.jam, who.sect]) expect(elsewhere).not.toContain(p.id);
    expect(await ids('admin')).toEqual(expect.arrayContaining([who.head.id, who.jam.id]));
    expect((await as.sect.get('/api/heads-work')).status).toBe(403);
    expect((await as.jam.get('/api/heads-work')).status).toBe(403);
    expect((await as.head.get(`/api/heads-work/${who.kidsHead.id}`)).status).toBe(403);
    expect((await as.belSm.get(`/api/heads-work/${who.jam.id}`)).status).toBe(403);
    expect((await as.sm.get(`/api/heads-work?date=${addDays(day, 1)}`)).status).toBe(400);
  });

  it('shows what a section head did today', async () => {
    const list = (await as.head.get('/api/heads-work')).body.people.find((p: { id: number }) => p.id === who.sect.id);
    expect(list).toMatchObject({ kind: 'section', checklist: { done: 6, all: 6 } });
    expect(list.checklist.submittedAt).toBeTruthy();
    expect(list.team.marked).toBeGreaterThan(0);
    const one = (await as.head.get(`/api/heads-work/${who.sect.id}`)).body;
    expect(one.checklist.map((c: { label: string }) => c.label)).toEqual(expect.arrayContaining(['No', '120', 'NA']));
    expect(one.steps.map((s: { what: string }) => s.what)).toEqual(expect.arrayContaining(['Submitted the checklist', 'Added to the checklist']));
    const earlier = (await as.head.get(`/api/heads-work/${who.sect.id}?date=${addDays(day, -1)}`)).body;
    expect(earlier.steps).toEqual([]);
  });
});

describe('Junior Admin Manager', () => {
  it('sees the people and the attendance of the own store, and only that store', async () => {
    const { body } = await as.jam.get('/api/auth/me');
    expect(body.user.permissions).toContain('attendance.view.all');
    expect(body.user.permissions).not.toContain('employees.manage');
    const list = await as.jam.get('/api/employees?pageSize=200');
    expect(list.status).toBe(200);
    const codes = (list.body.items ?? list.body.employees).map((e: { id: number }) => e.id);
    expect(codes).toContain(who.a.id);
    expect(codes).not.toContain(who.belStaff.id);
    const team = await as.jam.get(`/api/department-attendance?date=${day}&locationId=${dav}`);
    expect(team.status, JSON.stringify(team.body).slice(0, 200)).toBeLessThan(500);
  });

  it('is offered the right once; taking it away stays', async () => {
    const [role] = await query<{ id: number }>("SELECT id FROM roles WHERE slug = 'junior_admin_manager'");
    const [perm] = await query<{ id: number }>("SELECT id FROM permissions WHERE code = 'attendance.view.all'");
    await execute('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?', [role.id, perm.id]);
    await syncRbac();
    expect(await query('SELECT 1 FROM role_permissions WHERE role_id = ? AND permission_id = ?', [role.id, perm.id])).toEqual([]);
    await execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [role.id, perm.id]);
  });
});

describe('performance', () => {
  const period = day.slice(0, 7);
  const score = async (id: number, key: string) => (await KpiService.computeMetrics(id, period)).scores.find((s) => s.key === key)!;

  it('counts a half day as half and measures the days marked so far', async () => {
    const p = await addEmployee('employee', { location: dav, department: kids.department_id });
    expect(await score(p.id, 'attendance')).toMatchObject({ available: false });
    await execute("INSERT INTO attendance (employee_id, work_date, status, source) VALUES (?, ?, 'half_day', 'register')", [p.id, `${period}-01`]);
    expect(await score(p.id, 'attendance')).toMatchObject({ score: 50, note: expect.stringContaining('0.5 of 1') });
    expect(await score(p.id, 'reporting_discipline'), 'nobody is pulled down by reports they never send').toMatchObject({ available: false });
  });

  it('uses the weights that were saved', async () => {
    const { templateId, parameters } = await KpiService.parameters();
    const usual = parameters.map(({ key, weight }) => ({ key, weight }));
    const changed = usual.map((w) => ({ key: w.key, weight: w.key === 'attendance' ? 70 : 5 }));
    expect((await as.admin.put('/api/kpi/parameters').send({ templateId, weights: changed })).status).toBe(200);
    expect((await score(who.a.id, 'attendance')).weight).toBe(70);
    await as.admin.put('/api/kpi/parameters').send({ templateId, weights: usual });
  });

  it('is worked out, changed and published for the own store only', async () => {
    const all = async () => new Set((await query<{ employee_id: number }>('SELECT employee_id FROM employee_kpi_records WHERE period = ?', [period])).map((r) => Number(r.employee_id)));
    await execute('DELETE FROM employee_kpi_records WHERE period = ?', [period]);
    const res = await as.belSm.post('/api/kpi/generate').send({ period });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await all()).not.toContain(who.a.id);
    expect((await as.belSm.post('/api/kpi/generate').send({ period, employeeIds: [who.a.id] })).status).toBe(403);
    expect((await as.admin.post('/api/kpi/generate').send({ period, employeeIds: [who.a.id, who.sm.id] })).status).toBe(200);
    const record = await queryOne<{ id: number }>('SELECT id FROM employee_kpi_records WHERE employee_id = ? AND period = ?', [who.a.id, period]);
    expect((await as.belSm.post(`/api/kpi/${record!.id}/review`).send({ managerComment: 'x' })).status).toBe(403);
    const own = await queryOne<{ id: number }>('SELECT id FROM employee_kpi_records WHERE employee_id = ? AND period = ?', [who.sm.id, period]);
    expect((await as.sm.post(`/api/kpi/${own!.id}/review`).send({ managerComment: 'x' })).status).toBe(403);
    // Nobody sees their own score before it is published.
    expect((await as.sm.get(`/api/kpi/${own!.id}`)).status).toBe(403);
    expect((await as.sm.get(`/api/kpi?period=${period}`)).body.items).toEqual([]);
    await execute("UPDATE employee_kpi_records SET status = 'published' WHERE id = ?", [own!.id]);
    expect((await as.sm.get(`/api/kpi?period=${period}`)).body.items).toMatchObject([{ id: own!.id, partsAll: 7 }]);
    expect((await as.admin.post('/api/kpi/generate').send({ period: `${Number(period.slice(0, 4)) + 1}-01` })).status).toBe(400);
  });
});

describe('database additions', () => {
  it('can run twice without changing anything', async () => {
    const columns = () => query("SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('section_checklist_items','section_checklist_marks') ORDER BY 1, 2");
    const before = await columns();
    expect(JSON.stringify(before)).toContain('answer_type');
    await ensureStoreOpsSchema();
    await ensureStoreOpsSchema();
    expect(await columns()).toEqual(before);
  });
});
