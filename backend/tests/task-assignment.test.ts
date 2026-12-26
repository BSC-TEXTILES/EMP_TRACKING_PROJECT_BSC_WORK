import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { catchUpDailyTasks } from '../src/jobs/scheduler.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { DailyTaskService, MASTER_SOP_TEMPLATES } from '../src/services/DailyTaskService.js';
import { TaskRuleService } from '../src/services/TaskRuleService.js';
import { AuthService } from '../src/services/AuthService.js';
import { StoreTaskService } from '../src/services/StoreTaskService.js';
import { addEmployee, makeHead, signIn, type Agent } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-6);

interface Store { id: number; dept: Record<string, number>; floors: number[] }
let north: Store;
let south: Store;
let admin: Agent;
let superAdminId: number;

const DEPARTMENTS = ['EXECUTIVE OFFICE', 'GF – SAREES', '1F – SAREES', '2F – COSMETICS', '2F – KIDS WEAR', '2F – LADIES WEAR', '3F – HOME FURNISHING', '3F – MENS WEAR',
  'BRAND MENS', 'BILLERS', 'CASHIERS', 'CRM TEAM', 'WAREHOUSE & STOCK', 'SECURITY'];

/** A store of its own with the standard departments and two floors, so the demo staff never disturb the counts. */
async function makeStore(code: string): Promise<Store> {
  const { insertId: id } = await execute("INSERT INTO locations (name, code, city, state, country, timezone, is_active) VALUES (?, ?, 'X', 'KA', 'India', 'Asia/Kolkata', 1)", [`Store ${code}${tag}`, `${code}${tag}`]);
  const floors: number[] = [];
  for (const [i, name] of ['Ground Floor', 'First Floor'].entries()) {
    floors.push((await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, ?, 1)', [id, `${name} ${code}${tag}`, `${code}${tag}${i}`, i])).insertId);
  }
  const dept: Record<string, number> = {};
  for (const [i, name] of DEPARTMENTS.entries()) {
    dept[name] = (await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [name, `${code}${tag}D${i}`, id])).insertId;
  }
  return { id, dept, floors };
}

async function person(store: Store, designation: string | null, department: string | null, role = 'employee', floor: number | null = null) {
  const p = await addEmployee(role, { location: store.id, department: department ? store.dept[department] : null });
  if (designation) {
    let row = await queryOne<{ id: number }>('SELECT id FROM designations WHERE title = ? LIMIT 1', [designation]);
    if (!row) row = { id: (await execute('INSERT INTO designations (title, code, level) VALUES (?, ?, 1)', [designation, `D${tag}${Math.floor(Math.random() * 1e6)}`])).insertId };
    await execute('UPDATE employees SET designation_id = ?, floor_id = ? WHERE id = ?', [row.id, floor, p.id]);
  }
  return p;
}
const leave = (...ids: number[]) => execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [ids]);
const taskRows = (employeeId: number, date = today()) => query<{ id: number; title: string; location_id: number; department_id: number; assigned_date: string; start_date: string; due_date: string; status: string; created_by: number }>(
  `SELECT t.* FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id WHERE ta.employee_id = ? AND t.start_date = ? AND t.archived_at IS NULL ORDER BY t.id`, [employeeId, date]);
const titlesOf = (set: string) => MASTER_SOP_TEMPLATES.filter((t) => t.designationTitle === set).map((t) => t.title).sort();
async function expectSets(employeeId: number, ...sets: string[]) {
  expect((await taskRows(employeeId)).map((t) => t.title).sort()).toEqual(sets.flatMap(titlesOf).sort());
}
const generate = (store: Store) => DailyTaskService.generateDailyTasksForStore(store.id);
const needs = async (store: Store) => (await TaskRuleService.plan(store.id)).entries.filter((e) => e.needsPerson).map((e) => `${e.rule.taskSet} @ ${e.floorName ? 'floor' : e.departmentName}`);

beforeAll(async () => {
  await syncRbac();
  await DailyTaskService.ensureTemplatesExist();
  north = await makeStore('N');
  south = await makeStore('S');
  superAdminId = Number((await queryOne<{ id: number }>("SELECT id FROM employees WHERE email = 'renukaradhya@bsctextiles.in'"))!.id);
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await closePool(); });

