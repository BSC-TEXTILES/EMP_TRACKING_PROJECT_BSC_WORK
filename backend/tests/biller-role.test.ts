import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { catchUpDailyTasks, runDailyTasksJob } from '../src/jobs/scheduler.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { DailyTaskService, replaceBillerTasks } from '../src/services/DailyTaskService.js';
import { StoreTaskService } from '../src/services/StoreTaskService.js';
import { TaskService } from '../src/services/TaskService.js';
import { addEmployee, makeHead, signIn, type Agent } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-6);
const yesterday = addDays(today(), -1);
const ALL = [
  "Check previous day's pending and unsettled bills",
  'Check paid bills pending customer collection',
  'Check exchange bills',
  'Verify hourly billing numbers',
  'Update hourly billing numbers manually from the separate billing software',
  'Verify bill entries and payment details',
  'Check cancelled bills and billing corrections',
  'Verify cash, card and UPI payment entries',
  'Update daily billing totals',
  'Complete daily closing billing report',
];
let store: number;
let bills: number;
let sarees: number;
const who: Record<string, { id: number; agent: Agent }> = {};

interface DayTask { id: number; title: string; status: string; overdue: boolean; dueDate: string | null; dueTime: string | null; canCorrect: boolean; numberValue: string | null; needsPhoto: boolean; photoRequired: boolean; photoIds: number[] }
const day = async (key: string, date?: string) => (await who[key].agent.get(`/api/store-tasks/my-day${date ? `?date=${date}` : ''}`)).body.tasks as DayTask[];
const act = (key: string, id: number, body: Record<string, unknown>) => who[key].agent.post(`/api/tasks/${id}/action`).send(body);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const upload = async (key: string, name = 'bill.png', type = 'image/png', bytes = PNG) => {
  const res = await who[key].agent.post('/api/files/upload').attach('file', bytes, { filename: name, contentType: type });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
};
const named = async (key: string, title: string, date?: string) => (await day(key, date)).find((t) => t.title === title)!;
const statusOf = async (id: number) => (await queryOne<{ status: string }>('SELECT status FROM tasks WHERE id = ?', [id]))!.status;
const template = async (key: string | null, title: string, more: { store?: number; base?: number } = {}) => (await execute(
  `INSERT INTO task_templates (designation_title, time_slot, task_order, title, is_active, default_key, location_id, base_template_id) VALUES ('Billing Supervisor', 'morning', 9, ?, 1, ?, ?, ?)`,
  [title, key, more.store ?? null, more.base ?? null])).insertId;
let serial = 0;
/** A task of the old list: with a deadline that is over. */
async function oldTask(key: string, title: string, more: { date?: string; status?: string; template?: number; touched?: boolean } = {}) {
  const { date = today(), status = 'assigned' } = more;
  const { insertId } = await execute(
    `INSERT INTO tasks (task_no, title, status, priority, created_by, manager_id, location_id, department_id, start_date, due_date, due_time, template_id, generated_key) VALUES (?, ?, ?, 'high', ?, ?, ?, ?, ?, ?, '00:01:00', ?, ?)`,
    [`BR-${tag}-${++serial}`, title, status, who.manager.id, who.manager.id, store, key === 'saree' ? sarees : bills, date, date, more.template ?? null, `br${tag}${serial}`]);
  await execute("INSERT INTO task_assignments (task_id, employee_id, assigned_by, status, started_at) VALUES (?, ?, ?, 'assigned', ?)", [insertId, who[key].id, who.manager.id, more.touched ? new Date() : null]);
  return insertId;
}

beforeAll(async () => {
  await syncRbac();
  store = (await execute("INSERT INTO locations (name, code, city, state, country, timezone, is_active) VALUES (?, ?, 'X', 'KA', 'India', 'Asia/Kolkata', 1)", [`Bill store ${tag}`, `BR${tag}`])).insertId;
  const dept = async (name: string, i: number) => (await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [name, `BR${tag}D${i}`, store])).insertId;
  [bills, sarees] = [await dept('BILLERS', 1), await dept('GF – SAREES', 2)];
  const add = async (key: string, role: string, department?: number) => {
    const p = await addEmployee(role, { location: store, department });
    if (department) await makeHead(p.id, store, { department });
    who[key] = { id: p.id, agent: await signIn(app, p.email) };
  };
  await add('manager', 'store_manager');
  await add('biller', 'billing_supervisor', bills);
  await add('general', 'department_head', bills);
  await add('saree', 'section_supervisor', sarees);
  await DailyTaskService.generateDailyTasksForStore(store);
});
afterAll(async () => { vi.useRealTimers(); await closePool(); });

