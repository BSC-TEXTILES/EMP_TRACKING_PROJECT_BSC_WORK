import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type request from 'supertest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, signIn, storeId } from './helpers.js';

type Agent = ReturnType<typeof request.agent>;
const tag = Date.now().toString().slice(-6);
const app = createApp();
const emp: Record<string, number> = {};
const dept: number[] = [];
let admin: Agent;
let store: number;
let root: number;
let headRole: number;

const managerOf = async (key: string) => Number((await queryOne<{ manager_id: number | null }>('SELECT manager_id FROM employees WHERE id = ?', [emp[key]]))!.manager_id);
const org = async (agent = admin) => (await agent.get('/api/hierarchy/overview')).body;
const place = async () => (await org()).locations.find((l: { id: number }) => l.id === store);
const assign = (body: object) => admin.post('/api/store-org/heads').send({ locationId: store, scopeType: 'department', ...body });

beforeAll(async () => {
  await syncRbac();
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  root = Number((await queryOne<{ id: number }>("SELECT id FROM employees WHERE email = 'renukaradhya@bsctextiles.in'"))!.id);
  store = await storeId('DAV');
  headRole = Number((await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'section_supervisor'"))!.id);
  for (const n of ['One', 'Two', 'Three']) {
    dept.push((await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [`Org ${n} ${tag}`, `OG${n.slice(0, 2)}${tag}`, store])).insertId);
  }
  const people: [string, string, number | null][] = [
    ['HEAD', 'employee', null], ['OTHER', 'employee', null], ['A', 'employee', 0], ['B', 'employee', 1], ['CHOSEN', 'employee', 0], ['BOSS', 'store_manager', 0], ['LATE', 'employee', null],
  ];
  for (const [key, role, d] of people) {
    emp[key] = (await addEmployee(role, { location: store, department: d === null ? null : dept[d] })).id;
    await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [root, emp[key]]);
  }
  await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [emp.BOSS, emp.CHOSEN]);
});
afterAll(async () => {
  // Other test files pick "any manager of the store"; do not leave these people for them.
  const ids = Object.values(emp);
  if (ids.length) {
    await execute(`UPDATE employees SET status = 'inactive', manager_id = NULL WHERE id IN (${ids.join(',')})`);
    await execute(`UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id IN (${ids.join(',')})`);
    await execute(`UPDATE departments SET is_active = 0, head_employee_id = NULL WHERE id IN (${dept.join(',')})`);
  }
  await closePool();
});

