import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { AuthService } from '../src/services/AuthService.js';
import { createApp } from '../src/index.js';
import { EmployeeService } from '../src/services/EmployeeService.js';
import { addEmployee, makeHead, PASSWORD, sectionOf, signIn, storeId, type Agent } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-6);
let admin: Agent;
let adminId: number;
let store: number;
let dept: number;
let analyst: Awaited<ReturnType<typeof addEmployee>> & { agent: Agent };
let worker: Awaited<ReturnType<typeof addEmployee>>;
let manager: Awaited<ReturnType<typeof addEmployee>>;
const made: number[] = [];

const login = (identifier: string, password = PASSWORD) =>
  request(app).post('/api/auth/login').set('Origin', process.env.APP_ORIGIN || 'http://localhost:5173').send({ identifier, password });
const access = (agent: Agent, employeeIds: number[], give: boolean) => agent.post('/api/user-access/app-access').send({ employeeIds, give });

beforeAll(async () => {
  await ensureStoreOpsSchema();
  await syncRbac();
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  adminId = Number((await queryOne<{ id: number }>("SELECT id FROM employees WHERE email = 'renukaradhya@bsctextiles.in'"))!.id);
  store = await storeId('DAV');
  dept = Number((await queryOne<{ id: number }>('SELECT id FROM departments WHERE location_id = ? AND is_active = 1 LIMIT 1', [store]))!.id);
  const a = await addEmployee('data_analyst', { location: store });
  analyst = { ...a, agent: await signIn(app, a.email) };
  worker = await addEmployee('employee', { location: store, department: dept });
  manager = await addEmployee('store_manager', { location: await storeId('SHI') });
  made.push(a.id, worker.id, manager.id);
});
afterAll(async () => {
  await execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [made]);
  await closePool();
});

describe('Access is given by hand', () => {
  it('people already in the system keep their access, and running the update again changes nothing', async () => {
    await access(admin, [worker.id], false);
    await ensureStoreOpsSchema();
    expect(Number((await queryOne<{ a: number }>('SELECT app_access AS a FROM employees WHERE id = ?', [worker.id]))!.a)).toBe(0);
    await access(admin, [worker.id], true);
    expect((await login(worker.email)).status).toBe(200);
  });

  it('a new person cannot sign in until access is given', async () => {
    const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee'");
    const body = { fullName: `New Person ${tag}`, email: `new-${tag}@workforce.test`, mobile: `7${tag}123`, employeeCode: `N-${tag}`, roleId: role!.id, departmentId: dept, locationId: store, password: PASSWORD };
    const added = await admin.post('/api/employees').send(body);
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
    const id = Number((await queryOne<{ id: number }>('SELECT id FROM employees WHERE email = ?', [body.email]))!.id);
    made.push(id);
    const refused = await login(body.email);
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code ?? refused.body.code).toBe('no_access');

    const row = (await admin.get(`/api/user-access/employees?search=${body.email}&access=none`)).body.employees[0];
    expect(row).toMatchObject({ id, hasAccess: false, assignedModuleCount: 0, lastLoginAt: null });
    expect((await access(admin, [id], true)).body).toEqual({ changed: 1, already: 0, notAllowed: 0 });
    expect((await login(body.email)).status).toBe(200);
  });

  it('a person added in Employee Records also starts without access', async () => {
    const res = await admin.post('/api/employee-master/records').send({ employeeCode: `M-${tag}`, fullName: `Record ${tag}`, locationId: store });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    const row = await queryOne<{ id: number; app_access: number }>('SELECT id, app_access FROM employees WHERE employee_code = ?', [`M-${tag}`]);
    made.push(Number(row!.id));
    expect(Number(row!.app_access)).toBe(0);
  });

  it('taking access away signs the person out, and never touches the Super Admin or yourself', async () => {
    const agent = await signIn(app, worker.email);
    expect((await access(admin, [worker.id, adminId], false)).body).toEqual({ changed: 1, already: 0, notAllowed: 1 });
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    expect((await access(analyst.agent, [analyst.id, adminId], false)).body.changed).toBe(0);
    await access(admin, [worker.id], true);
    expect((await access(await signIn(app, worker.email), [manager.id], false)).status).toBe(403);
  });
});

