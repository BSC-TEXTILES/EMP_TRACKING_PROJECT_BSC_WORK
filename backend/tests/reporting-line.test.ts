import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { HierarchyService } from '../src/services/HierarchyService.js';
import { addEmployee, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

/** Employee, section head, department head, Assistant Store Manager, Store Manager, Super Admin. */
const app = createApp();
const id: Record<string, number> = {};
const agent: Record<string, Agent> = {};
let admin: Agent;
let rootId: number;
let store: number;
let saree: Unit;
let kids: Unit;
const managerOf = async (employee: number) => Number((await queryOne<{ manager_id: number }>('SELECT manager_id FROM employees WHERE id = ?', [employee]))!.manager_id);
const giveRole = (roleId: number, employeeId: number) => admin.post(`/api/employees/roles/${roleId}/employees`).send({ employeeId });
const head = async (employeeId: number, unit: { scopeType: 'section' | 'department'; unitId: number }) => {
  const res = await admin.post('/api/store-org/heads').send({ employeeId, locationId: store, scopeType: unit.scopeType, unitIds: [unit.unitId], placeTeam: true });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
};

beforeAll(async () => {
  await syncRbac();
  store = await storeId('SHI');
  [saree, kids] = [await sectionOf(store, 'Saree'), await sectionOf(store, 'Kids')];
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  rootId = (await HierarchyService.rootId())!;
  // Only the people of this test are managers of this store.
  await execute("UPDATE employees SET status = 'inactive' WHERE location_id = ? AND role_id IN (SELECT id FROM roles WHERE slug IN ('store_manager', 'assistant_store_manager'))", [store]);
  const add = async (key: string, role: string, unit?: Unit) => {
    const p = await addEmployee(role, { location: store, department: unit?.department_id, section: unit?.id });
    id[key] = p.id;
    agent[key] = await signIn(app, p.email);
  };
  await add('sm', 'store_manager');
  await add('dept', 'section_supervisor');
  await add('section', 'section_supervisor');
  await add('kidsHead', 'section_supervisor');
  await add('staff', 'employee', saree);
  await add('nobody', 'employee');
  await add('chosen', 'employee', saree);
  await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [id.kidsHead, id.chosen]);
  await head(id.dept, { scopeType: 'department', unitId: saree.department_id });
  await head(id.section, { scopeType: 'section', unitId: saree.id });
  await head(id.kidsHead, { scopeType: 'department', unitId: kids.department_id });
}, 120_000);
afterAll(async () => {
  await execute(`UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id IN (${Object.values(id).join(',')})`);
  await execute(`UPDATE employees SET status = 'inactive' WHERE id IN (${Object.values(id).join(',')})`);
  await closePool();
});

describe('who reports to whom in a store', () => {
  it('is set by itself when heads are added; without an assistant the heads are under the Store Manager', async () => {
    expect(await managerOf(id.staff)).toBe(id.section);
    expect(await managerOf(id.section)).toBe(id.dept);
    expect(await managerOf(id.dept)).toBe(id.sm);
    expect(await managerOf(id.kidsHead)).toBe(id.sm);
    expect(await managerOf(id.nobody)).toBe(id.sm);
    expect(await managerOf(id.sm)).toBe(rootId);
    // Chosen by somebody, so it stays.
    expect(await managerOf(id.chosen)).toBe(id.kidsHead);
  });

  it('a new Assistant Store Manager is put between the heads and the Store Manager; a second run changes nothing', async () => {
    const p = await addEmployee('employee', { location: store });
    id.asm = p.id;
    agent.asm = await signIn(app, p.email);
    const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'assistant_store_manager'");
    const done = await giveRole(role!.id, p.id);
    expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
    expect(await managerOf(id.asm)).toBe(id.sm);
    for (const key of ['dept', 'kidsHead', 'nobody']) expect(await managerOf(id[key]), key).toBe(id.asm);
    expect(await managerOf(id.section)).toBe(id.dept);
    expect((await HierarchyService.ensureStructure()).reassigned).toBe(0);
    const history = await query('SELECT id FROM reporting_assignments WHERE employee_id = ? AND effective_to IS NULL', [id.dept]);
    expect(history).toHaveLength(1);
  });

  it('a manager chosen by hand stays; the Super Admin stays the only one at the top', async () => {
    const res = await admin.put(`/api/hierarchy/employees/${id.kidsHead}/assignment`).send({ managerId: id.sm, reason: 'Reports directly' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await HierarchyService.ensureStructure();
    expect(await managerOf(id.kidsHead)).toBe(id.sm);
    const top = await query<{ id: number }>("SELECT id FROM employees WHERE status = 'active' AND manager_id IS NULL");
    expect(top.map((r) => Number(r.id))).toEqual([rootId]);
    const superRole = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'super_admin'");
    const second = await giveRole(superRole!.id, id.sm);
    expect(second.status, JSON.stringify(second.body)).toBe(403);
  });

  it('leave of a head goes to the Assistant Store Manager; the Store Manager above may decide, another head may not', async () => {
    const hr = await addEmployee('hr_manager', { location: store });
    id.hr = hr.id;
    const { body } = await agent.dept.get('/api/leave/application-context');
    expect(body.manager?.id).toBe(id.asm);
    const type = await queryOne<{ id: number }>("SELECT id FROM leave_types WHERE code <> 'WO' AND is_paid = 0 AND requires_document = 0 LIMIT 1")
      ?? await queryOne<{ id: number }>("SELECT id FROM leave_types WHERE code <> 'WO' AND requires_document = 0 LIMIT 1");
    let day = addDays(today(), 25);
    if (new Date(`${day}T12:00:00`).getDay() === 0) day = addDays(day, 1);
    const res = await agent.dept.post('/api/leave').send({ leaveTypeId: type!.id, startDate: day, endDate: day, reason: 'Family', hrApproverId: hr.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const decide = (key: string) => agent[key].post(`/api/leave/${res.body.id}/decide`).send({ approve: true, stage: 'manager' });
    for (const key of ['kidsHead', 'section', 'dept']) expect((await decide(key)).status, key).toBe(403);
    const list = (await agent.sm.get('/api/leave?scope=team')).body.items as { id: number; canApproveManager: boolean }[];
    expect(list.find((l) => l.id === res.body.id)?.canApproveManager).toBe(true);
    const ok = await decide('sm');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await decide('asm')).status).toBe(409);
  });
});