describe('daily list of a biller', () => {
  it('has exactly the billing tasks, none with a deadline', async () => {
    const list = await day('biller');
    expect(list.map((t) => t.title)).toEqual(ALL);
    expect(list.every((t) => t.dueDate === null && t.dueTime === null && !t.overdue)).toBe(true);
    expect((await day('general')).map((t) => t.title)).toEqual(ALL);
  });
  it('leaves the list and the deadlines of another head as they were', async () => {
    const list = await day('saree');
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((t) => t.dueDate === today() && t.dueTime !== null)).toBe(true);
    expect(list.some((t) => ALL.includes(t.title))).toBe(false);
  });
  it('is made once, however often it runs', async () => {
    await DailyTaskService.generateDailyTasksForStore(store);
    expect(await day('biller')).toHaveLength(ALL.length);
  });
  it('can be finished, with the hourly number typed in and changed again', async () => {
    const hourlyTask = () => named('biller', 'Update hourly billing numbers manually from the separate billing software');
    const hourly = (await hourlyTask()).id;
    expect((await act('biller', hourly, { action: 'start' })).status).toBe(200);
    expect((await act('biller', hourly, { action: 'submit', completionNote: 'Completed', metricValue: 40 })).status).toBe(200);
    expect(await hourlyTask()).toMatchObject({ status: 'pending_approval', canCorrect: true, numberValue: '40' });
    expect((await act('biller', hourly, { action: 'correct', metricValue: 65 })).status).toBe(200);
    expect((await hourlyTask()).numberValue).toBe('65');
    expect((await queryOne<{ notes: string }>("SELECT notes FROM task_history WHERE task_id = ? AND event_type = 'correct'", [hourly]))!.notes).toBe('Answer changed from 40 to 65');
    const closing = (await named('biller', 'Complete daily closing billing report')).id;
    await act('biller', closing, { action: 'start' });
    expect((await act('biller', closing, { action: 'submit', completionNote: 'Completed' })).status).toBe(200);
  });
  it('can be finished and changed for the day before', async () => {
    const [one, two] = [(await named('biller', 'Update daily billing totals')).id, (await named('biller', ALL[0])).id];
    await execute('UPDATE tasks SET start_date = ? WHERE id IN (?)', [yesterday, [one, two]]);
    expect((await day('biller', yesterday)).map((t) => [t.id, t.overdue])).toEqual(expect.arrayContaining([[one, false], [two, false]]));
    expect((await day('biller')).map((t) => t.id)).not.toContain(one);
    await act('biller', one, { action: 'start' });
    expect((await act('biller', one, { action: 'submit', completionNote: 'Completed', metricValue: 1000 })).status).toBe(200);
    expect((await act('biller', one, { action: 'correct', metricValue: 1200 })).status).toBe(200);
    expect((await day('biller', yesterday)).find((t) => t.id === one)!.numberValue).toBe('1200');
  });
  it('is never late, while the work of others still is', async () => {
    const mine = await oldTask('biller', 'Count the bill rolls', { date: yesterday });
    const theirs = await oldTask('saree', 'Count the hangers', { date: yesterday });
    await TaskService.markOverdue();
    await StoreTaskService.checkDeadlinesAndNotify({ id: who.manager.id, roleSlug: 'super_admin', roleLevel: 100, permissions: ['*'] } as never);
    await DailyTaskService.carryForwardPendingTasks(store);
    expect(await statusOf(mine)).toBe('assigned');
    expect((await day('biller')).find((t) => t.id === mine)).toMatchObject({ overdue: false, dueTime: null });
    expect(await queryOne("SELECT n.id FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.notif_type LIKE '%overdue%'", [who.biller.id])).toBeNull();
    const other = await queryOne<{ status: string; due_date: string }>('SELECT status, due_date FROM tasks WHERE id = ?', [theirs]);
    expect(other!.status !== 'assigned' || String(other!.due_date).slice(0, 10) !== yesterday).toBe(true);
  });
  it('keeps an extra task without a date on the list until it is done', async () => {
    const res = await who.biller.agent.post('/api/tasks').send({ title: 'Order bill rolls', departmentId: bills, assigneeIds: [who.biller.id], startDate: today() });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await execute('UPDATE tasks SET start_date = ? WHERE id = ?', [addDays(today(), -3), res.body.id]);
    expect((await day('biller')).find((t) => t.id === res.body.id)).toMatchObject({ overdue: false, dueDate: null });
  });
});

