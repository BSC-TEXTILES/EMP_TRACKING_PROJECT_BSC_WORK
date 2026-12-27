import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { createApp } from '../src/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';

import { EmployeeRequestService } from '../src/services/EmployeeRequestService.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
let dav: number;
let bel: number;
let saree: Unit;
let kids: Unit;
const who: Record<string, { id: number; agent: Agent }> = {};
const staff: Record<string, number> = {};
const made: number[] = [];

const unitOf = async (key: string) => (await who[key].agent.get('/api/store-org/my-section')).body.units[0].id as number;
const ask = async (key: string, employeeId: number, reason?: string) => who[key].agent.post('/api/employee-requests').send({ unitId: await unitOf(key), employeeId, reason });
const placeOf = (id: number) => queryOne<{ department_id: number; section_id: number | null; floor_id: number | null; manager_id: number | null; assigned_supervisor_id: number | null }>(
  'SELECT department_id, section_id, floor_id, manager_id, assigned_supervisor_id FROM employees WHERE id = ?', [id]);
const people = async (key: string, search = '') => (await who[key].agent.get(`/api/employee-requests/people?unitId=${await unitOf(key)}&search=${encodeURIComponent(search)}`)).body.people as { id: number; place: string | null; asked: string | null }[];

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  bel = await storeId('BEL');
  saree = await sectionOf(dav, 'Saree');
  kids = await sectionOf(dav, 'Kids');
  const belSaree = await sectionOf(bel, 'Saree');
  const at = (u: Unit, location = dav) => ({ location, department: u.department_id, section: u.id });
  const add = async (key: string, role: string, place: Parameters<typeof addEmployee>[1]) => {
    const p = await addEmployee(role, place);
    made.push(p.id);
    who[key] = { id: p.id, agent: await signIn(app, p.email) };
  };
  await add('sectionHead', 'section_supervisor', at(saree));
  await makeHead(who.sectionHead.id, dav, { section: saree.id });
  await add('deptHead', 'department_head', { location: dav, department: kids.department_id });
  await makeHead(who.deptHead.id, dav, { department: kids.department_id });
  await add('analyst', 'data_analyst', { location: dav });
  await add('otherAnalyst', 'data_analyst', { location: bel });
  await add('titled', 'employee', { location: dav });
  await add('manager', 'store_manager', { location: dav });
  await add('belManager', 'store_manager', { location: bel });
  await add('employee', 'employee', at(kids));
  let title = await queryOne<{ id: number }>("SELECT id FROM designations WHERE LOWER(title) = 'data analyst' LIMIT 1");
  if (!title) title = { id: Number((await execute("INSERT INTO designations (title, code) VALUES ('Data Analyst', 'DANALYST')")).insertId) };
  await execute('UPDATE employees SET designation_id = ? WHERE id = ?', [title.id, who.titled.id]);
  for (const [key, u, loc] of [['kidsA', kids, dav], ['kidsB', kids, dav], ['kidsC', kids, dav], ['kidsD', kids, dav], ['sareeA', saree, dav], ['belA', belSaree, bel]] as const) {
    staff[key] = (await addEmployee('employee', at(u, loc))).id;
    made.push(staff[key]);
  }
});
afterAll(async () => {
  await execute(`UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id IN (${made.map(() => '?').join(',')})`, made);
  await execute(`UPDATE employees SET status = 'inactive' WHERE id IN (${made.map(() => '?').join(',')})`, made);
  await closePool();
});

