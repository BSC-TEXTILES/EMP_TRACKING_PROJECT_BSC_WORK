import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';

const app = createApp();
const ORIGIN = 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
const tag = Date.now().toString().slice(-6);
type Agent = ReturnType<typeof request.agent>;
interface Section { id: number; department_id: number; floor_id: number }

let admin: Agent;
let store: number;
let saree: Section;
let kids: Section;
const emp: Record<string, number> = {};
const roleOf = async (id: number) => (await queryOne<{ slug: string }>('SELECT r.slug FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ?', [id]))!.slug;

async function login(identifier: string): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}
const mail = (key: string) => `sh-${key.toLowerCase()}-${tag}@workforce.test`;
const seen = async (agent: Agent) => (await agent.get('/api/department-attendance/register')).body.records.map((r: { employeeId: number }) => r.employeeId).sort();
const parcels = (agent: Agent, departmentId: number, sectionId: number | null, n: number) =>
  agent.post('/api/department-stock/inward').send({ stockDate: today(), locationId: store, departmentId, sectionId, cartonsReceived: n, itemsReceived: 0, supplierName: 'Test Mills', referenceNo: `SH-${tag}-${departmentId}-${n}` });

beforeAll(async () => {
  await syncRbac();
  admin = await login('renukaradhya@bsctextiles.in');
  store = Number((await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV'"))!.id);
  const section = async (like: string) => (await queryOne<Section>(
    `SELECT s.id, s.department_id, s.floor_id FROM mall_sections s JOIN departments d ON d.id = s.department_id
     WHERE d.location_id = ? AND d.name LIKE ? AND s.is_active = 1 LIMIT 1`, [store, like]))!;
  saree = await section('Saree%');
  kids = await section('Kids%');
  const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee'");
  const hash = await queryOne<{ password_hash: string }>("SELECT password_hash FROM employees WHERE email = 'renukaradhya@bsctextiles.in'");
  let n = 0;
  for (const key of ['HEAD', 'HEAD2', 'A', 'B', 'C', 'KID']) {
    n += 1;
    emp[key] = (await execute(
      `INSERT INTO employees (employee_code, full_name, email, mobile, password_hash, role_id, location_id, department_id, section_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      [`SH-${key}-${tag}`, `Sh ${key}`, mail(key), `7${tag}${String(n).padStart(3, '0')}`, hash!.password_hash, role!.id, store,
        key === 'KID' ? kids.department_id : null, key === 'KID' ? kids.id : null],
    )).insertId;
  }
});
afterAll(async () => { await closePool(); });

describe('Section and department heads', () => {
  let assignment = 0;
  let head: Agent;

  it('assigning a head gives them a role that can do the work, and only store supervisor roles are allowed', async () => {
    const { roles } = (await admin.get(`/api/store-org/heads?locationId=${store}`)).body;
    const sareeRole = roles.find((r: { slug: string }) => r.slug === 'saree_section_supervisor');
    expect(sareeRole.sopCount).toBe(6);
    const gm = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'general_manager'");
    const res = await admin.post('/api/store-org/heads').send({ employeeId: emp.HEAD, locationId: store, scopeType: 'section', sectionId: saree.id, roleId: sareeRole.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    assignment = res.body.id;
    expect(await roleOf(emp.HEAD)).toBe('saree_section_supervisor');
    expect((await admin.put(`/api/store-org/heads/${assignment}/role`).send({ roleId: gm!.id })).status).toBe(400);
    const listed = (await admin.get(`/api/store-org/heads?locationId=${store}`)).body.heads.find((h: { id: number }) => h.id === assignment);
    expect(listed.ready).toEqual({ attendance: true, stock: true });
    head = await login(mail('HEAD'));
    expect((await head.get('/api/auth/me')).body.user.isSectionHead).toBe(true);
    const mine = (await head.get('/api/store-org/my-section')).body;
    expect(mine.units).toHaveLength(1);
    expect(mine.units[0]).toMatchObject({ sectionId: saree.id, departmentId: saree.department_id });
  });

  it('allocated employees move into the section and are the only ones the head sees', async () => {
    const res = await admin.post(`/api/store-org/heads/${assignment}/team`).send({ employeeIds: [emp.A, emp.B], makeManager: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const a = await queryOne('SELECT section_id, department_id, manager_id, assigned_supervisor_id FROM employees WHERE id = ?', [emp.A]);
    expect(a).toMatchObject({ section_id: saree.id, department_id: saree.department_id, manager_id: emp.HEAD, assigned_supervisor_id: emp.HEAD });
    const visible = await seen(head);
    expect(visible).toEqual(expect.arrayContaining([emp.HEAD, emp.A, emp.B]));
    expect(visible).not.toContain(emp.KID);
    expect(visible).not.toContain(emp.C);
  });

  it('the head marks and submits their own team only', async () => {
    const mark = (id: number) => head.post('/api/department-attendance/mark').send({ date: today(), entries: [{ employeeId: id, status: 'present' }] });
    expect((await mark(emp.A)).status).toBe(200);
    expect((await mark(emp.KID)).status).toBe(403);
    const body = { date: today(), locationId: store, sectionId: saree.id };
    expect((await head.post('/api/department-attendance/submit').send(body)).status).toBe(201);
    const own = await head.get(`/api/department-attendance/register?date=${today()}&locationId=${store}&sectionId=${saree.id}`);
    expect(own.body.submission.submittedByName).toBe('Sh HEAD');
    const other = await admin.get(`/api/department-attendance/register?date=${today()}&locationId=${store}&sectionId=${kids.id}`);
    expect(other.body.submission).toBeNull();
  });

  it('the head enters parcels for their own department and no other', async () => {
    // Other test files also post to this section, so only the increase is checked.
    const received = async () => (await head.get(`/api/department-stock/daily?date=${today()}&locationId=${store}`)).body.records
      .find((r: { sectionId: number }) => r.sectionId === saree.id)?.cartonsReceived ?? 0;
    const before = await received();
    expect((await parcels(head, saree.department_id, saree.id, 7)).status).toBe(201);
    expect((await parcels(head, kids.department_id, null, 3)).status).toBe(403);
    expect(await received() - before).toBe(7);
  });

  it('daily SOPs follow the role instead of showing every role\'s list', async () => {
    const { sops } = (await head.get('/api/role-sop/dashboard')).body;
    expect(sops).toHaveLength(6);
    expect(sops.every((s: { code: string }) => s.code.startsWith('SOP-SAREE-'))).toBe(true);
    expect((await head.post('/api/role-sop/execute').send({ sopDate: today(), templateId: sops[0].templateId, status: 'completed' })).status).toBe(200);
    expect((await head.get('/api/role-sop/dashboard')).body.summary.completed).toBe(1);
  });

  it('two heads of one section each see only the people allocated to them', async () => {
    const second = await admin.post('/api/store-org/heads').send({ employeeId: emp.HEAD2, locationId: store, scopeType: 'section', sectionId: saree.id,
      roleId: (await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'section_supervisor'"))!.id });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    await admin.post(`/api/store-org/heads/${second.body.id}/team`).send({ employeeIds: [emp.C], makeManager: false });
    const one = await seen(head);
    const two = await seen(await login(mail('HEAD2')));
    expect(one).toContain(emp.A); expect(one).not.toContain(emp.C);
    expect(two).toContain(emp.C); expect(two).not.toContain(emp.A);
    const dept = await admin.post('/api/store-org/heads').send({ employeeId: emp.HEAD2, locationId: store, scopeType: 'department', departmentId: kids.department_id });
    expect(dept.status).toBe(409);
  });

  it('removing people and the head undoes access and gives the earlier role back', async () => {
    expect((await admin.post(`/api/store-org/heads/${assignment}/team/remove`).send({ employeeIds: [emp.B] })).status).toBe(200);
    const b = await queryOne<{ section_id: number | null; manager_id: number | null }>('SELECT section_id, manager_id FROM employees WHERE id = ?', [emp.B]);
    expect(b!.section_id).toBeNull();
    expect(b!.manager_id).not.toBe(emp.HEAD);
    const res = await admin.delete(`/api/store-org/heads/${assignment}`);
    expect(res.body).toMatchObject({ ok: true, roleRestored: true });
    expect(await roleOf(emp.HEAD)).toBe('employee');
    expect((await head.post('/api/department-attendance/mark').send({ date: today(), entries: [{ employeeId: emp.A, status: 'absent' }] })).status).toBe(403);
    expect(await query('SELECT id FROM supervisor_assignments WHERE id = ? AND is_active = 1', [assignment])).toHaveLength(0);
  });

  it('ordinary employees cannot open or change head assignments', async () => {
    const agent = await login(mail('KID'));
    expect((await agent.get('/api/store-org/heads')).status).toBe(403);
    expect((await agent.post('/api/store-org/heads').send({ employeeId: emp.KID, locationId: store, scopeType: 'section', sectionId: kids.id })).status).toBe(403);
    expect((await agent.get('/api/store-org/my-section')).body.units).toHaveLength(0);
  });
});
