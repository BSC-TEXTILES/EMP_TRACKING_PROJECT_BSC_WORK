import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';

/**
 * Deleting a designation removes it. Previously "delete" only set it Inactive,
 * so deleted designations stayed in the list and the success message was wrong.
 */

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
const sfx = Date.now().toString().slice(-5);
let admin: request.Agent;

async function create(title: string) {
  const res = await admin.post('/api/employees/designations').send({ title });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
const exists = async (id: number) => Boolean(await queryOne('SELECT id FROM designations WHERE id = ?', [id]));
async function listed(id: number) {
  const res = await admin.get('/api/store-org/designations?includeInactive=true');
  return res.body.designations.some((d: { id: number }) => d.id === id);
}
async function employeeWith(designationId: number, status: 'active' | 'inactive', n: number) {
  const tpl = await queryOne<{ role_id: number; location_id: number; password_hash: string }>(
    "SELECT role_id, location_id, password_hash FROM employees WHERE email = 'renukaradhya@bsctextiles.in'",
  );
  const staffRole = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee'");
  const r = await execute(
    `INSERT INTO employees (employee_code, full_name, email, mobile, password_hash, role_id, location_id, designation_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`DEL${sfx}${n}`, `Del Test ${n}`, `del${sfx}${n}@designation.test`, `9000${sfx}${n}`.slice(0, 10), tpl!.password_hash, staffRole!.id, tpl!.location_id, designationId, status],
  );
  return Number(r.insertId);
}

beforeAll(async () => {
  admin = request.agent(app);
  expect((await admin.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: 'renukaradhya@bsctextiles.in', password: PASSWORD })).status).toBe(200);
});

afterAll(async () => {
  await closePool();
});

describe('Designation delete', () => {
  it('removes an unused designation from the database and the list', async () => {
    const id = await create(`Temp Designation ${sfx}`);
    const res = await admin.delete(`/api/employees/designations/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.outcome).toBe('removed');
    expect(await exists(id)).toBe(false);
    expect(await listed(id)).toBe(false);
  });

  it('an Inactive designation can be deleted too', async () => {
    const id = await create(`Inactive Designation ${sfx}`);
    await execute('UPDATE designations SET is_active = 0 WHERE id = ?', [id]);
    expect((await admin.delete(`/api/employees/designations/${id}?force=true`)).body.outcome).toBe('removed');
    expect(await exists(id)).toBe(false);
  });

  it('a designation held by active staff needs force; force unassigns them and deletes it', async () => {
    const id = await create(`Held Designation ${sfx}`);
    const empId = await employeeWith(id, 'active', 1);
    const blocked = await admin.delete(`/api/employees/designations/${id}`);
    expect(blocked.status).toBe(409);
    expect(await exists(id)).toBe(true);

    const forced = await admin.delete(`/api/employees/designations/${id}?force=true`);
    expect(forced.status, JSON.stringify(forced.body)).toBe(200);
    expect(forced.body.outcome).toBe('removed');
    expect(await exists(id)).toBe(false);
    const emp = await queryOne<{ designation_id: number | null; status: string }>('SELECT designation_id, status FROM employees WHERE id = ?', [empId]);
    expect(emp).toEqual({ designation_id: null, status: 'active' }); // the employee record itself is kept
  });

  it('a designation held only by former staff is deleted without force', async () => {
    const id = await create(`Former Designation ${sfx}`);
    await employeeWith(id, 'inactive', 2);
    const res = await admin.delete(`/api/employees/designations/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await exists(id)).toBe(false);
  });

  it('bulk delete of 25 designations removes all 25', async () => {
    const ids: number[] = [];
    for (let i = 0; i < 25; i += 1) ids.push(await create(`Bulk ${sfx} ${String(i).padStart(2, '0')}`));
    for (const id of ids) expect((await admin.delete(`/api/employees/designations/${id}?force=true`)).body.outcome).toBe('removed');
    const left = await queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM designations WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    expect(Number(left!.n)).toBe(0);
  });
});