describe('asking for an employee', () => {
  it('lists staff of the same store outside the unit, never managers, heads or other stores', async () => {
    const ids = (await people('sectionHead', 'kids')).map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([staff.kidsA, staff.kidsB]));
    const all = new Set([...ids, ...(await people('sectionHead')).map((p) => p.id)]);
    for (const id of [staff.sareeA, staff.belA, who.deptHead.id, who.manager.id, who.sectionHead.id]) expect(all.has(id)).toBe(false);
  });

  it('is only for heads, and only for their own unit and store', async () => {
    const unitId = await unitOf('sectionHead');
    expect((await who.employee.agent.get(`/api/employee-requests/people?unitId=${unitId}`)).status).toBe(403);
    expect((await who.deptHead.agent.post('/api/employee-requests').send({ unitId, employeeId: staff.kidsA })).status).toBe(403);
    expect((await ask('sectionHead', staff.belA)).status).toBe(400);
    expect((await ask('sectionHead', staff.sareeA)).status).toBe(400);
    expect((await ask('sectionHead', who.manager.id)).status).toBe(400);
  });

  it('tells the Data Analyst of the store and the Super Admin, and moves nobody yet', async () => {
    const before = await placeOf(staff.kidsA);
    const res = await ask('sectionHead', staff.kidsA, 'Festival rush');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await placeOf(staff.kidsA)).toEqual(before);
    const told = (await query<{ id: number }>("SELECT nr.employee_id AS id FROM notification_recipients nr JOIN notifications n ON n.id = nr.notification_id WHERE n.title LIKE 'Employee request:%' AND n.created_at > NOW(3) - INTERVAL 1 MINUTE")).map((r) => Number(r.id));
    expect(told).toEqual(expect.arrayContaining([who.analyst.id, who.titled.id, who.manager.id]));
    const supers = (await query<{ id: number }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active'")).map((r) => Number(r.id));
    expect(told).toEqual(expect.arrayContaining(supers));
    for (const id of [who.otherAnalyst.id, who.belManager.id]) expect(told).not.toContain(id);
    expect((await ask('sectionHead', staff.kidsA)).status).toBe(409);
    expect((await people('sectionHead', 'kids')).find((p) => p.id === staff.kidsA)?.asked).toBe('mine');
  });
});

describe('deciding', () => {
  const idFor = async (employeeId: number) => Number((await queryOne<{ id: number }>('SELECT id FROM employee_requests WHERE pending_key = ?', [employeeId]))!.id);
  const review = (key: string, id: number, approve: boolean) => who[key].agent.post(`/api/employee-requests/${id}/review`).send({ approve });

  it('is refused for heads, employees and the managers of another store', async () => {
    const id = await idFor(staff.kidsA);
    for (const key of ['sectionHead', 'deptHead', 'belManager', 'employee']) expect((await review(key, id, true)).status, key).toBe(403);
    // A Data Analyst is an admin of every store, so the list is open to the one of another store too.
    expect((await who.otherAnalyst.agent.get('/api/employee-requests')).body.requests.some((r: { id: number }) => r.id === id)).toBe(true);
    expect((await who.deptHead.agent.get('/api/employee-requests')).body.requests).toEqual([]);
  });

  it('approval by the Data Analyst moves the person to the section, its floor and its head', async () => {
    const id = await idFor(staff.kidsA);
    const res = await review('analyst', id, true);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const place = await placeOf(staff.kidsA);
    const floor = await queryOne<{ floor_id: number }>('SELECT floor_id FROM mall_sections WHERE id = ?', [saree.id]);
    expect(place).toMatchObject({ section_id: saree.id, department_id: saree.department_id, floor_id: floor!.floor_id, manager_id: who.sectionHead.id, assigned_supervisor_id: who.sectionHead.id });
    const team = await who.sectionHead.agent.get(`/api/department-attendance/register?date=${today()}&locationId=${dav}&sectionId=${saree.id}`);
    expect(team.body.records.map((r: { employeeId: number }) => r.employeeId)).toContain(staff.kidsA);
    expect((await review('analyst', id, false)).status).toBe(409);
    // Deciding a request by designation alone gives no other right to change the organisation; the Data Analyst role is an admin role.
    expect((await who.titled.agent.post('/api/store-org/assignments/execute').send({ match: { employeeIds: [staff.kidsB] }, target: { departmentId: saree.department_id } })).status).toBeGreaterThanOrEqual(400);
  });

  it('a department head gets the person into the department, without the old section', async () => {
    expect((await ask('deptHead', staff.sareeA)).status).toBe(201);
    const res = await review('titled', await idFor(staff.sareeA), true);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await placeOf(staff.sareeA)).toMatchObject({ department_id: kids.department_id, section_id: null, assigned_supervisor_id: who.deptHead.id });
  });

  it('a refusal or a taken back request changes nothing', async () => {
    const before = await placeOf(staff.kidsB);
    await ask('sectionHead', staff.kidsB);
    expect((await review('analyst', await idFor(staff.kidsB), false)).status).toBe(200);
    await ask('sectionHead', staff.kidsB);
    const id = await idFor(staff.kidsB);
    expect((await who.deptHead.agent.post(`/api/employee-requests/${id}/cancel`)).status).toBe(409);
    expect((await who.sectionHead.agent.post(`/api/employee-requests/${id}/cancel`)).status).toBe(200);
    expect((await review('analyst', id, true)).status).toBe(409);
    expect(await placeOf(staff.kidsB)).toEqual(before);
  });

  it('a request that cannot be carried out keeps waiting', async () => {
    await ask('sectionHead', staff.kidsC);
    const id = await idFor(staff.kidsC);
    await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id = ?', [who.sectionHead.id]);
    expect((await review('analyst', id, true)).status).toBe(409);
    expect((await queryOne<{ status: string }>('SELECT status FROM employee_requests WHERE id = ?', [id]))!.status).toBe('pending');
    await execute('UPDATE supervisor_assignments SET is_active = 1 WHERE employee_id = ?', [who.sectionHead.id]);
    expect((await review('analyst', id, false)).status).toBe(200);
  });
});