describe('photos of the bills', () => {
  const DELIVERY = 'Check paid bills pending customer collection';
  const EXCHANGE = 'Check exchange bills';
  const done = { action: 'submit', completionNote: 'Completed', metricValue: 2 };
  const attached = async (id: number) => (await query<{ file_id: number }>('SELECT file_id FROM task_attachments WHERE task_id = ? ORDER BY id', [id])).map((r) => Number(r.file_id));
  it('are asked for in exactly two tasks', async () => {
    expect((await day('general')).filter((t) => t.photoRequired).map((t) => t.title)).toEqual([DELIVERY, EXCHANGE]);
    expect((await day('saree')).some((t) => t.photoRequired)).toBe(false);
  });
  it('cannot be left out, whichever way the task is finished', async () => {
    for (const key of ['biller', 'general']) for (const title of [DELIVERY, EXCHANGE]) {
      const { id } = await named(key, title);
      expect((await act(key, id, { action: 'start' })).status).toBe(200);
      expect((await act(key, id, { ...done, metricValue: undefined, evidenceFileIds: [await upload(key)] })).status, 'the number is needed as well').toBe(400);
      const res = await act(key, id, done);
      expect(res.status, title).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Add at least one photo');
      expect((await act(key, id, { ...done, evidenceFileIds: [] })).status).toBe(400);
      expect((await act(key, id, { action: 'set_status', status: 'completed' })).status).toBeGreaterThanOrEqual(400);
      await expect(StoreTaskService.updateMyTask({ id: who[key].id, isSectionHead: true, permissions: [] } as never, id, { status: 'completed' })).rejects.toThrow(/photo/);
      expect(await statusOf(id)).toBe('in_progress');
    }
  });
  it('are saved with their own task, several at once, and more can follow', async () => {
    const { id } = await named('biller', DELIVERY);
    const [a, b] = [await upload('biller', 'a.png'), await upload('biller', 'b.png')];
    const res = await act('biller', id, { ...done, evidenceFileIds: [a, b] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await attached(id)).toEqual([a, b]);
    expect(await named('biller', DELIVERY)).toMatchObject({ status: 'pending_approval', needsPhoto: false, photoRequired: true, photoIds: [a, b], canCorrect: true });
    const c = await upload('biller', 'c.png');
    expect((await act('biller', id, { action: 'correct', evidenceFileIds: [c] })).status).toBe(200);
    expect(await attached(id)).toEqual([a, b, c]);
    for (const file of [a, b, c]) expect((await who.manager.agent.get(`/api/files/${file}`)).status).toBe(200);
    expect((await who.saree.agent.get(`/api/files/${a}`)).status).toBeGreaterThanOrEqual(403);
    const work = (await who.manager.agent.get(`/api/heads-work/all?date=${today()}`));
    expect(work.status, JSON.stringify(work.body).slice(0, 300)).toBe(200);
    expect(work.body.items.find((i: { id: number; kind: string }) => i.kind === 'task' && i.id === id).photoIds).toEqual([a, b, c]);
    expect((await who.biller.agent.delete(`/api/files/${a}`)).status, 'the proof stays').toBe(409);
    expect((await who.manager.agent.get(`/api/files/${a}`)).status).toBe(200);
  });
  it('must be own new pictures, not papers, not those of another task', async () => {
    const { id } = await named('biller', EXCHANGE);
    const used = (await named('biller', DELIVERY)).photoIds[0];
    expect((await act('biller', id, { ...done, evidenceFileIds: [used] })).status).toBe(400);
    expect((await act('biller', id, { ...done, evidenceFileIds: [await upload('general')] })).status).toBe(403);
    const pdf = await upload('biller', 'bill.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'));
    expect((await act('biller', id, { ...done, evidenceFileIds: [pdf] })).status).toBe(400);
    expect((await act('biller', id, { ...done, evidenceFileIds: Array.from({ length: 11 }, (_, i) => i + 1) })).status).toBe(400);
    expect(await attached(id)).toEqual([]);
    expect((await act('biller', id, { ...done, evidenceFileIds: [await upload('biller')] })).status).toBe(200);
  });
  it('stay asked for when the photo is switched off and on again under Who does what', async () => {
    const t = (await queryOne<{ id: number }>("SELECT id FROM task_templates WHERE default_key = 'billing_supervisor:any_time:9'"))!.id;
    const { TaskRuleService } = await import('../src/services/TaskRuleService.js');
    const admin = { id: who.manager.id, roleSlug: 'super_admin', roleLevel: 100, permissions: ['*'] } as never;
    for (const requiresEvidence of [false, true]) await TaskRuleService.saveTask(admin, t, { locationId: null, requiresEvidence });
    expect(await queryOne('SELECT requires_evidence, evidence_type FROM task_templates WHERE id = ?', [t])).toMatchObject({ requires_evidence: 1, evidence_type: 'bill_photo' });
  });
});

