import request from 'supertest';
import { expect } from 'vitest';
import type { createApp } from '../src/index.js';
import { execute, queryOne } from '../src/db/index.js';

export const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
export type Agent = ReturnType<typeof request.agent>;

export async function signIn(app: ReturnType<typeof createApp>, identifier: string): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', process.env.APP_ORIGIN || 'http://localhost:5173').send({ identifier, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

let serial = 0;
const run = Date.now().toString().slice(-6);

/** Adds an active employee with the shared test password. */
export async function addEmployee(roleSlug: string, place: { location?: number | null; department?: number | null; section?: number | null } = {}) {
  serial += 1;
  const key = `${run}${String(serial).padStart(3, '0')}`;
  const role = await queryOne<{ id: number }>('SELECT id FROM roles WHERE slug = ?', [roleSlug]);
  const hash = await queryOne<{ password_hash: string }>("SELECT password_hash FROM employees WHERE email = 'renukaradhya@bsctextiles.in'");
  const email = `t-${roleSlug.replace(/_/g, '-')}-${key}@workforce.test`;
  const name = `Test ${roleSlug} ${key}`;
  const { insertId: id } = await execute(
    `INSERT INTO employees (employee_code, full_name, email, mobile, password_hash, role_id, location_id, department_id, section_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
    [`T-${key}`, name, email, `6${key}`, hash!.password_hash, role!.id, place.location ?? null, place.department ?? null, place.section ?? null],
  );
  return { id, email, name, roleId: Number(role!.id) };
}

export interface Unit { id: number; department_id: number; floor_id: number }
export const storeId = async (code: string) => Number((await queryOne<{ id: number }>('SELECT id FROM locations WHERE code = ?', [code]))!.id);
/** A section of a store whose department name starts with `like`. */
export const sectionOf = async (store: number, like: string) => (await queryOne<Unit>(
  `SELECT s.id, s.department_id, s.floor_id FROM mall_sections s JOIN departments d ON d.id = s.department_id
   WHERE d.location_id = ? AND d.name LIKE ? AND s.is_active = 1 LIMIT 1`, [store, `${like}%`]))!;

/** Another test file may already have sent, and so locked, the end-of-day report of this department today. */
export const clearEodReports = (departmentId: number, day: string) =>
  execute('DELETE FROM department_eod_reports WHERE department_id = ? AND business_date = ?', [departmentId, day]);

/** Makes an employee the head of a section or a whole department, as the Heads screen does. */
export async function makeHead(employeeId: number, store: number, unit: { section?: number; department?: number }) {
  await execute(
    'INSERT INTO supervisor_assignments (employee_id, location_id, scope_type, department_id, section_id) VALUES (?, ?, ?, ?, ?)',
    [employeeId, store, unit.section ? 'section' : 'department', unit.department ?? null, unit.section ?? null],
  );
}