describe('what a head can open', () => {
  it('has the head view with their own permissions only', async () => {
    for (const key of ['sectionHead', 'deptHead']) {
      const me = (await who[key].agent.get('/api/auth/me')).body.user;
      expect(me.headView, key).toBe(true);
      expect(me.roleLevel).toBeLessThan(40);
      for (const p of ['attendance.manage', 'stock.manage', 'tasks.assign', 'leave.approve.manager']) expect(me.permissions, `${key} ${p}`).toContain(p);
      for (const p of ['analytics.view', 'reports.export', 'activity.view.team', 'projects.create', 'collections.view.team', 'reports.review', 'kpi.view.all', 'notifications.send']) expect(me.permissions, `${key} ${p}`).not.toContain(p);
    }
    const manager = (await who.manager.agent.get('/api/auth/me')).body.user;
    expect(manager.headView).toBe(false);
  });

  it('is refused everywhere else, by the server', async () => {
    for (const key of ['sectionHead', 'deptHead']) {
      for (const url of ['/hr/dashboard', '/hr/travel/dashboard', '/travel/dashboard', '/activity/employees-tracking', '/activity/live-devices', '/analytics/overview', '/projects', '/collections', '/groups', '/exports?type=attendance', '/consolidated-eod/dashboard', '/head-location', '/admin/settings', '/store-org/heads']) {
        expect((await who[key].agent.get(`/api${url}`)).status, `${key} ${url}`).toBe(403);
      }
    }
  });

  it('can do the daily round', async () => {
    const units = { sectionHead: `sectionId=${saree.id}`, deptHead: `departmentId=${kids.department_id}` };
    for (const [key, unit] of Object.entries(units)) {
      const { agent } = who[key];
      for (const url of ['/store-org/my-section', `/department-attendance/register?date=${today()}&locationId=${dav}&${unit}`, `/department-stock/daily?date=${today()}&locationId=${dav}`,
        `/role-sop/dashboard?date=${today()}`, '/store-tasks/my-day', '/store-tasks/team-progress', '/shift-changes', '/department-stock/transfers?direction=in&status=in_transit', '/department-issues/dashboard', '/department-eod/history', '/leave?scope=team', '/head-location/mine', '/employee-requests']) {
        const res = await agent.get(`/api${url}`);
        expect(res.status, `${key} ${url} ${JSON.stringify(res.body).slice(0, 200)}`).toBe(200);
      }
      const member = key === 'sectionHead' ? staff.kidsA : staff.kidsD;
      const mark = await agent.post('/api/department-attendance/mark').send({ date: today(), entries: [{ employeeId: member, status: 'present' }] });
      expect(mark.status, `${key} ${JSON.stringify(mark.body)}`).toBeLessThan(300);
    }
  });
});