describe('Migration 092 and the default task list', () => {
  it('is not destructive and safe to run twice', async () => {
    const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations/092_task_assignment.sql'), 'utf8');
    expect(() => assertNonDestructive('092_task_assignment.sql', sql)).not.toThrow();
    await execute("UPDATE task_assignment_rules SET is_active = 0 WHERE default_key = 'crm_manager'");
    const mysql = await import('mysql2/promise');
    const conn = await mysql.createConnection({ uri: process.env.TEST_DATABASE_URL, multipleStatements: true });
    await conn.query(sql);
    await conn.query(sql);
    await conn.end();
    await ensureStoreOpsSchema();
    const rows = await query<{ default_key: string; is_active: number }>('SELECT default_key, is_active FROM task_assignment_rules WHERE default_key IS NOT NULL');
    expect(rows).toHaveLength(18);
    expect(rows.find((r) => r.default_key === 'crm_manager')!.is_active, 'a rule switched off stays off').toBe(0);
    await execute("UPDATE task_assignment_rules SET is_active = 1 WHERE default_key = 'crm_manager'");
  });

  it('adds only missing defaults and never brings back one that was switched off or renamed', async () => {
    const active = async () => Number((await queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM task_templates WHERE is_active = 1 AND location_id IS NULL'))!.n);
    const total = async () => Number((await queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM task_templates'))!.n);
    expect(await active()).toBe(116);
    const [count, ids] = [await total(), (await query<{ id: number }>("SELECT id FROM task_templates WHERE designation_title = 'Store Manager' AND is_active = 1 ORDER BY id LIMIT 30")).map((r) => r.id)];
    const others = (await query<{ id: number }>('SELECT id FROM task_templates WHERE is_active = 1 AND id NOT IN (?) ORDER BY id LIMIT 20', [ids])).map((r) => r.id);
    await execute('UPDATE task_templates SET is_active = 0 WHERE id IN (?)', [others]);
    await execute("UPDATE task_templates SET title = 'Renamed by admin' WHERE id = ?", [ids[0]]);
    await DailyTaskService.ensureTemplatesExist();
    expect(await active(), 'under 100 active must not restore the list').toBe(96);
    expect(await total()).toBe(count);
    await execute('UPDATE task_templates SET is_active = 1 WHERE id IN (?)', [others]);
    await execute('UPDATE task_templates SET title = ? WHERE id = ?', [MASTER_SOP_TEMPLATES[0].title, ids[0]]);
  });
});

describe('Who receives which daily tasks', () => {
  it('matches designations exactly, never partly', async () => {
    const people = {
      sm: await person(north, 'Store Manager', 'EXECUTIVE OFFICE', 'store_manager'),
      asm: await person(north, 'Assistant Store Manager', 'EXECUTIVE OFFICE'),
      crm: await person(north, 'CRM', 'CRM TEAM'),
      crmExec: await person(north, 'CRM Executive', 'CRM TEAM'),
      wh: await person(north, 'Warehouse', 'WAREHOUSE & STOCK'),
      whStaff: await person(north, 'Warehouse Staff', 'WAREHOUSE & STOCK'),
      cashier: await person(north, 'Cashier', 'CASHIERS'),
      cashierHelper: await person(north, 'Cashier Helper', 'CASHIERS'),
      nothing: await person(north, null, 'BILLERS'),
      guard: await person(north, 'Security Guard', 'SECURITY'),
    };
    await generate(north);
    await expectSets(people.sm.id, 'Store Manager');
    await expectSets(people.asm.id, 'Assistant Store Manager');
    await expectSets(people.crm.id, 'CRM Executive');
    await expectSets(people.crmExec.id, 'CRM Executive');
    await expectSets(people.wh.id, 'Warehouse Staff');
    await expectSets(people.whStaff.id, 'Warehouse Staff');
    await expectSets(people.cashier.id, 'Cashier');
    for (const p of [people.cashierHelper, people.nothing, people.guard]) expect(await taskRows(p.id)).toHaveLength(0);
    expect(titlesOf('Store Manager')).toHaveLength(13);
    expect(await taskRows(superAdminId), 'the Super Admin gets none').toHaveLength(0);

    const [first] = await taskRows(people.cashier.id);
    expect(first).toMatchObject({ location_id: north.id, department_id: north.dept.CASHIERS, assigned_date: today(), start_date: today(), due_date: today(), created_by: superAdminId });
    const notes = await query('SELECT n.id FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ?', [people.sm.id]);
    expect(notes, 'one message for the day, not one per task').toHaveLength(1);
    await leave(...Object.values(people).map((p) => p.id));
  });

  it('gives each head their own copy and leaves departments without a head to "Needs a person"', async () => {
    const headed = { 'GF – SAREES': 'Section Supervisor', '1F – SAREES': 'Section Supervisor', '2F – COSMETICS': 'Section Supervisor', '2F – KIDS WEAR': 'Section Supervisor', '2F – LADIES WEAR': 'Section Supervisor',
      '3F – HOME FURNISHING': 'Section Supervisor', '3F – MENS WEAR': 'Section Supervisor', 'BRAND MENS': 'Section Supervisor', BILLERS: 'Billing Supervisor', CASHIERS: 'Cashier Supervisor', 'CRM TEAM': 'CRM Manager', 'WAREHOUSE & STOCK': 'Warehouse Manager' };
    expect((await needs(north)).filter((n) => !n.includes('floor'))).toHaveLength(18 - 1);
    await generate(north);
    const heads: Record<string, number> = {};
    for (const dept of Object.keys(headed)) {
      // The head also has the staff designation of the department: they still get only the head's tasks.
      const staffTitle = { CASHIERS: 'Cashier', 'CRM TEAM': 'CRM', 'WAREHOUSE & STOCK': 'Warehouse' }[dept] ?? null;
      const p = await person(north, staffTitle, dept, 'section_supervisor');
      await makeHead(p.id, north.id, { department: north.dept[dept] });
      heads[dept] = p.id;
    }
    await generate(north);
    for (const [dept, set] of Object.entries(headed)) {
      await expectSets(heads[dept], set);
      expect(new Set((await taskRows(heads[dept])).map((t) => t.department_id))).toEqual(new Set([north.dept[dept]]));
    }
    expect((await needs(north)).filter((n) => !n.includes('floor')).sort()).toEqual([
      'Assistant Store Manager @ EXECUTIVE OFFICE', 'CRM Executive @ CRM TEAM', 'Cashier @ CASHIERS', 'Store Manager @ EXECUTIVE OFFICE', 'Warehouse Staff @ WAREHOUSE & STOCK',
    ]);
    await leave(...Object.values(heads));
  });

  it('without a head uses one person whose designation is exactly the set name, else nobody', async () => {
    const [first, second, wrong] = [await person(north, 'Billing Supervisor', 'BILLERS'), await person(north, 'Billing Supervisor', 'BILLERS'), await person(north, 'Assistant Billing Supervisor', 'BILLERS')];
    const elsewhere = await person(south, 'Cashier Supervisor', 'CASHIERS');
    await generate(north);
    await expectSets(first.id, 'Billing Supervisor');
    expect(await taskRows(second.id)).toHaveLength(0);
    expect(await taskRows(wrong.id)).toHaveLength(0);
    expect(await taskRows(elsewhere.id), 'another store is never used').toHaveLength(0);
    expect(await needs(north)).toContain('Cashier Supervisor @ CASHIERS');
    await leave(first.id, second.id, wrong.id, elsewhere.id);
  });

  it('includes staff without a department, with a warning', async () => {
    const p = await person(north, 'Cashier', null);
    await generate(north);
    await expectSets(p.id, 'Cashier');
    const plan = await TaskRuleService.plan(north.id);
    expect(plan.people.get(p.id)!.warnings).toEqual(['Department not set']);
    await leave(p.id);
  });

  it('gives the floor tasks to the floor supervisor, else to a floor manager on that floor', async () => {
    const [assigned, onFirst, onGround] = [await person(north, null, null), await person(north, 'Floor Operation Manager', null, 'employee', north.floors[1]), await person(north, 'Floor Manager', null, 'employee', north.floors[0])];
    await execute("INSERT INTO supervisor_assignments (employee_id, location_id, scope_type, floor_id) VALUES (?, ?, 'floor', ?)", [assigned.id, north.id, north.floors[0]]);
    await generate(north);
    await expectSets(assigned.id, 'Floor Manager');
    await expectSets(onFirst.id, 'Floor Manager');
    expect(await taskRows(onGround.id), 'the floor already has a supervisor').toHaveLength(0);
    await leave(assigned.id, onFirst.id, onGround.id);
  });

  it('never gives the Super Admin tasks, even when set as a head', async () => {
    await makeHead(superAdminId, north.id, { department: north.dept.BILLERS });
    await generate(north);
    expect(await taskRows(superAdminId)).toHaveLength(0);
    expect(await needs(north)).toContain('Billing Supervisor @ BILLERS');
    await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id = ? AND location_id = ?', [superAdminId, north.id]);
  });

  it('a changed head gets tasks from the next run; the old head gets no more', async () => {
    const [before, after] = [await person(north, null, 'BILLERS'), await person(north, null, 'BILLERS')];
    await makeHead(before.id, north.id, { department: north.dept.BILLERS });
    await generate(north);
    await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id = ?', [before.id]);
    await makeHead(after.id, north.id, { department: north.dept.BILLERS });
    await generate(north);
    await expectSets(before.id, 'Billing Supervisor');
    await expectSets(after.id, 'Billing Supervisor');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 });
    await generate(north);
    expect(await taskRows(before.id)).toHaveLength(0);
    await expectSets(after.id, 'Billing Supervisor');
    vi.useRealTimers();
    await leave(before.id, after.id);
  });

  it('never creates a second copy, also when two runs happen at once, and keeps two stores apart', async () => {
    const [a, b] = [await person(north, 'Cashier', 'CASHIERS'), await person(south, 'Cashier', 'CASHIERS')];
    await Promise.all([generate(north), generate(north), generate(north)]);
    await generate(north);
    await expectSets(a.id, 'Cashier');
    expect(await taskRows(b.id)).toHaveLength(0);
    await generate(south);
    await expectSets(b.id, 'Cashier');
    expect((await taskRows(b.id)).every((t) => t.location_id === south.id && t.department_id === south.dept.CASHIERS)).toBe(true);
    await leave(a.id, b.id);
  });
});

describe('Dates and the daily job', () => {
  it('at 00:05 India time the tasks carry the India date and are not overdue', async () => {
    const p = await person(north, 'Cashier', 'CASHIERS');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2031, 2, 9, 18, 35) }); // 10 March 2031, 00:05 in India
    await generate(north);
    const rows = await taskRows(p.id, '2031-03-10');
    expect(rows).toHaveLength(9);
    expect(rows.every((t) => t.assigned_date === '2031-03-10' && t.due_date === '2031-03-10')).toBe(true);
    const user = (await AuthService.buildUser(p.id))!;
    const list = await StoreTaskService.listTasks(user, {});
    expect(list.tasks.map((t) => t.status)).toEqual(Array(9).fill('assigned'));
    // Carrying forward uses the India date too: today's tasks stay, yesterday's move on once.
    expect(await DailyTaskService.carryForwardPendingTasks(north.id)).toBe(0);
    vi.setSystemTime(Date.UTC(2031, 2, 10, 18, 35));
    expect(await DailyTaskService.carryForwardPendingTasks(north.id)).toBe(9);
    expect(await DailyTaskService.carryForwardPendingTasks(north.id)).toBe(0);
    await leave(p.id);
  });

  it('makes up a missed run once, and records it in job_runs', async () => {
    const p = await person(north, 'Cashier', 'CASHIERS');
    const runs = () => query<{ status: string; message: string }>("SELECT status, message FROM job_runs WHERE job_name = 'daily_store_sop_generation' ORDER BY id");
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today()}T12:00:00+05:30`) });
    const before = (await runs()).length;
    expect(await catchUpDailyTasks()).toBe(true);
    expect(await catchUpDailyTasks()).toBe(false);
    const after = await runs();
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)!.status, after.at(-1)!.message).toBe('success');
    await expectSets(p.id, 'Cashier');
    expect(await taskRows(superAdminId)).toHaveLength(0);
    // Before 00:05 the normal run is still to come.
    vi.setSystemTime(Date.UTC(2031, 5, 9, 18, 32));
    expect(await catchUpDailyTasks()).toBe(false);
    vi.useRealTimers();
    await leave(p.id);
  });
});

describe('Permissions', () => {
  it('only task assigners may create tasks for a store, and only for their own stores', async () => {
    const employee = await signIn(app, (await person(north, null, null)).email);
    const manager = await signIn(app, (await person(north, null, null, 'store_manager')).email);
    const head = await person(north, null, 'BILLERS', 'department_head');
    await makeHead(head.id, north.id, { department: north.dept.BILLERS });
    const headAgent = await signIn(app, head.email);
    const run = (agent: Agent, locationId: number | null) => agent.post('/api/tasks/daily/generate-store').send({ locationId });
    expect((await run(employee, north.id)).status).toBe(403);
    expect((await run(employee, null)).status).toBe(403);
    expect((await employee.get(`/api/tasks/daily/preview?locationId=${north.id}`)).status).toBe(403);
    expect((await run(headAgent, north.id)).status).toBe(403);
    expect((await run(manager, south.id)).status).toBe(403);
    expect((await run(manager, null)).status).toBe(403);
    const ok = await run(manager, north.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await run(admin, null)).status).toBe(200);
  });

  it('the preview names people, numbers and what is skipped, and creates nothing', async () => {
    const p = await person(south, 'Cashier', 'CASHIERS');
    const res = await admin.get(`/api/tasks/daily/preview?locationId=${south.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const store = res.body.stores[0];
    expect(store.people.find((x: { employeeId: number }) => x.employeeId === p.id)).toMatchObject({ toCreate: 9, already: 0, departments: ['CASHIERS'] });
    expect(store.skipped.find((x: { taskSet: string }) => x.taskSet === 'Billing Supervisor').reason).toContain('No head is set');
    expect(await taskRows(p.id)).toHaveLength(0);
    await leave(p.id);
  });
});