describe('the next day', () => {
  it('starts with a new, empty list of all billing tasks', async () => {
    const before = await day('general');
    const tomorrow = addDays(today(), 1);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${tomorrow}T00:06:00+05:30`) });
    try {
      await DailyTaskService.generateDailyTasksForStore(store);
      const rows = await query<{ id: number; title: string; status: string; due_date: string | null; due_time: string | null; evidence_file_id: number | null; metric_value: string | null }>(
        'SELECT t.id, t.title, t.status, t.due_date, t.due_time, t.evidence_file_id, t.metric_value FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id WHERE ta.employee_id = ? AND t.start_date = ? AND t.archived_at IS NULL ORDER BY t.id', [who.general.id, tomorrow]);
      expect(rows.map((r) => r.title)).toEqual(ALL);
      expect(rows.every((r) => r.status === 'assigned' && !r.due_date && !r.due_time && !r.evidence_file_id && r.metric_value === null)).toBe(true);
      expect(rows.some((r) => before.some((b) => b.id === Number(r.id)))).toBe(false);
      await execute('UPDATE tasks t JOIN task_assignments ta ON ta.task_id = t.id SET t.archived_at = NOW(3) WHERE t.location_id = ? AND t.start_date = ?', [store, tomorrow]);
    } finally { vi.useRealTimers(); }
  });
});

describe('stock is closed to billers only', () => {
  it('refuses every stock address, whatever the page shows', async () => {
    for (const key of ['biller', 'general']) {
      const me = (await who[key].agent.get('/api/auth/me')).body;
      const user = me.user ?? me;
      expect(user.biller, key).toBe(true);
      expect(user.permissions.filter((p: string) => p.startsWith('stock.'))).toEqual([]);
      for (const url of ['daily', 'transactions', 'transfers', 'export/excel', 'export/pdf']) expect((await who[key].agent.get(`/api/department-stock/${url}`)).status, url).toBe(403);
      expect((await who[key].agent.get('/api/mall/stock')).status).toBe(403);
      expect((await who[key].agent.post('/api/department-stock/opening').send({ stockDate: today(), locationId: store, departmentId: bills, openingQuantity: 5 })).status).toBe(403);
    }
  });
  it('still opens for another head', async () => {
    expect((await who.saree.agent.get('/api/department-stock/daily')).status).toBe(200);
    expect((await who.saree.agent.post('/api/department-stock/opening').send({ stockDate: today(), locationId: store, departmentId: sarees, openingQuantity: 5 })).status).toBe(201);
  });
  it('is not in the report of the billing counters, but is in the others', async () => {
    const report = async (key: string, d: number) => {
      const res = await who[key].agent.get(`/api/department-eod/collect?date=${today()}&locationId=${store}&departmentId=${d}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    expect((await report('biller', bills)).stock.applies).toBe(false);
    expect((await report('saree', sarees)).stock.applies).toBe(true);
  });
});

