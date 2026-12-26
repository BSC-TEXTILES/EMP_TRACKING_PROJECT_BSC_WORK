import fs from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
type Person = Awaited<ReturnType<typeof addEmployee>>;
const day = today();
let store: number;
let saree: Unit;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
const shiftOf = async (id: number) => (await queryOne<{ shift_code: string | null }>('SELECT shift_code FROM employees WHERE id = ?', [id]))!.shift_code;
const stored = (id: number, date = day) => queryOne<{ status: string; holiday_work: number }>('SELECT status, holiday_work FROM attendance WHERE employee_id = ? AND work_date = ?', [id, date]);
const register = (agent: Agent, person: Person, date = day) => agent.get(`/api/mall/attendance-register?date=${date}&search=${encodeURIComponent(person.name)}`);
const save = (agent: Agent, entries: object[], date = day) => agent.post('/api/mall/attendance-register').send({ date, entries });
const ask = (agent: Agent, person: Person, toShift: string) => agent.post('/api/shift-changes').send({ employeeId: person.id, toShift, reason: 'Evening rush' });

beforeAll(async () => {
  await syncRbac();
  store = await storeId('DAV');
  saree = await sectionOf(store, 'Saree');
  const inSection = { location: store, department: saree.department_id, section: saree.id };
  for (const key of ['a', 'b', 'c', 'd']) who[key] = await addEmployee('employee', inSection);
  who.head = await addEmployee('section_supervisor', inSection);
  who.dept = await addEmployee('department_head', { location: store, department: saree.department_id });
  who.sm = await addEmployee('store_manager', { location: store });
  who.hr = await addEmployee('hr_manager', { location: store });
  who.other = await addEmployee('store_manager', { location: await storeId('SHI') });
  who.reader = await addEmployee('software_manager');
  await makeHead(who.head.id, store, { section: saree.id });
  await makeHead(who.dept.id, store, { department: saree.department_id });
  // Nobody here is on the weekly off today, so an unmarked day reads as not marked.
  await execute('UPDATE employees SET weekly_off_day = MOD(DAYOFWEEK(?), 7), gender = ? WHERE id IN (?, ?, ?, ?)', [day, 'male', who.a.id, who.b.id, who.c.id, who.d.id]);
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  for (const key of ['a', 'head', 'dept', 'sm', 'hr', 'other', 'reader']) as[key] = await signIn(app, who[key].email);
});
afterAll(async () => { await closePool(); });

describe('migration 093', () => {
  it('only adds, and can run twice', async () => {
    const sql = await fs.readFile('../database/migrations/093_holiday_present_and_shift_changes.sql', 'utf8');
    expect(() => assertNonDestructive('093_holiday_present_and_shift_changes.sql', sql)).not.toThrow();
    await ensureStoreOpsSchema();
    await ensureStoreOpsSchema();
    expect(await queryOne("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'shift_change_requests'")).toBeTruthy();
  });
});

