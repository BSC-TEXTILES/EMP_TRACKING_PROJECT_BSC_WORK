import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const day = today();
let dav: number;
let shi: number;
let unit: Unit;
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
const board = async (agent: Agent) => {
  const res = await agent.get('/api/me/store-dashboard');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const waiting = (b: { waiting: { key: string; count: number }[] }, key: string) => b.waiting.find((w) => w.key === key)?.count ?? 0;

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  shi = await storeId('SHI');
  unit = await sectionOf(dav, 'Saree');
  const place = { location: dav, department: unit.department_id, section: unit.id };
  for (const key of ['a', 'b', 'c', 'd']) who[key] = await addEmployee('employee', place);
  who.head = await addEmployee('department_head', { location: dav, department: unit.department_id });
  await makeHead(who.head.id, dav, { department: unit.department_id });
  who.sm = await addEmployee('store_manager', { location: dav });
  who.hr = await addEmployee('hr_manager', { location: dav });
  who.other = await addEmployee('store_manager', { location: shi });
  await execute('UPDATE employees SET weekly_off_day = MOD(DAYOFWEEK(?), 7)', [day]);
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  for (const key of ['a', 'head', 'sm', 'hr', 'other']) as[key] = await signIn(app, who[key].email);
});
afterAll(async () => {
  // Other test files expect the usual Sunday off.
  await execute('UPDATE employees SET weekly_off_day = 0');
  await closePool();
});

describe('manager dashboard', () => {
  it('counts the same people as the attendance register', async () => {
    const before = await board(as.sm);
    const save = await as.sm.post('/api/mall/attendance-register').send({ date: day, entries: [
      { employeeId: who.a.id, status: 'holiday_present' }, { employeeId: who.b.id, status: 'half_day', halfDaySession: 'morning' },
      { employeeId: who.c.id, status: 'absent' }, { employeeId: who.d.id, status: 'leave' }] });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    const after = await board(as.sm);
    expect(after.total.atWork - before.total.atWork).toBe(2);
    expect(after.total.absent - before.total.absent).toBe(1);
    expect(after.total.leave - before.total.leave).toBe(1);
    expect(before.total.notMarked - after.total.notMarked).toBe(4);

    for (const agent of [as.sm, as.admin]) {
      const b = await board(agent);
      const s = (await agent.get(`/api/mall/attendance-register?date=${day}`)).body.summary;
      expect(b.total).toMatchObject({ staff: s.total, atWork: s.presentCount + s.holidayPresentCount + s.halfDayCount + s.onDutyCount, absent: s.absentCount, leave: s.onLeaveCount, notMarked: s.notMarkedCount });
    }
  });

  it('shows a store manager only their own store', async () => {
    expect((await board(as.sm)).stores.map((s: { id: number }) => s.id)).toEqual([dav]);
    const other = await board(as.other);
    expect(other.stores.map((s: { id: number }) => s.id)).toEqual([shi]);
    expect(other.openDepartments.every((d: { locationId: number }) => d.locationId === shi)).toBe(true);
    expect((await board(as.admin)).stores.length).toBeGreaterThan(1);
  });

  it('follows the store chosen in the top bar', async () => {
    const res = await as.admin.get('/api/me/store-dashboard').set('X-Location-Id', String(shi));
    expect(res.body.stores.map((s: { id: number }) => s.id)).toEqual([shi]);
  });

  it('counts an issue that names a store but no department', async () => {
    const mine = async () => (await board(as.sm)).stores[0].openIssues;
    const before = await mine();
    await execute("INSERT INTO issues (issue_no, title, description, category, priority, status, reporter_id, location_id) VALUES (?, 'Lift stopped', 'Lift stopped', 'other', 'high', 'open', ?, ?)", [`T-${Date.now()}`, who.sm.id, dav]);
    expect(await mine()).toBe(before + 1);
  });

  it('names the department that is not finished, with its head', async () => {
    const row = (await board(as.sm)).openDepartments.find((d: { id: number }) => d.id === unit.department_id);
    expect(row).toMatchObject({ reportIn: false });
    expect(row.headName).toContain(who.head.name);
  });

  it('lists a shift change for the people who can approve it, until it is decided', async () => {
    const before = waiting(await board(as.sm), 'shifts');
    const other = waiting(await board(as.other), 'shifts');
    const req = await as.head.post('/api/shift-changes').send({ employeeId: who.a.id, toShift: 'FEM2' });
    expect(waiting(await board(as.sm), 'shifts')).toBe(before + 1);
    expect(waiting(await board(as.other), 'shifts')).toBe(other);
    await as.sm.post(`/api/shift-changes/${req.body.id}/review`).send({ approve: true });
    expect(waiting(await board(as.sm), 'shifts')).toBe(before);
  });

  it('opens for HR, and is closed to department heads, who have My Section, and to employees', async () => {
    await board(as.hr);
    expect((await as.head.get('/api/me/store-dashboard')).status).toBe(403);
    expect((await as.a.get('/api/me/store-dashboard')).status).toBe(403);
  });

  it('the consolidated report counts leave and half days too', async () => {
    const res = await as.sm.get(`/api/consolidated-eod/dashboard?date=${day}`);
    const row = res.body.departments.find((d: { departmentId: number }) => d.departmentId === unit.department_id);
    expect(row.present).toBeGreaterThanOrEqual(1);
    expect(row.half).toBeGreaterThanOrEqual(1);
    expect(res.body.storeSummary.totalLeave).toBeGreaterThanOrEqual(1);
  });
});
