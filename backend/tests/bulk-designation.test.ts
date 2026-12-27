import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-6);
let admin: Agent;
let store: number;
let saree: Unit;
let kids: Unit;
let guard: number;
let other: number;
const guards: number[] = [];
let outsider: number;

const post = (path: string, body: object) => admin.post(`/api/store-org/assignments/${path}`).send(body);
const place = (id: number) => queryOne<{ department_id: number | null; section_id: number | null }>('SELECT department_id, section_id FROM employees WHERE id = ?', [id]);

beforeAll(async () => {
  await syncRbac();
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  store = await storeId('DAV');
  saree = await sectionOf(store, 'Saree');
  kids = await sectionOf(store, 'Kids');
  guard = (await execute('INSERT INTO designations (title, code, level, is_active) VALUES (?, ?, 1, 1)', [`Guard ${tag}`, `GRD${tag}`])).insertId;
  other = (await execute('INSERT INTO designations (title, code, level, is_active) VALUES (?, ?, 1, 1)', [`Tailor ${tag}`, `TLR${tag}`])).insertId;
  for (let i = 0; i < 3; i += 1) guards.push((await addEmployee('employee', { location: store, department: saree.department_id, section: saree.id })).id);
  outsider = (await addEmployee('employee', { location: store, department: saree.department_id, section: saree.id })).id;
  await execute(`UPDATE employees SET designation_id = ? WHERE id IN (${guards.map(() => '?').join(',')})`, [guard, ...guards]);
  await execute('UPDATE employees SET designation_id = ? WHERE id = ?', [other, outsider]);
});
afterAll(async () => {
  const all = [...guards, outsider];
  await execute(`UPDATE employees SET status = 'inactive', manager_id = NULL WHERE id IN (${all.map(() => '?').join(',')})`, all);
  await execute('UPDATE designations SET is_active = 0 WHERE id IN (?, ?)', [guard, other]);
  await closePool();
});

describe('Assigning everyone of one designation', () => {
  it('the list and the preview hold exactly the people of that designation', async () => {
    const list = (await admin.get(`/api/store-org/employees?locationId=${store}&designationId=${guard}&status=active`)).body.employees;
    expect(list.map((e: { id: number }) => e.id).sort()).toEqual([...guards].sort());
    const preview = (await post('preview', { match: { locationId: store, designationId: guard, status: 'active' }, target: { departmentId: kids.department_id } })).body;
    expect(preview.items.map((e: { id: number }) => e.id).sort()).toEqual([...guards].sort());
  });

  it('the list can be narrowed by role', async () => {
    const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'super_admin'");
    const list = (await admin.get(`/api/store-org/employees?roleId=${role!.id}`)).body.employees;
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((e: { roleId: number }) => e.roleId === role!.id)).toBe(true);
  });

  it('nobody chosen is refused, not treated as everyone', async () => {
    for (const path of ['preview', 'execute']) {
      expect((await post(path, { match: { employeeIds: [], locationId: store }, target: { departmentId: kids.department_id } })).status).toBe(400);
    }
    expect((await place(outsider))!.department_id).toBe(saree.department_id);
  });

  it('moves them all, takes them out of the old section, leaves others alone, and can be undone', async () => {
    const body = { match: { employeeIds: guards }, target: { departmentId: kids.department_id }, operationType: 'bulk' };
    const preview = (await post('preview', body)).body;
    expect(preview.items.every((i: { changedFields: string[] }) => i.changedFields.join() === 'department,section')).toBe(true);
    expect((await place(guards[0]))!.department_id).toBe(saree.department_id);

    const saved = await post('execute', body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.updatedCount).toBe(3);
    for (const id of guards) expect(await place(id)).toMatchObject({ department_id: kids.department_id, section_id: null });
    expect(await place(outsider)).toMatchObject({ department_id: saree.department_id, section_id: saree.id });

    expect((await post('rollback', { bulkBatchId: saved.body.bulkBatchId })).status).toBe(200);
    for (const id of guards) expect(await place(id)).toMatchObject({ department_id: saree.department_id, section_id: saree.id });
  });

  it('undoing a move to another store gives the old store back', async () => {
    const shi = await storeId('SHI');
    const saved = await post('execute', { match: { employeeIds: [guards[2]] }, target: { locationId: shi, departmentId: null, sectionId: null }, operationType: 'bulk' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await post('rollback', { bulkBatchId: saved.body.bulkBatchId });
    expect(await query('SELECT location_id FROM employee_locations WHERE employee_id = ?', [guards[2]])).toEqual([{ location_id: store }]);
  });

  it('the preview warns when the chosen manager reports to one of them, as the save would', async () => {
    await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [guards[0], outsider]);
    const body = { match: { employeeIds: guards }, target: { managerId: outsider } };
    const preview = (await post('preview', body)).body;
    expect(preview.items.filter((i: { valid: boolean }) => !i.valid).map((i: { id: number }) => i.id)).toEqual([guards[0]]);
    expect((await post('execute', body)).status).toBe(400);
  });
});