describe('Reset mail and resigned', () => {
  it('the link sets a new password once', async () => {
    const hash = (await queryOne<{ password_hash: string }>('SELECT password_hash FROM employees WHERE id = ?', [worker.id]))!.password_hash;
    const token = AuthService.passwordResetToken(worker.id, hash);
    const use = (password: string, t = token) => request(app).post('/api/auth/password/reset-link').set('Origin', process.env.APP_ORIGIN || 'http://localhost:5173').send({ token: t, password });
    expect((await use('short-weak1')).status).toBe(400);
    expect((await use('Fresh@Pass2026')).status).toBe(200);
    expect((await login(worker.email, 'Fresh@Pass2026')).status).toBe(200);
    expect((await use('Second@Pass2026')).status).toBe(400);
    expect((await use('Second@Pass2026', `${token}x`)).status).toBe(400);
  });

  it('says so when the mail was not sent, keeps the password, and never logs the link', async () => {
    const res = await admin.post(`/api/employees/${worker.id}/reset-password-mail`).send({});
    expect(res.status).toBe(502);
    expect((await login(worker.email, 'Fresh@Pass2026')).status).toBe(200);
    const row = await queryOne<{ payload: unknown }>("SELECT payload FROM email_deliveries WHERE template = 'password_reset' AND recipient_email = ? ORDER BY id DESC LIMIT 1", [worker.email]);
    expect(JSON.stringify(row!.payload)).not.toContain('reset-password#');
    expect((await (await signIn(app, manager.email)).post(`/api/employees/${worker.id}/reset-password-mail`).send({})).status).toBeGreaterThanOrEqual(403);
  });

  it('nobody is marked resigned from the access page; a person who left can come back without automatic access', async () => {
    expect((await admin.post('/api/employees/resigned').send({ employeeIds: [worker.id], lastDay: '2026-01-31' })).status).toBe(404);
    await EmployeeService.applyResignation(worker.id, adminId, '2026-01-31', 'Moved away');
    expect(await queryOne('SELECT status, exit_reason, app_access FROM employees WHERE id = ?', [worker.id])).toMatchObject({ status: 'inactive', exit_reason: 'Resigned: Moved away', app_access: 0 });
    expect((await login(worker.email, 'Fresh@Pass2026')).status).toBe(403);
    expect((await admin.get(`/api/user-access/employees?state=left&search=${worker.email}`)).body.employees).toHaveLength(1);
    await admin.post(`/api/employees/${worker.id}/status`).send({ status: 'active' });
    expect(await queryOne('SELECT exit_date, app_access FROM employees WHERE id = ?', [worker.id])).toMatchObject({ exit_date: null, app_access: 0 });
  });
});

