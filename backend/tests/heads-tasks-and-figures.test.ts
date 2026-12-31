import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { DailyTaskService } from '../src/services/DailyTaskService.js';
import { BILLER_DESIGNATION, BILLER_LIST, CANCELLED_BILLS, correctBillerDesignation, giveDailyTasksToHeadsOnly, HEADS_ONLY, mergeCancelledBills, renewBillerTasks } from '../src/services/OneTimeUpdateService.js';
import { addEmployee, makeHead, signIn, type Agent } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-6);
const yesterday = addDays(today(), -1);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PAID = 'Check paid bills pending customer collection';
const EXCHANGE = 'Check exchange bills';
let admin: Agent;
const store: Record<'a' | 'b' | 'c', number> = { a: 0, b: 0, c: 0 };
const dept: Record<string, number> = {};
const who: Record<string, { id: number; name: string; email: string; agent: Agent }> = {};

const again = (key: string) => execute('DELETE FROM system_settings WHERE setting_key = ?', [key]);
const place = async (code: string) => (await execute("INSERT INTO locations (name, code, city, state, country, timezone, is_active) VALUES (?, ?, 'X', 'KA', 'India', 'Asia/Kolkata', 1)", [`Heads ${code} ${tag}`, `H${code}${tag}`])).insertId;
const department = async (name: string, at: number, code: string) => (await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [name, `H${tag}${code}`, at])).insertId;
const designation = async (title: string) => Number((await queryOne<{ id: number }>('SELECT id FROM designations WHERE title = ? LIMIT 1', [title]))?.id ?? (await execute('INSERT INTO designations (title, code, level) VALUES (?, ?, 1)', [title, `H${tag}${title.length}${Math.floor(Math.random() * 1e5)}`])).insertId);
const add = async (key: string, role: string, at: number, d: number | null, headed?: number) => {
  const p = await addEmployee(role, { location: at, department: d });
  if (headed) await makeHead(p.id, at, { department: headed });
  who[key] = { ...p, agent: await signIn(app, p.email) };
  return p.id;
};
const tasksOf = (id: number) => query<{ id: number; title: string; archived_at: string | null }>('SELECT t.id, t.title, t.archived_at FROM tasks t JOIN task_assignments a ON a.task_id = t.id WHERE a.employee_id = ? ORDER BY t.id', [id]);
const upload = async (key: string) => Number((await who[key].agent.post('/api/files/upload').attach('file', PNG, { filename: 'bill.png', contentType: 'image/png' })).body.id);
const finish = async (key: string, title: string, body: Record<string, unknown>) => {
  const { id } = (await query<{ id: number }>('SELECT t.id FROM tasks t JOIN task_assignments a ON a.task_id = t.id WHERE a.employee_id = ? AND t.title = ? AND t.archived_at IS NULL AND t.start_date = ?', [who[key].id, title, today()]))[0];
  await who[key].agent.post(`/api/tasks/${id}/action`).send({ action: 'start' });
  const res = await who[key].agent.post(`/api/tasks/${id}/action`).send({ action: 'submit', completionNote: 'Completed', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return Number(id);
};

beforeAll(async () => {
  await syncRbac();
  await DailyTaskService.ensureTemplatesExist();
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  [store.a, store.b, store.c] = [await place('A'), await place('B'), await place('C')];
  dept.bills = await department('BILLERS', store.a, 'B');
  dept.cash = await department('CASHIERS', store.a, 'C');
  dept.crm = await department('CRM TEAM', store.a, 'R');
  dept.hr = await department('HR & ADMINISTRATION', store.a, 'H');
  dept.billsB = await department('BILLERS', store.b, 'BB');
  await add('manager', 'store_manager', store.a, null);
  await add('biller', 'billing_supervisor', store.a, dept.bills, dept.bills);
  await add('cashHead', 'section_supervisor', store.a, dept.cash, dept.cash);
  await add('cashier', 'employee', store.a, dept.cash);
  await add('crmExec', 'employee', store.a, dept.crm);
  await add('otherBiller', 'billing_supervisor', store.b, dept.billsB, dept.billsB);
  await execute('UPDATE employees SET designation_id = ? WHERE id = ?', [await designation('Store Manager'), who.manager.id]);
  await execute('UPDATE employees SET designation_id = ? WHERE id = ?', [await designation('Cashier'), who.cashier.id]);
  await execute('UPDATE employees SET designation_id = ? WHERE id = ?', [await designation('CRM Executive'), who.crmExec.id]);
});
afterAll(async () => { await closePool(); });

describe('daily tasks for heads and supervisors only', () => {
  it('stops the sets for all staff once, puts away what nobody started and keeps what was begun', async () => {
    await execute("UPDATE task_assignment_rules SET is_active = 1 WHERE recipient = 'staff' AND default_key IS NOT NULL");
    await DailyTaskService.generateDailyTasksForStore(store.a);
    const before = { cashier: await tasksOf(who.cashier.id), crm: await tasksOf(who.crmExec.id), head: await tasksOf(who.cashHead.id), manager: await tasksOf(who.manager.id), biller: await tasksOf(who.biller.id) };
    for (const list of Object.values(before)) expect(list.length).toBeGreaterThan(0);
    const begun = before.cashier[0].id;
    await execute("UPDATE tasks SET status = 'in_progress', progress = 10 WHERE id = ?", [begun]);

    await again(HEADS_ONLY);
    expect(await giveDailyTasksToHeadsOnly()).toBe(true);
    expect((await tasksOf(who.cashier.id)).filter((t) => !t.archived_at).map((t) => t.id)).toEqual([begun]);
    expect((await tasksOf(who.crmExec.id)).every((t) => t.archived_at)).toBe(true);
    for (const [key, list] of [['cashHead', before.head], ['manager', before.manager], ['biller', before.biller]] as const) expect(await tasksOf(who[key].id), key).toEqual(list);
    await DailyTaskService.generateDailyTasksForStore(store.a);
    expect(await tasksOf(who.cashier.id), 'nothing new').toHaveLength(before.cashier.length);
    const active = (await query<{ default_key: string }>("SELECT default_key FROM task_assignment_rules WHERE is_active = 1 AND recipient = 'staff' AND default_key IS NOT NULL")).map((r) => r.default_key).sort();
    expect(active).toEqual(['assistant_store_manager', 'store_manager']);
  });
  it('leaves a set alone that the administrator switches on again', async () => {
    await execute("UPDATE task_assignment_rules SET is_active = 1 WHERE task_set = 'Cashier' AND recipient = 'staff'");
    expect(await giveDailyTasksToHeadsOnly()).toBe(false);
    await DailyTaskService.ensureTemplatesExist();
    expect(await query("SELECT id FROM task_assignment_rules WHERE task_set = 'Cashier' AND recipient = 'staff' AND is_active = 1")).not.toHaveLength(0);
    await execute("UPDATE task_assignment_rules SET is_active = 0 WHERE task_set = 'Cashier' AND recipient = 'staff'");
  });
});

describe('the billing list of December 2026', () => {
  it('turns the delivery and exchange bills into the new tasks, today as well, and leaves finished work alone', async () => {
    const rows = await query<{ id: number; default_key: string }>("SELECT id, default_key FROM task_templates WHERE default_key IN ('billing_supervisor:any_time:9', 'billing_supervisor:any_time:11') ORDER BY default_key DESC");
    const [nine, eleven] = [rows.find((r) => r.default_key.endsWith(':9'))!, rows.find((r) => r.default_key.endsWith(':11'))!];
    for (const [t, title] of [[nine, 'Check pending delivery bills'], [eleven, 'Old exchange bills']] as const) {
      await execute('UPDATE task_templates SET title = ?, requires_metric = 0, metric_label = NULL WHERE id = ?', [title, t.id]);
      await execute('UPDATE tasks SET title = ?, requires_metric = 0, metric_label = NULL WHERE template_id = ?', [title, t.id]);
    }
    const mine = (id: number, person: string) => queryOne<{ id: number; title: string; requires_metric: number }>('SELECT t.id, t.title, t.requires_metric FROM tasks t JOIN task_assignments a ON a.task_id = t.id WHERE t.template_id = ? AND a.employee_id = ?', [id, who[person].id]);
    await DailyTaskService.generateDailyTasksForStore(store.b);
    const finished = (await mine(eleven.id, 'otherBiller'))!.id;
    await execute("UPDATE tasks SET status = 'completed', completed_at = NOW(3) WHERE id = ?", [finished]);
    await again(BILLER_LIST);
    expect(await renewBillerTasks()).toBe(true);
    expect(await mine(nine.id, 'biller')).toMatchObject({ title: PAID, requires_metric: 1 });
    expect(await mine(eleven.id, 'biller')).toMatchObject({ title: EXCHANGE, requires_metric: 1 });
    expect((await mine(eleven.id, 'otherBiller'))!.title, 'finished work keeps its title').toBe('Old exchange bills');
    expect(await query("SELECT id FROM task_templates WHERE designation_title = 'Billing Supervisor' AND is_active = 1 AND (title LIKE '%return%' OR title LIKE '%delivery%')")).toHaveLength(0);
    expect(await renewBillerTasks()).toBe(false);
  });

  it('has one task about cancelled bills; what was done in the second one stays', async () => {
    const both = 'Check cancelled bills and billing corrections';
    // As the live database was: a second task, and a store with its own version of it.
    const insert = 'INSERT INTO task_templates (default_key, base_template_id, location_id, designation_title, time_slot, task_order, title, is_active) VALUES (?, ?, ?, ?, ?, 1, ?, 1)';
    const second = (await execute(insert, ['billing_supervisor:any_time:10', null, null, 'Billing Supervisor', 'operations', 'Check cancelled bills'])).insertId;
    const own = (await execute(insert, [null, second, store.b, 'Billing Supervisor', 'operations', 'Check cancelled bills here'])).insertId;
    await execute("UPDATE task_templates SET description = 'Check every cancelled bill and every correction, and why it was made.' WHERE default_key = 'billing_supervisor:any_time:5'");
    for (const at of [store.a, store.b]) await DailyTaskService.generateDailyTasksForStore(at);
    const mine = async (key: string) => (await tasksOf(who[key].id)).filter((t) => t.title.startsWith('Check cancelled bills'));
    expect((await mine('biller')).filter((t) => !t.archived_at)).toHaveLength(2);
    const other = (await mine('otherBiller')).find((t) => t.title === 'Check cancelled bills here')!;
    await execute("UPDATE tasks SET status = 'completed', completed_at = NOW(3) WHERE id = ?", [other.id]);
    await again(CANCELLED_BILLS);
    expect(await mergeCancelledBills()).toBe(true);
    expect((await mine('biller')).filter((t) => !t.archived_at).map((t) => t.title)).toEqual([both]);
    expect((await mine('otherBiller')).find((t) => t.id === other.id)!.archived_at, 'finished work stays').toBeNull();
    expect(await query('SELECT id FROM task_templates WHERE id IN (?) AND is_active = 1', [[second, own]])).toHaveLength(0);
    expect((await queryOne<{ description: string }>("SELECT description FROM task_templates WHERE default_key = 'billing_supervisor:any_time:5'"))!.description).toContain('Write how many bills were cancelled');
    // It never comes back.
    await DailyTaskService.ensureTemplatesExist();
    await DailyTaskService.generateDailyTasksForStore(store.a);
    expect((await mine('biller')).filter((t) => !t.archived_at)).toHaveLength(1);
    expect(await mergeCancelledBills()).toBe(false);
  });
});

describe('the designation of a biller', () => {
  it('is corrected for the biller only; everything else stays', async () => {
    const wrong = await designation('Section Supervisor');
    const billing = await addEmployee('billing_supervisor', { location: store.a, department: dept.hr });
    await makeHead(billing.id, store.a, { department: dept.bills });
    const hrHead = await addEmployee('section_supervisor', { location: store.a, department: dept.hr });
    await makeHead(hrHead.id, store.a, { department: dept.hr });
    await execute('UPDATE employees SET designation_id = ? WHERE id IN (?)', [wrong, [billing.id, hrHead.id]]);
    const row = (id: number) => queryOne<Record<string, unknown>>('SELECT employee_code, full_name, email, mobile, password_hash, role_id, location_id, status, designation_id, department_id FROM employees WHERE id = ?', [id]);
    const [before, other] = [await row(billing.id), await row(hrHead.id)];
    await again(BILLER_DESIGNATION);
    expect(await correctBillerDesignation()).toBe(1);
    expect(await row(billing.id)).toEqual({ ...before, designation_id: await designation('Billing Supervisor'), department_id: dept.bills });
    expect(await row(hrHead.id)).toEqual(other);
    const me = (await (await signIn(app, billing.email)).get('/api/auth/me')).body;
    expect(JSON.stringify(me)).toContain('Billing Supervisor');
    expect(JSON.stringify(me)).toContain('BILLERS');
    expect(JSON.stringify(me)).not.toContain('HR & ADMINISTRATION');
    expect(await correctBillerDesignation(), 'once').toBe(0);
    await execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [[billing.id, hrHead.id]]);
  });
});

describe('tasks by day and by person', () => {
  let file: number;
  let paid: number;
  it('shows one day, and what is still open from before', async () => {
    const res = await who.manager.agent.get(`/api/tasks?view=all&day=${today()}&pageSize=500`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items.some((t: { assigneeIds: number[] }) => t.assigneeIds.includes(who.biller.id))).toBe(true);
    const late = (await tasksOf(who.cashHead.id))[0].id;
    await execute("UPDATE tasks SET start_date = ?, due_date = ? WHERE id = ?", [yesterday, yesterday, late]);
    const now = (await who.manager.agent.get(`/api/tasks?view=all&day=${today()}&pageSize=500`)).body;
    expect(now.items.map((t: { id: number }) => t.id)).not.toContain(late);
    expect(now.summary.olderOpen).toBe(res.body.summary.olderOpen + 1);
    const before = (await who.manager.agent.get(`/api/tasks?view=all&day=${yesterday}`)).body;
    expect(before.items.map((t: { id: number }) => t.id)).toEqual([late]);
    expect((await who.manager.agent.get('/api/tasks?day=2026-13-45')).status).toBe(400);
  });
  it('lists everyone with what they finished, their numbers and photos', async () => {
    file = await upload('biller');
    paid = await finish('biller', PAID, { metricValue: 3, evidenceFileIds: [file], completionNote: 'Two bags and one saree' });
    await finish('biller', EXCHANGE, { metricValue: 0, evidenceFileIds: [await upload('biller')] });
    const { people } = (await who.manager.agent.get(`/api/tasks/people?day=${today()}`)).body;
    const biller = people.find((p: { id: number }) => p.id === who.biller.id);
    expect(biller).toMatchObject({ done: 2, toCheck: 2, photos: 2, late: 0, department: 'BILLERS' });
    expect(biller.total).toBeGreaterThan(2);
    expect(people.some((p: { id: number }) => p.id === who.otherBiller.id), 'another store').toBe(false);
    const theirs = (await who.manager.agent.get(`/api/tasks?view=all&day=${today()}&assigneeId=${who.biller.id}&photos=true`)).body;
    expect(theirs.items).toHaveLength(2);
    expect(theirs.items.find((t: { id: number }) => t.id === paid)).toMatchObject({ photoIds: [file], note: 'Two bags and one saree', metricValue: 3 });
    expect((await who.cashier.agent.get(`/api/tasks/people?day=${today()}`)).body.people.every((p: { id: number }) => p.id === who.cashier.id)).toBe(true);
  });
  it('opens the photos for whoever may see the task, and for nobody else', async () => {
    expect((await admin.get(`/api/files/${file}`)).status).toBe(200);
    expect((await who.manager.agent.get(`/api/files/${file}`)).status).toBe(200);
    // As a picture on a page: no stand-in that hides that the photo is not shown.
    expect((await who.cashier.agent.get(`/api/files/${file}?photo=1`).set('Accept', 'image/*')).status).toBe(404);
    for (const key of ['otherBiller', 'cashHead', 'cashier']) expect((await who[key].agent.get(`/api/files/${file}`)).status, key).toBeGreaterThanOrEqual(403);
  });
});

describe('daily figures', () => {
  const figures = async (agent: Agent, more = '') => (await agent.get(`/api/tasks/figures?from=${addDays(today(), -6)}&to=${today()}${more}`));
  it('shows a biller their own numbers by date, and the manager those of the store', async () => {
    const mine = (await figures(who.biller.agent)).body;
    expect(mine.sets.map((s: { name: string }) => s.name)).toEqual(['Billing Supervisor']);
    const [set] = mine.sets;
    expect(set.rows).toHaveLength(1);
    expect(set.rows[0]).toMatchObject({ date: today(), employeeId: who.biller.id });
    expect(set.rows[0].cells['Paid bills not collected']).toMatchObject({ value: 3, note: 'Two bags and one saree' });
    expect(set.rows[0].cells['Exchange bills']).toMatchObject({ value: 0, note: null });
    expect(set.columns.map((c: { label: string }) => c.label)).toEqual(expect.arrayContaining(['Pending bills', 'Bills so far', 'Cancelled bills']));
    expect(set.totals, 'what is waiting is not added up over the days').not.toHaveProperty('Paid bills not collected');
    const all = (await figures(who.manager.agent)).body;
    expect(all.sets[0].name).toBe('Billing Supervisor');
    expect(all.people.map((p: { id: number }) => p.id)).toContain(who.biller.id);
    expect(all.people.map((p: { id: number }) => p.id)).not.toContain(who.otherBiller.id);
    expect((await figures(admin, `&employeeId=${who.biller.id}`)).body.people).toHaveLength(1);
    expect((await figures(admin, `&locationId=${store.b}`)).body.people.map((p: { id: number }) => p.id)).toEqual([who.otherBiller.id]);
  });
  it('refuses the numbers of others and impossible days', async () => {
    expect((await figures(who.biller.agent, `&employeeId=${who.otherBiller.id}`)).status).toBeGreaterThanOrEqual(403);
    expect((await who.biller.agent.get(`/api/tasks/figures?from=${today()}&to=${yesterday}`)).status).toBe(400);
    expect((await who.biller.agent.get(`/api/tasks/figures?from=2020-01-01&to=${today()}`)).status).toBe(400);
  });
  it('gives the same numbers in Excel', async () => {
    const res = await who.biller.agent.get(`/api/tasks/figures/export?from=${today()}&to=${today()}`).buffer(true).parse((r, done) => { const parts: Buffer[] = []; r.on('data', (d) => parts.push(d)); r.on('end', () => done(null, Buffer.concat(parts))); });
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const ws = wb.getWorksheet('Billing Supervisor')!;
    const head = (ws.getRow(1).values as string[]);
    expect(ws.getRow(2).getCell(head.indexOf('Paid bills not collected')).value).toBe(3);
  });
});

describe('giving a shared floor to one store', () => {
  const floor = async (name: string, at: number | null) => (await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, 1, 1)', [at, `${name} ${tag}`, `${name.slice(0, 2).toUpperCase()}${tag}`])).insertId;
  const onFloor = async (id: number) => Number((await queryOne<{ floor_id: number }>('SELECT floor_id FROM employees WHERE id = ?', [id]))!.floor_id);
  const storeOf = async (id: number) => (await queryOne<{ location_id: number | null }>('SELECT location_id FROM mall_floors WHERE id = ?', [id]))!.location_id;
  it('moves it, and other stores that use it keep an own floor with their people and sections', async () => {
    const shared = await floor('Attic', null);
    const section = (await execute('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, is_active) VALUES (?, ?, ?, ?, ?, 1)', [store.b, shared, dept.billsB, `Counter ${tag}`, `CT${tag}`])).insertId;
    await execute('UPDATE employees SET floor_id = ? WHERE id IN (?)', [shared, [who.biller.id, who.otherBiller.id]]);
    const res = await admin.patch(`/api/store-org/floors/${shared}`).send({ locationId: store.a });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.copies).toHaveLength(1);
    expect(await storeOf(shared)).toBe(store.a);
    expect(await onFloor(who.biller.id)).toBe(shared);
    const copy = res.body.copies[0].floorId;
    expect(await queryOne('SELECT location_id, name FROM mall_floors WHERE id = ?', [copy])).toMatchObject({ location_id: store.b, name: `Attic ${tag}` });
    expect(await onFloor(who.otherBiller.id)).toBe(copy);
    expect(await queryOne('SELECT floor_id, location_id FROM mall_sections WHERE id = ?', [section])).toMatchObject({ floor_id: copy, location_id: store.b });
    // It is used by store A now, so it cannot simply leave.
    expect((await admin.patch(`/api/store-org/floors/${shared}`).send({ locationId: store.c })).status).toBe(409);
    await execute('UPDATE employees SET floor_id = NULL WHERE id = ?', [who.biller.id]);
    expect((await admin.patch(`/api/store-org/floors/${shared}`).send({ locationId: store.c })).status).toBe(200);
    expect(await storeOf(shared)).toBe(store.c);
  });
  it('refuses a name the store already has, a supervisor of another store and people without access', async () => {
    const shared = await floor('Cellar', null);
    await floor('Cellar', store.a);
    expect((await admin.patch(`/api/store-org/floors/${shared}`).send({ locationId: store.a })).status).toBe(409);
    expect((await admin.patch(`/api/store-org/floors/${shared}`).send({ locationId: store.b, supervisorEmployeeId: who.biller.id })).status).toBeGreaterThanOrEqual(400);
    expect((await who.biller.agent.patch(`/api/store-org/floors/${shared}`).send({ locationId: store.b })).status).toBe(403);
    expect(await storeOf(shared)).toBeNull();
    expect((await admin.patch(`/api/store-org/floors/${shared}`).send({ name: `Cellar two ${tag}` })).status).toBe(200);
    expect(await storeOf(shared), 'other changes leave it shared').toBeNull();
  });
});
