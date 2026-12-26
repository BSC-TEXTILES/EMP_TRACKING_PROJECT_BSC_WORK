import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-6);
let admin: Agent;
let store: number;
let saree: Unit;
let kids: Unit;
let person: { id: number; name: string };
let designation: number;
let sharedFloor: number;

beforeAll(async () => {
  await syncRbac();
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  store = await storeId('DAV');
  saree = await sectionOf(store, 'Saree');
  kids = await sectionOf(store, 'Kids');
  person = await addEmployee('employee', { location: store });
  designation = Number((await queryOne<{ id: number }>('SELECT id FROM designations WHERE is_active = 1 LIMIT 1'))!.id);
  await execute('UPDATE employees SET designation_id = ? WHERE id = ?', [designation, person.id]);
  sharedFloor = (await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (NULL, ?, ?, 90, 1)', [`Shared ${tag}`, `SHF${tag}`])).insertId;
});
afterAll(async () => {
  await execute("UPDATE employees SET status = 'inactive' WHERE id = ?", [person.id]);
  await execute('UPDATE mall_floors SET is_active = 0 WHERE id = ?', [sharedFloor]);
  await closePool();
});

const execute1 = (target: object) => admin.post('/api/store-org/assignments/execute').send({ match: { employeeIds: [person.id] }, target, operationType: 'single' });

describe('Assigning a floor, section, department and designation', () => {
  it('the employee list tells the window what each person has now', async () => {
    const { items } = (await admin.get(`/api/employees?search=${encodeURIComponent(person.name)}`)).body;
    const row = items.find((i: { id: number }) => i.id === person.id);
    expect(row).toMatchObject({ designationId: designation, departmentId: null, floorId: null });
    expect(row.roleId).toBeGreaterThan(0);
  });

  it('offers every floor, section, department and designation of the store', async () => {
    const res = (await admin.get(`/api/store-org/locations/${store}/options`)).body;
    const count = async (sql: string, p: unknown[] = []) => Number((await queryOne<{ n: number }>(sql, p))!.n);
    expect(res.floors.map((f: { id: number }) => f.id)).toContain(sharedFloor);
    expect(res.floors).toHaveLength(await count('SELECT COUNT(*) AS n FROM mall_floors WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL)', [store]));
    expect(res.departments).toHaveLength(await count('SELECT COUNT(*) AS n FROM departments WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL)', [store]));
    expect(res.designations).toHaveLength(await count('SELECT COUNT(*) AS n FROM designations WHERE is_active = 1'));
    expect(res.sections.map((s: { id: number }) => s.id)).toEqual(expect.arrayContaining([saree.id, kids.id]));
  });

  it('refuses a section that does not match the chosen floor or department, and saves a matching set', async () => {
    expect((await execute1({ sectionId: saree.id, departmentId: kids.department_id })).status).toBe(400);
    expect((await execute1({ sectionId: saree.id, floorId: sharedFloor })).status).toBe(400);
    expect((await execute1({ sectionId: saree.id, floorId: saree.floor_id, departmentId: saree.department_id })).status).toBe(200);
    const now = await queryOne('SELECT section_id, floor_id, department_id, designation_id FROM employees WHERE id = ?', [person.id]);
    expect(now).toMatchObject({ section_id: saree.id, floor_id: saree.floor_id, department_id: saree.department_id, designation_id: designation });
  });
});