describe('Store Tasks list', () => {
  it('pages through every task and filters by store, department, designation, person, status and date', async () => {
    const [c1, c2, crm] = [await person(south, 'Cashier', 'CASHIERS'), await person(south, 'Cashier', 'CASHIERS'), await person(south, 'CRM', 'CRM TEAM')];
    await generate(south);
    const get = async (more: Record<string, unknown>) => {
      const res = await admin.get('/api/store-tasks/list').query({ locationId: south.id, date: today(), pageSize: 10, ...more });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as { tasks: { id: number; locationName: string; departmentName: string; status: string }[]; total: number };
    };
    const all = await get({ person: 'Test employee' });
    const pages = [];
    for (let page = 1; page <= Math.ceil(all.total / 10); page += 1) pages.push(...(await get({ person: 'Test employee', page })).tasks.map((t) => t.id));
    expect(new Set(pages).size).toBe(all.total);
    expect(all.total).toBeGreaterThanOrEqual(26);
    expect((await get({ departmentId: south.dept['CRM TEAM'] })).total).toBe(8);
    const cashier = await get({ designation: 'Cashier', person: c1.name });
    expect(cashier.total).toBe(9);
    expect(cashier.tasks[0]).toMatchObject({ locationName: `Store S${tag}`, departmentName: 'CASHIERS', status: 'assigned' });
    expect((await get({ person: crm.name, status: 'completed' })).total).toBe(0);
    expect((await get({ person: crm.name, status: 'assigned' })).total).toBe(8);
    expect((await get({ person: crm.name, date: '2020-01-01' })).total).toBe(0);

    // An older task saved without a store is placed by its assignee, and hidden from other stores' managers.
    const [task] = await taskRows(c2.id);
    await execute('UPDATE tasks SET location_id = NULL, department_id = NULL WHERE id = ?', [task.id]);
    expect((await get({ person: c2.name })).total).toBe(9);
    const other = await signIn(app, (await person(north, null, null, 'store_manager')).email);
    expect((await other.get('/api/store-tasks/list').query({ person: c2.name })).body.total).toBe(0);
    expect((await other.get('/api/store-tasks/list').query({ locationId: south.id })).status).toBe(403);
    await leave(c1.id, c2.id, crm.id);
  });
});