describe('where heads are', () => {
  const send = (key: string, latitude: number, longitude: number) => who[key].agent.post('/api/head-location/point').send({ latitude, longitude, accuracyM: 20 });
  const seen = async (key: string) => (await who[key].agent.get('/api/head-location')).body.heads.find((h: { employeeId: number }) => h.employeeId === who.sectionHead.id);
  const later = () => execute('UPDATE head_location_points SET recorded_at = recorded_at - INTERVAL 5 MINUTE WHERE employee_id = ?', [who.sectionHead.id]);
  const count = async () => Number((await queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM head_location_points WHERE employee_id = ?', [who.sectionHead.id]))!.n);
  let old: Record<string, unknown>;

  beforeAll(async () => {
    old = (await queryOne<Record<string, unknown>>('SELECT latitude, longitude, geofence_radius_m FROM locations WHERE id = ?', [dav]))!;
    await execute('UPDATE locations SET latitude = 14.46, longitude = 75.92, geofence_radius_m = 200 WHERE id = ?', [dav]);
  });
  afterAll(() => execute('UPDATE locations SET latitude = ?, longitude = ?, geofence_radius_m = ? WHERE id = ?', [old.latitude, old.longitude, old.geofence_radius_m, dav]));

  it('keeps nothing before the head turns it on and checks in', async () => {
    expect((await send('sectionHead', 14.46, 75.92)).body).toMatchObject({ saved: false, reason: 'off' });
    await who.sectionHead.agent.post('/api/head-location/sharing').send({ on: true });
    expect((await send('sectionHead', 14.46, 75.92)).body).toMatchObject({ saved: false, reason: 'not_checked_in' });
    expect(await count()).toBe(0);
    expect((await who.employee.agent.post('/api/head-location/sharing').send({ on: true })).status).toBe(403);
  });

  it('shows in the store and away to the manager while on duty', async () => {
    expect((await who.sectionHead.agent.post('/api/attendance/check-in').send({})).status).toBe(201);
    expect((await send('sectionHead', 14.4601, 75.9201)).body).toMatchObject({ saved: true, insideStore: true });
    expect((await send('sectionHead', 14.4601, 75.9201)).body).toMatchObject({ saved: false, reason: 'just_sent' });
    expect(await seen('manager')).toMatchObject({ state: 'in_store', units: expect.stringContaining('') });
    await later();
    expect((await send('sectionHead', 14.48, 75.92)).body).toMatchObject({ saved: true, insideStore: false });
    const away = await seen('manager');
    expect(away.state).toBe('away');
    expect(away.place.distanceM).toBeGreaterThan(2000);
    expect((await who.manager.agent.get(`/api/head-location/${who.sectionHead.id}/day`)).body.points).toHaveLength(2);
  });

  it('is closed to heads, employees and managers of another store', async () => {
    for (const key of ['sectionHead', 'deptHead', 'employee', 'analyst']) {
      expect((await who[key].agent.get('/api/head-location')).status, key).toBe(403);
      expect((await who[key].agent.get(`/api/head-location/${who.sectionHead.id}/day`)).status, key).toBe(403);
    }
    expect(await seen('belManager')).toBeUndefined();
    expect((await who.belManager.agent.get(`/api/head-location/${who.sectionHead.id}/day`)).status).toBe(403);
    expect((await who.manager.agent.get(`/api/head-location/${who.employee.id}/day`)).status).toBe(404);
  });

  it('stops during a break, after check-out and when turned off, and then hides the last place', async () => {
    const before = await count();
    await later();
    await who.sectionHead.agent.post('/api/attendance/break/start').send({});
    expect((await send('sectionHead', 14.46, 75.92)).body.reason).toBe('break');
    expect(await seen('manager')).toMatchObject({ state: 'on_break', place: null });
    await who.sectionHead.agent.post('/api/attendance/break/end').send({});
    await who.sectionHead.agent.post('/api/head-location/sharing').send({ on: false });
    expect((await send('sectionHead', 14.46, 75.92)).body.reason).toBe('off');
    expect(await seen('manager')).toMatchObject({ state: 'turned_off', place: null });
    await who.sectionHead.agent.post('/api/head-location/sharing').send({ on: true });
    await who.sectionHead.agent.post('/api/attendance/check-out').send({});
    expect((await send('sectionHead', 14.46, 75.92)).body.reason).toBe('not_checked_in');
    expect(await seen('manager')).toMatchObject({ state: 'not_on_duty', place: null });
    expect(await count()).toBe(before);
  });

  it('the schema step is safe to run again', async () => {
    const before = await count();
    await ensureStoreOpsSchema();
    await ensureStoreOpsSchema();
    expect(await count()).toBe(before);
  });
});

describe('resignation, leave and grooming by the head', () => {
  let one: number;
  let two: number;
  let hr: { id: number; agent: Agent };
  const at = () => ({ location: dav, department: kids.department_id, section: kids.id });
  const resign = async (key: string, employeeId: number, lastDay: string) => who[key].agent.post('/api/employee-requests/resignation').send({ unitId: await unitOf(key), employeeId, lastDay, reason: 'New job' });
  const statusOf = async (id: number) => (await queryOne<{ status: string }>('SELECT status FROM employees WHERE id = ?', [id]))!.status;
  beforeAll(async () => {
    one = (await addEmployee('employee', at())).id;
    two = (await addEmployee('employee', at())).id;
    const h = await addEmployee('hr_manager', { location: dav });
    hr = { id: h.id, agent: await signIn(app, h.email) };
    made.push(one, two, h.id);
  });

  it('a head sends it only for the own team, and it changes nothing before it is accepted', async () => {
    expect((await resign('sectionHead', one, today())).status).toBe(403);
    expect((await resign('deptHead', one, '2020-01-01')).status).toBe(400);
    expect((await who.employee.agent.post('/api/employee-requests/resignation').send({ unitId: await unitOf('deptHead'), employeeId: one, lastDay: today() })).status).toBe(403);
    const res = await resign('deptHead', one, today());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await resign('deptHead', one, today())).status).toBe(409);
    expect(await statusOf(one)).toBe('active');
    for (const key of ['deptHead', 'belManager', 'employee']) expect((await who[key].agent.post(`/api/employee-requests/${res.body.id}/review`).send({ approve: true })).status, key).toBe(403);
    const ok = await who.manager.agent.post(`/api/employee-requests/${res.body.id}/review`).send({ approve: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await queryOne('SELECT status, app_access, exit_reason FROM employees WHERE id = ?', [one])).toMatchObject({ status: 'inactive', app_access: 0, exit_reason: 'Resigned: New job' });
  });

  it('a refusal keeps the person; a later last day waits for that day, once', async () => {
    let id = (await resign('deptHead', two, addDays(today(), 10))).body.id;
    expect((await who.analyst.agent.post(`/api/employee-requests/${id}/review`).send({ approve: false })).status).toBe(200);
    id = (await resign('deptHead', two, addDays(today(), 10))).body.id;
    expect((await who.analyst.agent.post(`/api/employee-requests/${id}/review`).send({ approve: true })).status).toBe(200);
    expect(await statusOf(two)).toBe('active');
    expect(await EmployeeRequestService.applyDueResignations()).toBe(0);
    const mine = (await who.deptHead.agent.get('/api/employee-requests?mine=1')).body.requests.find((r: { id: number }) => r.id === id);
    expect(mine).toMatchObject({ kind: 'resign', applied: false, lastDay: addDays(today(), 10) });
    await execute('UPDATE employee_requests SET last_day = ? WHERE id = ?', [addDays(today(), -1), id]);
    expect(await EmployeeRequestService.applyDueResignations()).toBe(1);
    expect(await EmployeeRequestService.applyDueResignations()).toBe(0);
    expect(await statusOf(two)).toBe('inactive');
  });

  it('a head applies for leave for the own team; HR decides; it is shown who applied', async () => {
    const options = await who.deptHead.agent.get(`/api/leave/for/${staff.kidsC}`);
    expect(options.status, JSON.stringify(options.body)).toBe(200);
    expect(options.body.route).toMatchObject({ canApply: true });
    expect(options.body.balances.some((b: { code: string }) => b.code === 'WO')).toBe(false);
    const type = options.body.balances.find((b: { requiresDocument: boolean; isPaid: boolean; available: number }) => !b.requiresDocument && (!b.isPaid || b.available > 0));
    let day = addDays(today(), 20);
    if (new Date(`${day}T12:00:00`).getDay() === 0) day = addDays(day, 1);
    const body = { leaveTypeId: type.leaveTypeId, startDate: day, endDate: day, reason: 'Wedding', hrApproverId: hr.id };
    for (const key of ['sectionHead', 'manager', 'employee']) expect((await who[key].agent.post(`/api/leave/for/${staff.kidsC}`).send(body)).status, key).toBe(403);
    expect((await who.deptHead.agent.post(`/api/leave/for/${who.deptHead.id}`).send(body)).status).toBe(400);
    const res = await who.deptHead.agent.post(`/api/leave/for/${staff.kidsC}`).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await who.deptHead.agent.post(`/api/leave/for/${staff.kidsC}`).send(body)).status).toBe(409);
    const team = (await who.deptHead.agent.get('/api/leave?scope=team')).body;
    const row = (team.items ?? team.requests ?? team.leaves).find((l: { id: number }) => l.id === res.body.id);
    expect(row).toMatchObject({ employeeId: staff.kidsC, canCancel: true });
    expect(row.filedByName).toBeTruthy();
    // The same person's own list belongs to nobody else.
    const other = (await who.sectionHead.agent.get('/api/leave?scope=team')).body;
    expect((other.items ?? other.requests ?? other.leaves).some((l: { id: number }) => l.id === res.body.id)).toBe(false);
    const { status } = (await queryOne<{ status: string }>('SELECT status FROM leave_requests WHERE id = ?', [res.body.id]))!;
    expect(status).not.toBe('approved');
    expect((await who.sectionHead.agent.post(`/api/leave/${res.body.id}/cancel`).send({})).status).toBe(403);
    expect((await who.deptHead.agent.post(`/api/leave/${res.body.id}/cancel`).send({})).status).toBe(200);
  });

  it('grooming: one press ticks the team, leaves out who is away, keeps N/A, and stays inside the team', async () => {
    const team = [staff.kidsC, staff.kidsD];
    const send = (key: string, employeeIds: number[], itemKey?: string) => who[key].agent.post('/api/mall/grooming/check-many').send({ locationId: dav, date: today(), employeeIds, itemKey });
    const roster = async () => (await who.deptHead.agent.get(`/api/mall/grooming?locationId=${dav}&date=${today()}`)).body.employees.filter((e: { employeeId: number }) => team.includes(e.employeeId)) as { employeeId: number; items: { key: string; status: string }[] }[];
    const first = (await roster())[0].items[0].key;
    expect((await send('sectionHead', team)).status).toBe(403);
    expect((await send('employee', team)).status).toBe(403);
    await who.deptHead.agent.put('/api/mall/grooming/item').send({ employeeId: staff.kidsD, locationId: dav, date: today(), itemKey: first, status: 'not_applicable' });
    const col = await send('deptHead', team, first);
    expect(col.status, JSON.stringify(col.body)).toBe(200);
    expect(col.body).toMatchObject({ people: 1, items: 1 });
    expect((await send('deptHead', team)).status).toBe(200);
    for (const e of await roster()) for (const i of e.items) expect(i.status, `${e.employeeId} ${i.key}`).toBe(e.employeeId === staff.kidsD && i.key === first ? 'not_applicable' : 'completed');
    expect((await send('deptHead', team)).body).toMatchObject({ people: 0, items: 0 });
    expect((await who.deptHead.agent.post('/api/mall/grooming/check-many').send({ locationId: dav, date: addDays(today(), 1), employeeIds: team })).status).toBe(400);
  });
});