describe('the six statuses', () => {
  it('shows the shift name and no shift or closing times', async () => {
    const row = (await register(as.sm, who.a)).body.records[0];
    expect(row).toMatchObject({ status: 'not_marked', shiftCode: 'MEN2', arrivalTime: null, pendingShift: null });
    expect(row).not.toHaveProperty('shiftStartTime');
    expect(row).not.toHaveProperty('scheduledClosingTime');
  });

  it('saves each one and the heads see the same', async () => {
    for (const [status, label] of [['present', 'Present'], ['absent', 'Absent'], ['leave', 'Leave'], ['holiday', 'Holiday'], ['holiday_present', 'Holiday Present']]) {
      expect((await save(as.sm, [{ employeeId: who.a.id, status }])).status, status).toBe(200);
      expect((await register(as.sm, who.a)).body.records[0].statusLabel).toBe(label);
      const seen = (await as.head.get(`/api/department-attendance/register?date=${day}`)).body.records.find((r: { employeeId: number }) => r.employeeId === who.a.id);
      expect(seen.status).toBe(status);
    }
    // Stored as present, so payroll and every older report still count the day as worked.
    expect(await stored(who.a.id)).toMatchObject({ status: 'present', holiday_work: 1 });
    expect((await save(as.sm, [{ employeeId: who.a.id, status: 'half_day', halfDaySession: 'afternoon' }])).status).toBe(200);
    expect(await stored(who.a.id)).toMatchObject({ status: 'half_day', holiday_work: 0 });
  });

  it('returns the version of each row, and refuses to overwrite a newer change', async () => {
    const first = await save(as.sm, [{ employeeId: who.b.id, status: 'present', expectedMarkedAt: null }]);
    expect(first.body.marked).toHaveLength(1);
    const again = await save(as.sm, [{ employeeId: who.b.id, status: 'absent', expectedMarkedAt: first.body.marked[0].markedAt }]);
    expect(again.body).toMatchObject({ saved: 1, conflicts: [] });
    const stale = await save(as.sm, [{ employeeId: who.b.id, status: 'leave', expectedMarkedAt: null }]);
    expect(stale.body.saved).toBe(0);
    expect(stale.body.conflicts[0].currentStatus).toBe('Absent');
  });

  it('counts a worked holiday in the monthly sheet and in the present total', async () => {
    await save(as.sm, [{ employeeId: who.a.id, status: 'holiday_present' }]);
    const res = await as.sm.get(`/api/mall/attendance/monthly?month=${day.slice(0, 7)}&search=${encodeURIComponent(who.a.name)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).toContain('"HP"');
    expect((await register(as.sm, who.a)).body.summary).toMatchObject({ holidayPresentCount: 1, presentCount: 0, attendanceUnits: 1 });
  });

  it('turns Present into Holiday Present on a store holiday when a head marks it', async () => {
    await execute("INSERT INTO holidays (name, holiday_date, holiday_type, location_id) VALUES ('Test festival', ?, 'company', ?)", [day, store]);
    try {
      const res = await as.head.post('/api/department-attendance/mark').send({ date: day, entries: [{ employeeId: who.c.id, status: 'present' }] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await stored(who.c.id)).toMatchObject({ status: 'present', holiday_work: 1 });
      expect((await save(as.sm, [{ employeeId: who.d.id, status: 'holiday_present' }])).status).toBe(200);
      expect((await save(as.sm, [{ employeeId: who.d.id, status: 'half_day', halfDaySession: 'morning' }])).status).toBe(409);
    } finally {
      await execute("DELETE FROM holidays WHERE name = 'Test festival'");
    }
  });

  it('does not take work for a future date, and does not let readers or other stores mark', async () => {
    const later = new Date(Date.parse(`${day}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
    expect((await as.head.post('/api/department-attendance/mark').send({ date: later, entries: [{ employeeId: who.c.id, status: 'present' }] })).status).toBe(400);
    expect((await save(as.sm, [{ employeeId: who.c.id, status: 'holiday_present' }], later)).status).toBe(400);
    for (const key of ['a', 'other', 'reader']) expect((await save(as[key], [{ employeeId: who.c.id, status: 'absent' }])).status, key).toBe(403);
  });

  it('does not change the shift through an attendance save', async () => {
    await save(as.sm, [{ employeeId: who.b.id, status: 'present', shiftCode: 'FEM2' }]);
    expect(await shiftOf(who.b.id)).toBeNull();
  });
});

describe('shift changes', () => {
  it('a head asks, and the shift changes only after approval', async () => {
    const res = await ask(as.head, who.a, 'FEM2');
    expect(res.body).toMatchObject({ status: 'pending', shiftCode: 'MEN2' });
    expect(await shiftOf(who.a.id)).toBeNull();
    expect((await register(as.sm, who.a)).body.records[0].pendingShift).toMatchObject({ toShift: 'FEM2' });
    expect((await ask(as.head, who.a, 'FEM2')).status).toBe(409);
    const told = await query<{ employee_id: number }>("SELECT r.employee_id FROM notification_recipients r JOIN notifications n ON n.id = r.notification_id WHERE n.title = ?", [`Shift change to approve: ${who.a.name}`]);
    expect(told.map((r) => Number(r.employee_id))).toEqual(expect.arrayContaining([who.sm.id, who.hr.id, who.dept.id]));

    for (const key of ['a', 'head', 'other', 'reader']) expect((await as[key].post(`/api/shift-changes/${res.body.id}/review`).send({ approve: true })).status, key).toBe(403);
    expect((await as.sm.post(`/api/shift-changes/${res.body.id}/review`).send({ approve: true })).status).toBe(200);
    expect(await shiftOf(who.a.id)).toBe('FEM2');
    expect((await as.hr.post(`/api/shift-changes/${res.body.id}/review`).send({ approve: false })).status).toBe(409);
  });

  it.each(['dept', 'hr', 'admin'])('%s can approve too', async (key) => {
    const to = (await shiftOf(who.a.id)) === 'FEM2' ? 'MEN2' : 'FEM2';
    const res = await ask(as.head, who.a, to);
    expect((await as[key].post(`/api/shift-changes/${res.body.id}/review`).send({ approve: true })).status).toBe(200);
    expect(await shiftOf(who.a.id)).toBe(to);
  });

  it('a department head cannot approve their own request', async () => {
    const res = await ask(as.dept, who.b, 'FEM2');
    expect(res.body.status).toBe('pending');
    expect((await as.dept.post(`/api/shift-changes/${res.body.id}/review`).send({ approve: true })).status).toBe(403);
    expect((await as.hr.post(`/api/shift-changes/${res.body.id}/review`).send({ approve: false, note: 'Not this week' })).status).toBe(200);
    expect(await shiftOf(who.b.id)).toBeNull();
  });

  it('can be taken back only by the person who asked', async () => {
    const res = await ask(as.head, who.c, 'FEM2');
    expect((await as.dept.post(`/api/shift-changes/${res.body.id}/cancel`)).status).toBe(409);
    expect((await as.head.post(`/api/shift-changes/${res.body.id}/cancel`)).status).toBe(200);
    expect((await ask(as.head, who.c, 'FEM2')).status).toBe(201);
  });

  it('a manager changes it at once, which closes the waiting request', async () => {
    expect((await as.sm.post('/api/shift-changes').send({ employeeId: who.c.id, toShift: 'FEM2' })).body.status).toBe('approved');
    expect(await shiftOf(who.c.id)).toBe('FEM2');
    const list = (await as.head.get('/api/shift-changes')).body;
    expect(list.mode).toBe('request');
    expect(list.requests.some((r: { status: string }) => r.status === 'pending')).toBe(false);
    // Their own shift still needs someone else.
    expect((await as.sm.post('/api/shift-changes').send({ employeeId: who.sm.id, toShift: 'FEM2' })).body.status).not.toBe('approved');
  });

  it('is closed to employees, other stores and unknown shifts', async () => {
    expect((await ask(as.a, who.b, 'FEM2')).status).toBe(403);
    expect((await ask(as.other, who.b, 'FEM2')).status).toBe(403);
    expect((await ask(as.head, who.b, 'NIGHT-X')).status).toBe(400);
    expect((await as.a.get('/api/shift-changes')).body.requests).toEqual([]);
  });

  it('employees cannot change their own shift in their profile', async () => {
    const before = await shiftOf(who.a.id);
    await as.a.patch(`/api/employees/${who.a.id}`).send({ shiftCode: before === 'FEM2' ? 'MEN2' : 'FEM2' });
    expect(await shiftOf(who.a.id)).toBe(before);
  });
});

describe('one Super Admin', () => {
  it('cannot be given to a second person on any screen', async () => {
    const superRole = Number((await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'super_admin'"))!.id);
    const tries = [
      await as.admin.put(`/api/store-org/employees/${who.d.id}/mapping`).send({ locationId: store, departmentId: saree.department_id, sectionId: saree.id, roleId: superRole }),
      await as.admin.put(`/api/user-access/employees/${who.d.id}`).send({ permissionMode: 'full_access', fullProjectAccess: true, idCardMode: 'none', allLocations: true, modules: [] }),
    ];
    expect(tries.map((r) => r.status)).toEqual([403, 403]);
    const role = await queryOne<{ slug: string }>('SELECT r.slug FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ?', [who.d.id]);
    expect(role!.slug).toBe('employee');
  });

  it('an old full-access profile gives no more than the role', async () => {
    await execute("INSERT INTO user_access_profiles (employee_id, permission_mode, full_project_access) VALUES (?, 'full_access', 1) ON DUPLICATE KEY UPDATE permission_mode = 'full_access', full_project_access = 1", [who.d.id]);
    const agent = await signIn(app, who.d.email);
    expect((await agent.get('/api/auth/me')).body.user.permissions).not.toContain('*');
  });

  it('only the Super Admin clears every task', async () => {
    expect((await as.sm.post('/api/tasks/purge-all').send({ confirm: true })).status).toBe(403);
  });
});
