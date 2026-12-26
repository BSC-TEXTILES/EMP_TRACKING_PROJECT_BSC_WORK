import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/index.js';
import { execute, query, queryOne } from '../src/db/index.js';
import { addDays, dayBounds, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
let dav: number;
let saree: Unit;
let kids: Unit;
const who: Record<string, { id: number; agent: Agent }> = {};

const raise = (agent: Agent, body: Record<string, unknown> = {}) => agent.post('/api/department-issues/queries').send({
  locationId: dav, targetRole: 'department_head', subject: `Query ${Math.random()}`, question: 'Please help with this.', ...body,
});
const queryIds = async (agent: Agent, qs = '') => {
  const res = await agent.get(`/api/department-issues/queries${qs}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.queries.map((q: { id: number }) => q.id) as number[];
};
const row = (id: number) => queryOne<{ department_id: number; section_id: number | null; assigned_to: number }>('SELECT department_id, section_id, assigned_to FROM department_queries WHERE id = ?', [id]);
const told = async (employeeId: number, title: string) => (await query(
  'SELECT n.id FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE ?', [employeeId, `%${title}%`])).length;

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  saree = await sectionOf(dav, 'Saree');
  kids = await sectionOf(dav, 'Kids');
  const add = async (key: string, role: string, unit?: Unit) => {
    const person = await addEmployee(role, { location: dav, department: unit?.department_id, section: unit?.id });
    who[key] = { id: person.id, agent: await signIn(app, person.email) };
  };
  await add('manager', 'store_manager');
  await add('sareeHead', 'saree_department_head', saree);
  await add('sareeSection', 'section_supervisor', saree);
  await add('kidsHead', 'section_supervisor', kids);
  await makeHead(who.sareeHead.id, dav, { department: saree.department_id });
  await makeHead(who.sareeSection.id, dav, { section: saree.id });
  await makeHead(who.kidsHead.id, dav, { department: kids.department_id });
  // This manager also heads one department, and must still see the whole store.
  await makeHead(who.manager.id, dav, { department: kids.department_id });
});

describe('queries raised by heads', () => {
  it('files a query under the unit of the head who did not choose one, and gives it to somebody else', async () => {
    const res = await raise(who.sareeHead.agent, { subject: 'Need change notes A1' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const saved = (await row(res.body.id))!;
    expect(Number(saved.department_id)).toBe(Number(saree.department_id));
    expect(saved.assigned_to).toBeTruthy();
    expect(Number(saved.assigned_to)).not.toBe(who.sareeHead.id);
    expect(await told(who.manager.id, 'Need change notes A1')).toBe(1);

    const bySection = await raise(who.sareeSection.agent);
    const section = (await row(bySection.body.id))!;
    expect(Number(section.department_id)).toBe(Number(saree.department_id));
    expect(Number(section.section_id)).toBe(Number(saree.id));
    // Other test files may have given this department a head too; any of its heads is right.
    const heads = await query<{ employee_id: number }>("SELECT employee_id FROM supervisor_assignments WHERE scope_type = 'department' AND department_id = ? AND is_active = 1", [saree.department_id]);
    expect(heads.map((h) => Number(h.employee_id))).toContain(Number(section.assigned_to));
    expect(Number(section.assigned_to)).not.toBe(who.sareeSection.id);
  });

  it('shows it to the store manager, the admin and that department, not to other departments', async () => {
    const { body: { id } } = await raise(who.sareeHead.agent, { targetRole: 'store_manager' });
    const admin = await signIn(app, 'renukaradhya@bsctextiles.in');
    expect(await queryIds(who.manager.agent)).toContain(id);
    expect(await queryIds(who.manager.agent, `?departmentId=${saree.department_id}`)).toContain(id);
    expect(await queryIds(admin)).toContain(id);
    expect(await queryIds(who.sareeHead.agent)).toContain(id);
    expect(await queryIds(who.sareeSection.agent)).toContain(id);
    expect(await queryIds(who.kidsHead.agent)).not.toContain(id);
    expect((await who.kidsHead.agent.get(`/api/department-issues/queries/${id}`)).status).toBe(403);
    const reply = await who.manager.agent.post(`/api/department-issues/queries/${id}/reply`).send({ message: 'Coming at 4' });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  });

  it('refuses a head raising for another department', async () => {
    expect((await raise(who.sareeHead.agent, { departmentId: kids.department_id })).status).toBe(403);
  });

  it('files issues the same way and tells the store manager', async () => {
    const res = await who.sareeHead.agent.post('/api/department-issues/issues').send({ locationId: dav, title: 'Light broken B2', description: 'Counter two', category: 'Maintenance', priority: 'high' });
    expect(res.status).toBe(201);
    expect(Number((await queryOne<{ department_id: number }>('SELECT department_id FROM issues WHERE id = ?', [res.body.id]))!.department_id)).toBe(Number(saree.department_id));
    expect(await told(who.manager.id, 'Light broken B2')).toBe(1);
    const seen = await who.kidsHead.agent.get('/api/department-issues/issues');
    expect(seen.body.issues.map((i: { id: number }) => i.id)).not.toContain(res.body.id);
  });
});

describe('the end-of-day report of a head', () => {
  const place = () => ({ locationId: dav, departmentId: saree.department_id });
  const collect = async (agent: Agent, date = today()) => {
    const res = await agent.get(`/api/department-eod/collect?date=${date}&locationId=${dav}&departmentId=${saree.department_id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  it('counts only the tasks of that day', async () => {
    const before = (await collect(who.sareeHead.agent)).tasks;
    const task = (title: string, status: string, start: string, due: string, done: string | null) => execute(
      `INSERT INTO tasks (task_no, title, status, start_date, due_date, completed_at, created_by, manager_id, location_id, department_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [`HQ-${Math.random().toString(36).slice(2, 10)}`, title, status, start, due, done, who.manager.id, who.manager.id, dav, saree.department_id]);
    const d = today();
    await task('open since yesterday', 'assigned', addDays(d, -1), addDays(d, -1), null);
    await task('done today', 'completed', d, d, dayBounds(d).start);
    await task('done long ago', 'completed', addDays(d, -9), addDays(d, -9), dayBounds(addDays(d, -9)).start);
    await task('next week', 'assigned', addDays(d, 7), addDays(d, 7), null);
    const after = (await collect(who.sareeHead.agent)).tasks;
    expect(after.total - before.total).toBe(2);
    expect(after.completed - before.completed).toBe(1);
    expect(after.overdue - before.overdue).toBe(1);
  });

  it('uses the India day for queries, just after midnight too', async () => {
    const { body: { id } } = await raise(who.sareeHead.agent, { subject: 'Early query C3' });
    const day = addDays(today(), -3);
    await execute('UPDATE department_queries SET created_at = ADDTIME(?, "00:30:00") WHERE id = ?', [dayBounds(day).start, id]);
    expect((await collect(who.sareeHead.agent, day)).queries.newQueries).toBe(1);
    expect((await collect(who.sareeHead.agent, addDays(day, -1))).queries.newQueries).toBe(0);
  });

  it('is generated and submitted by the head with everything in it, then reviewed by the store manager', async () => {
    const draft = await who.sareeHead.agent.post('/api/department-eod/generate').send({ businessDate: today(), ...place() });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    for (const part of ['attendance', 'stock', 'sop', 'tasks', 'issues', 'queries']) expect(draft.body.data[part], part).toBeDefined();
    expect(draft.body.data.queries.items.map((q: { title: string }) => q.title)).toContain('Need change notes A1');
    expect(draft.body.data.issues.items.map((i: { title: string }) => i.title)).toContain('Light broken B2');
    const again = await who.sareeHead.agent.post('/api/department-eod/generate').send({ businessDate: today(), ...place() });
    expect(again.body.id).toBe(draft.body.id);

    const sent = await who.sareeHead.agent.post(`/api/department-eod/${draft.body.id}/submit`).send({ supervisorRemarks: 'All done', exceptionReason: 'Stock tomorrow' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(await told(who.manager.id, 'EOD report')).toBeGreaterThan(0);

    const list = async (agent: Agent) => (await agent.get('/api/department-eod/history')).body.reports.map((r: { id: number }) => r.id);
    expect(await list(who.manager.agent)).toContain(draft.body.id);
    expect(await list(who.kidsHead.agent)).not.toContain(draft.body.id);
    expect((await who.manager.agent.get(`/api/department-eod/${draft.body.id}/pdf`)).status).toBe(200);
    expect((await who.kidsHead.agent.get(`/api/department-eod/${draft.body.id}/pdf`)).status).toBe(403);
    expect((await who.sareeHead.agent.post(`/api/department-eod/${draft.body.id}/review`).send({ status: 'approved' })).status).toBe(403);
    expect((await who.manager.agent.post(`/api/department-eod/${draft.body.id}/review`).send({ status: 'revision_requested', note: 'Add stock' })).status).toBe(200);
    expect(await told(who.sareeHead.id, 'revision requested')).toBe(1);
  });

  it('refuses a head reporting for another department', async () => {
    const res = await who.sareeHead.agent.post('/api/department-eod/generate').send({ businessDate: today(), locationId: dav, departmentId: kids.department_id });
    expect(res.status).toBe(403);
  });
});