describe('the switch from the old list', () => {
  const setting = () => queryOne<{ setting_value: string }>("SELECT setting_value FROM system_settings WHERE setting_key = 'biller_daily_tasks_replaced'");
  it('switches the old list off, deletes nothing and touches no other role', async () => {
    const old = await template(`billing_supervisor:morning:t${tag}`, 'Check pending parcels & physical store availability');
    const copy = await template(null, 'Check pending parcels here', { store, base: old });
    const own = await template(null, 'Greet the billing team');
    const ownStock = await template(null, 'Count the stock of bags');
    const tasks = {
      untouched: await oldTask('biller', 'Check pending parcels', { template: old }),
      started: await oldTask('biller', 'Test the printers', { template: old, status: 'overdue', touched: true }),
      done: await oldTask('biller', 'Review cancelled bills', { template: old, status: 'completed' }),
      oldStock: await oldTask('biller', 'Exchanged stock is tagged', { template: old, date: addDays(today(), -5) }),
    };
    const point = async (department: number, title: string) => (await execute('INSERT INTO section_checklist_items (location_id, department_id, title, is_active, created_by) VALUES (?, ?, ?, 1, ?)', [store, department, title, who.manager.id])).insertId;
    const points = [await point(bills, 'Stock is counted'), await point(bills, 'Counters are clean'), await point(sarees, 'Stock is counted')];
    await execute("UPDATE role_sop_templates SET is_active = 1 WHERE code LIKE 'SOP-BILL-%'");
    const others = () => query("SELECT id, is_active, title FROM task_templates WHERE designation_title <> 'Billing Supervisor' ORDER BY id");
    const otherSops = () => query("SELECT id, is_active FROM role_sop_templates WHERE code NOT LIKE 'SOP-BILL-%' ORDER BY id");
    const count = async () => (await queryOne<{ n: string }>('SELECT CONCAT_WS("-", (SELECT COUNT(*) FROM tasks), (SELECT COUNT(*) FROM task_templates), (SELECT COUNT(*) FROM role_sop_templates), (SELECT COUNT(*) FROM section_checklist_items)) AS n'))!.n;
    const before = [await others(), await otherSops(), await count()];
    await execute("DELETE FROM system_settings WHERE setting_key = 'biller_daily_tasks_replaced'");
    await replaceBillerTasks();
    expect([await others(), await otherSops(), await count()]).toEqual(before);

    const active = async (id: number, table = 'task_templates') => Number((await queryOne<{ is_active: number }>(`SELECT is_active FROM ${table} WHERE id = ?`, [id]))!.is_active);
    expect(await Promise.all([old, copy, own, ownStock].map((id) => active(id)))).toEqual([0, 0, 1, 0]);
    expect(await query("SELECT title FROM task_templates WHERE default_key LIKE 'billing_supervisor:any_time:%' AND is_active = 1")).toHaveLength(ALL.length);
    expect(await query("SELECT id FROM role_sop_templates WHERE code LIKE 'SOP-BILL-%' AND is_active = 1")).toHaveLength(0);
    expect(await Promise.all(points.map((id) => active(id, 'section_checklist_items')))).toEqual([0, 1, 1]);
    const row = (id: number) => queryOne<{ status: string; due_date: string | null; due_time: string | null; archived_at: string | null }>('SELECT status, due_date, due_time, archived_at FROM tasks WHERE id = ?', [id]);
    expect((await row(tasks.untouched))!.archived_at).not.toBeNull();
    expect((await row(tasks.oldStock))!.archived_at).not.toBeNull();
    expect(await row(tasks.started)).toMatchObject({ status: 'in_progress', due_date: null, due_time: null, archived_at: null });
    expect((await row(tasks.done))).toMatchObject({ status: 'completed', archived_at: null });
    expect((await row(tasks.done))!.due_date).not.toBeNull();
    await execute('UPDATE task_templates SET is_active = 0 WHERE id = ?', [own]);

    // What the administrator switches on again stays on.
    await execute('UPDATE task_templates SET is_active = 1 WHERE id = ?', [ownStock]);
    await replaceBillerTasks();
    await DailyTaskService.ensureTemplatesExist();
    await ensureStoreOpsSchema();
    expect(await active(ownStock)).toBe(1);
    expect(await query("SELECT id FROM role_sop_templates WHERE code LIKE 'SOP-BILL-%' AND is_active = 1")).toHaveLength(0);
    await execute('UPDATE task_templates SET is_active = 0 WHERE id = ?', [ownStock]);
  });
  it('adds tasks that are new in a later version on the same day, once, and changes no other row', async () => {
    const at = (key: string) => queryOne<{ id: number }>('SELECT id FROM task_templates WHERE default_key = ?', [key]);
    const nine = (await at('billing_supervisor:any_time:9'))!.id;
    // As a database of the version before: the task is not known yet.
    await execute("UPDATE task_templates SET default_key = 'test:put-aside', is_active = 0 WHERE id = ?", [nine]);
    await execute("UPDATE system_settings SET setting_value = 'true' WHERE setting_key = 'biller_daily_tasks_replaced'");
    // The row this test itself renames is left out.
    const rest = () => query('SELECT * FROM task_templates WHERE id <= ? AND id <> ? ORDER BY id', [last, nine]);
    const last = Number((await queryOne<{ id: number }>('SELECT MAX(id) AS id FROM task_templates'))!.id);
    const before = await rest();
    await execute("UPDATE task_templates SET title = 'put aside' WHERE id = ?", [nine]);
    await DailyTaskService.ensureTemplatesExist();
    await execute('UPDATE task_templates SET title = ? WHERE id = ?', [ALL[1], nine]);
    expect(await rest()).toEqual(before);
    const fresh = await at('billing_supervisor:any_time:9');
    expect(Number(fresh!.id)).toBeGreaterThan(last);
    expect((await setting())!.setting_value).toBe('waiting');
    await DailyTaskService.createBillerTasksAfterSwitch();
    expect((await setting())!.setting_value).toBe('true');
    await DailyTaskService.ensureTemplatesExist();
    expect((await setting())!.setting_value, 'only once').toBe('true');
    await execute('UPDATE task_templates SET is_active = 0, default_key = NULL WHERE id = ?', [fresh!.id]);
    await execute("UPDATE task_templates SET default_key = 'billing_supervisor:any_time:9', is_active = 1 WHERE id = ?", [nine]);
  });
  it('gives the new list on the same day, although the daily run is over', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today()}T12:00:00+05:30`) });
    // A sign-in lasts 15 minutes: one from before would be over at noon when this runs in the morning.
    who.biller.agent = await signIn(app, (await queryOne<{ email: string }>('SELECT email FROM employees WHERE id = ?', [who.biller.id]))!.email);
    await runDailyTasksJob();
    const fresh = await addEmployee('section_supervisor', { location: store, department: sarees });
    await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id = ?', [who.saree.id]);
    await makeHead(fresh.id, store, { department: sarees });
    await execute("UPDATE tasks t JOIN task_assignments ta ON ta.task_id = t.id SET t.archived_at = NOW(3), t.generated_key = NULL WHERE ta.employee_id = ?", [who.biller.id]);
    await execute("UPDATE system_settings SET setting_value = 'waiting' WHERE setting_key = 'biller_daily_tasks_replaced'");
    expect(await catchUpDailyTasks()).toBe(false);
    expect((await day('biller')).map((t) => t.title)).toEqual(ALL);
    expect((await setting())!.setting_value).toBe('true');
    expect(await query('SELECT task_id FROM task_assignments WHERE employee_id = ?', [fresh.id]), 'nobody else gets tasks from this').toHaveLength(0);
    await catchUpDailyTasks();
    expect(await day('biller')).toHaveLength(ALL.length);
    vi.useRealTimers();
  });
});