describe('One head for several departments, shown in the organisation', () => {
  it('saves nothing when one chosen department is wrong', async () => {
    const other = Number((await queryOne<{ id: number }>("SELECT d.id FROM departments d JOIN locations l ON l.id = d.location_id WHERE l.code = 'SHI' LIMIT 1"))?.id ?? 0);
    expect((await assign({ employeeId: emp.HEAD, unitIds: [dept[0], other || 99999999], roleId: headRole })).status).toBe(400);
    const gm = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'general_manager'");
    expect((await assign({ employeeId: emp.HEAD, unitIds: [dept[0], dept[1]], roleId: gm!.id })).status).toBe(400);
    expect((await assign({ employeeId: emp.HEAD, unitIds: [] })).status).toBe(400);
    expect(await query('SELECT id FROM supervisor_assignments WHERE employee_id = ?', [emp.HEAD])).toHaveLength(0);
  });

  it('makes one person head of several departments and puts their people under them', async () => {
    const res = await assign({ employeeId: emp.HEAD, unitIds: [dept[0], dept[1]], roleId: headRole, placeTeam: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.ids).toHaveLength(2);
    expect(res.body.placed).toBe(2);
    expect(await managerOf('A')).toBe(emp.HEAD);
    expect(await managerOf('B')).toBe(emp.HEAD);
    // A manager somebody chose stays, and a store manager never goes under a department head.
    expect(await managerOf('CHOSEN')).toBe(emp.BOSS);
    expect(await managerOf('BOSS')).toBe(root);
  });

  it('shows the head in the organisation at once, and not as a store manager', async () => {
    const data = await org();
    const node = data.employees.find((e: { id: number }) => e.id === emp.HEAD);
    expect(node.headOf.map((h: { id: number }) => h.id).sort()).toEqual([dept[0], dept[1]].sort());
    expect(node.directReports).toBe(2);
    const loc = await place();
    expect(loc.heads.filter((h: { employeeId: number }) => h.employeeId === emp.HEAD)).toHaveLength(2);
    expect(loc.locationManagers.map((m: { id: number }) => m.id)).not.toContain(emp.HEAD);
  });

  it('saving the store managers list never takes away a head\'s access to the store', async () => {
    const listed = (await admin.get(`/api/hierarchy/locations/${store}/managers`)).body.managers.map((m: { id: number }) => m.id);
    expect(listed).not.toContain(emp.HEAD);
    expect((await admin.put(`/api/hierarchy/locations/${store}/managers`).send({ employeeIds: listed })).status).toBe(200);
    expect(await query('SELECT 1 FROM employee_locations WHERE employee_id = ? AND location_id = ?', [emp.HEAD, store])).toHaveLength(1);
    // Chosen on purpose, the same person does show as a store manager.
    await admin.put(`/api/hierarchy/locations/${store}/managers`).send({ employeeIds: [...listed, emp.HEAD] });
    expect((await place()).locationManagers.map((m: { id: number }) => m.id)).toContain(emp.HEAD);
    await admin.put(`/api/hierarchy/locations/${store}/managers`).send({ employeeIds: listed });
  });

  it('the head can mark the people of every department they look after', async () => {
    const email = (await queryOne<{ email: string }>('SELECT email FROM employees WHERE id = ?', [emp.HEAD]))!.email;
    const head = await signIn(app, email);
    expect((await head.get('/api/store-org/my-section')).body.units).toHaveLength(2);
    const seen = (await head.get('/api/department-attendance/register')).body.records.map((r: { employeeId: number }) => r.employeeId);
    expect(seen).toEqual(expect.arrayContaining([emp.A, emp.B]));
    for (const id of [emp.A, emp.B]) {
      const res = await head.post('/api/department-attendance/mark').send({ date: today(), entries: [{ employeeId: id, status: 'absent' }] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    expect((await head.post('/api/store-org/heads').send({ employeeId: emp.HEAD, locationId: store, scopeType: 'department', unitIds: [dept[2]] })).status).toBe(403);
  });

  it('adding more departments keeps the earlier ones, and repeats are refused', async () => {
    expect((await assign({ employeeId: emp.HEAD, unitIds: [dept[0]] })).status).toBe(409);
    const res = await assign({ employeeId: emp.HEAD, unitIds: [dept[0], dept[2]] });
    expect(res.status).toBe(201);
    expect(res.body.ids).toHaveLength(1);
    const mine = (await admin.get(`/api/store-org/heads?locationId=${store}`)).body.heads.filter((h: { employeeId: number }) => h.employeeId === emp.HEAD);
    expect(mine).toHaveLength(3);
    // A head without a login shows as such, instead of as ready.
    const canSignIn = async () => (await admin.get(`/api/store-org/heads?locationId=${store}`)).body.heads.find((h: { employeeId: number }) => h.employeeId === emp.HEAD).canSignIn;
    await execute('UPDATE employees SET app_access = 0 WHERE id = ?', [emp.HEAD]);
    expect(await canSignIn()).toBe(false);
    await execute('UPDATE employees SET app_access = 1 WHERE id = ?', [emp.HEAD]);
    expect(await canSignIn()).toBe(true);
  });

  it('people who join the department later can be put under the head in one step', async () => {
    await execute('UPDATE employees SET department_id = ? WHERE id = ?', [dept[2], emp.LATE]);
    const row = (await admin.get(`/api/store-org/heads?locationId=${store}`)).body.heads.find((h: { departmentId: number }) => h.departmentId === dept[2]);
    expect(row.toPlace).toBe(1);
    expect((await admin.post(`/api/store-org/heads/${row.id}/place-team`).send({})).body.placed).toBe(1);
    expect(await managerOf('LATE')).toBe(emp.HEAD);
  });

  it('removing a head moves only the people this screen put there: to the other head, or one step up', async () => {
    await assign({ employeeId: emp.OTHER, unitIds: [dept[0]], roleId: headRole, placeTeam: true });
    expect(await managerOf('A')).toBe(emp.HEAD);
    const heads = (await admin.get(`/api/store-org/heads?locationId=${store}`)).body.heads.filter((h: { employeeId: number }) => h.employeeId === emp.HEAD);
    const drop = (d: number) => admin.delete(`/api/store-org/heads/${heads.find((h: { departmentId: number }) => h.departmentId === d).id}`);
    expect((await drop(dept[0])).body.released).toBe(1);
    expect(await managerOf('A')).toBe(emp.OTHER);
    expect(await managerOf('B')).toBe(emp.HEAD);
    await drop(dept[1]);
    // The next role of the store, not straight to the Super Admin.
    const next = await queryOne<{ slug: string }>('SELECT r.slug FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ?', [await managerOf('B')]);
    expect(['assistant_store_manager', 'store_manager']).toContain(next!.slug);
    expect(await managerOf('CHOSEN')).toBe(emp.BOSS);
    const loc = await place();
    expect(loc.heads.filter((h: { employeeId: number }) => h.employeeId === emp.HEAD)).toHaveLength(1);
  });
});

describe('Employee Records sorting', () => {
  it('sorts by Emp ID in counting order and by name, both ways', async () => {
    const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee'");
    const add = async (code: string, name: string) => execute(
      "INSERT INTO employees (employee_code, full_name, email, password_hash, role_id, location_id, status) VALUES (?, ?, ?, 'x', ?, ?, 'active')",
      [code, name, `${code.toLowerCase()}@workforce.test`, role!.id, store]);
    // Plain numbers, as in the stores' own lists.
    const base = Number(`9${tag}`);
    await add(String(base), `Srt${tag} Cee`);
    await add(`${base}0`, `Srt${tag} Aye`);
    await add(`1${tag}`, `Srt${tag} Bee`);
    const list = async (sortBy: string, sortDir: string) =>
      (await admin.get(`/api/employee-master/records?search=Srt${tag}&sortBy=${sortBy}&sortDir=${sortDir}`)).body.items.map((r: { employeeCode: string }) => r.employeeCode);
    const byId = [`1${tag}`, String(base), `${base}0`];
    expect(await list('employeeCode', 'asc')).toEqual(byId);
    expect(await list('employeeCode', 'desc')).toEqual([...byId].reverse());
    expect(await list('fullName', 'asc')).toEqual([`${base}0`, `1${tag}`, String(base)]);
    expect(await list('fullName', 'desc')).toEqual([String(base), `1${tag}`, `${base}0`]);
  });
});