describe('Ordinary employees have no login', () => {
  it('takes it back once; heads, administrators and people given access by hand keep it', async () => {
    const before = (await query<{ id: number }>('SELECT id FROM employees WHERE app_access = 1')).map((r) => Number(r.id));
    const [plain, head, given, boss, late] = [await addEmployee('employee', { location: store }), await addEmployee('employee', { location: store }), await addEmployee('employee', { location: store }), await addEmployee('store_manager', { location: store }), await addEmployee('employee', { location: store })];
    await makeHead(head.id, store, { section: (await sectionOf(store, 'Saree')).id });
    await admin.post('/api/user-access/app-access').send({ employeeIds: [given.id], give: false });
    const gave = await admin.post('/api/user-access/app-access').send({ employeeIds: [given.id], give: true });
    expect(gave.status, JSON.stringify(gave.body)).toBe(200);
    await execute('UPDATE employees SET app_access = 1 WHERE id IN (?, ?, ?, ?)', [plain.id, head.id, boss.id, late.id]);
    const access = async (id: number) => Number((await queryOne<{ app_access: number }>('SELECT app_access FROM employees WHERE id = ?', [id]))!.app_access);
    await execute("UPDATE system_settings SET setting_key = 'staff_sign_in_removed_test' WHERE setting_key = 'staff_sign_in_removed'");
    try {
      await ensureStoreOpsSchema();
      expect([await access(plain.id), await access(head.id), await access(given.id), await access(boss.id)]).toEqual([0, 1, 1, 1]);
      // The next start changes nothing, so access given later stays.
      await execute('UPDATE employees SET app_access = 1 WHERE id = ?', [late.id]);
      await ensureStoreOpsSchema();
      expect(await access(late.id)).toBe(1);
      expect((await login(plain.email, PASSWORD)).status).toBe(403);
      expect((await login(head.email, PASSWORD)).status).toBe(200);
    } finally {
      await execute(`UPDATE employees SET app_access = 1 WHERE id IN (${before.join(',')})`);
    }
  });
});

describe('The Super Admin gets no tasks', () => {
  it('cannot be chosen by name and is left out of groups', async () => {
    const due = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expect((await admin.post('/api/tasks').send({ title: 'For the boss', assigneeIds: [adminId], dueDate: due, priority: 'medium' })).status).toBe(400);
    expect((await admin.post('/api/store-tasks/assign').send({ title: 'For the boss', targetType: 'employee', assigneeIds: [adminId], locationId: store, dueDate: due })).status).toBe(400);
    const people = (await admin.get('/api/tasks/meta/assignable')).body.employees;
    expect(people.some((p: { id: number }) => p.id === adminId)).toBe(false);
    expect(people.length).toBeGreaterThan(0);
    expect((await admin.get('/api/role-sop/dashboard')).body.sops).toEqual([]);
    expect((await query("SELECT id FROM tasks WHERE title = 'For the boss'")).length).toBe(0);
  });
});

describe('The Data Analyst works like an administrator', () => {
  it('edits any employee, including the number and mobile, in every store', async () => {
    const res = await analyst.agent.patch(`/api/employees/${manager.id}`).send({ employeeCode: `9${tag}`, mobile: `8${tag}456`, fullName: `Renamed ${tag}` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await queryOne('SELECT employee_code, mobile, full_name FROM employees WHERE id = ?', [manager.id])).toMatchObject({ employee_code: `9${tag}`, mobile: `8${tag}456`, full_name: `Renamed ${tag}` });
    const record = await analyst.agent.patch(`/api/employee-master/records/${manager.id}`).send({ employeeCode: `8${tag}`, bloodGroup: 'O+' });
    expect(record.status, JSON.stringify(record.body)).toBe(200);
    expect((await analyst.agent.post(`/api/employees/${manager.id}/reset-password`).send({})).body.temporaryPassword).toBeTruthy();
  });

  it('gives access, but cannot change the Super Admin or roles', async () => {
    expect((await access(analyst.agent, [manager.id], false)).body.changed).toBe(1);
    expect((await access(analyst.agent, [manager.id], true)).body.changed).toBe(1);
    expect((await analyst.agent.post(`/api/employees/${adminId}/reset-password`).send({})).status).toBe(403);
    expect((await analyst.agent.post(`/api/employees/${adminId}/status`).send({ status: 'inactive' })).status).toBe(403);
    const me = (await analyst.agent.get('/api/auth/me')).body;
    expect((me.user ?? me).permissions).not.toContain('roles.manage');
  });

  it('is raised once: later changes to the role are kept', async () => {
    const role = Number((await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'data_analyst'"))!.id);
    await execute("DELETE rp FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.code = 'stock.view'", [role]);
    await syncRbac();
    expect((await query("SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? AND p.code = 'stock.view'", [role])).length).toBe(0);
  });
});
