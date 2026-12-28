import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { TaskService } from '../src/services/TaskService.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent } from './helpers.js';

/** One department with two heads, one section with two heads and one with none, as the stores have it. */
const app = createApp();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const who: Record<string, { id: number; name: string; agent: Agent }> = {};
let dav: number;
let bel: number;
let dept: number;
let shirts: number;
let trousers: number;
let leaveType: number;
let offset = 30;

const add = async (key: string, role: string, place: Parameters<typeof addEmployee>[1], unit?: { section?: number; department?: number }) => {
  const p = await addEmployee(role, place);
  if (unit) await makeHead(p.id, Number(place!.location), unit);
  who[key] = { id: p.id, name: p.name, agent: await signIn(app, p.email) };
};
/** A leave request of an employee, waiting for the head and for HR. */
const leaveOf = async (key: string, manager: string | null, file: number | null = null) => {
  offset += 1;
  const day = addDays(today(), offset);
  const { insertId } = await execute(
    `INSERT INTO leave_requests (employee_id, leave_type_id, request_kind, start_date, end_date, days, reason, document_file_id, status, manager_id, request_location_id, hr_approver_id, manager_status, hr_status)
     VALUES (?, ?, 'leave', ?, ?, 1, 'Family', ?, 'pending_both', ?, ?, ?, 'pending', 'pending')`,
    [who[key].id, leaveType, day, day, file, manager ? who[manager].id : null, dav, who.hr.id]);
  return insertId;
};
const waiting = async (key: string, kind: string) => (await who[key].agent.get('/api/approvals')).body.items.filter((i: { kind: string }) => i.kind === kind) as { id: number; title: string; items: { name: string }[]; steps: { who: string; state: string }[] }[];
const sees = async (key: string, kind: string, id: number) => (await waiting(key, kind)).some((i) => Number(i.id) === id);
const answer = (key: string, kind: string, id: number, approve = true, note?: string) => who[key].agent.post(`/api/approvals/${kind}/${id}`).send({ approve, note });
const leave = (id: number) => queryOne<{ status: string; manager_status: string; hr_status: string; manager_action_by: number | null }>('SELECT status, manager_status, hr_status, manager_action_by FROM leave_requests WHERE id = ?', [id]);
const told = (key: string, title: string) => query('SELECT n.id FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE ?', [who[key].id, title]);

beforeAll(async () => {
  await syncRbac();
  [dav, bel] = [await storeId('DAV'), await storeId('BEL')];
  const like = await sectionOf(dav, 'Mens').then((u) => u ?? sectionOf(dav, 'Saree'));
  dept = (await execute("INSERT INTO departments (name, code, location_id, floor_id, is_active) VALUES ('Test Shared Dept', 'T-SHARED', ?, ?, 1)", [dav, like.floor_id])).insertId;
  const section = async (name: string, code: string) => (await execute('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code) VALUES (?, ?, ?, ?, ?)', [dav, like.floor_id, dept, name, code])).insertId;
  [shirts, trousers] = [await section('Shared Shirts', 'T-SH-1'), await section('Shared Trousers', 'T-SH-2')];
  const inDept = { location: dav, department: dept };
  await add('dept1', 'department_head', inDept, { department: dept });
  await add('dept2', 'billing_supervisor', inDept, { department: dept });
  await add('sec1', 'section_supervisor', { ...inDept, section: shirts }, { section: shirts });
  await add('sec2', 'section_supervisor', { ...inDept, section: shirts }, { section: shirts });
  await add('other', 'section_supervisor', { ...inDept, section: trousers }, { section: trousers });
  await add('loose', 'section_supervisor', { location: dav });
  await add('staff', 'employee', { ...inDept, section: shirts });
  await add('jam', 'junior_admin_manager', { location: dav });
  await add('belJam', 'junior_admin_manager', { location: bel });
  await add('hr', 'hr_manager', { location: dav });
  await add('hr2', 'hr_executive', { location: dav });
  await add('hr3', 'hr_manager', { location: bel });
  await execute('INSERT INTO location_hr_assignments (location_id, employee_id, assigned_by) VALUES (?, ?, ?)', [dav, who.hr3.id, who.hr.id]);
  await add('belHr', 'hr_manager', { location: bel });
  await add('asm', 'assistant_store_manager', { location: dav });
  await add('belAsm', 'assistant_store_manager', { location: bel });
  await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [who.sec1.id, who.staff.id]);
  await execute('UPDATE employees SET manager_id = ? WHERE id IN (?)', [who.dept1.id, [who.sec1.id, who.sec2.id, who.other.id]]);
  await execute('UPDATE employees SET manager_id = ? WHERE id IN (?)', [who.asm.id, [who.dept1.id, who.dept2.id, who.jam.id]]);
  leaveType = Number((await queryOne<{ id: number }>("SELECT id FROM leave_types WHERE code <> 'WO' AND requires_document = 0 LIMIT 1"))!.id);
});
afterAll(async () => {
  // Other test files look for the heads and the roles of the stores.
  await execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [Object.values(who).map((w) => w.id)]);
  await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id IN (?)', [Object.values(who).map((w) => w.id)]);
  await execute("UPDATE stationery_items SET is_active = 0 WHERE name = 'Shared test pens'");
  await execute('DELETE FROM location_hr_assignments WHERE employee_id = ?', [who.hr3.id]);
  await closePool();
});

describe('leave with several heads and several HR', () => {
  it('is seen and answered by either head of the section, the department heads and the ASM, then by any HR of the store; not by others', async () => {
    const id = await leaveOf('staff', 'sec1');
    for (const key of ['sec1', 'sec2', 'dept1', 'dept2', 'asm', 'hr', 'hr2', 'hr3']) expect(await sees(key, 'leave', id), key).toBe(true);
    for (const key of ['other', 'loose', 'jam', 'belJam', 'belHr', 'belAsm', 'staff']) expect(await sees(key, 'leave', id), key).toBe(false);
    for (const key of ['other', 'loose', 'jam', 'belJam', 'belAsm']) expect((await who[key].agent.post(`/api/leave/${id}/decide`).send({ approve: true, stage: 'manager' })).status, key).toBe(403);
    expect((await who.jam.agent.post(`/api/leave/${id}/decide`).send({ approve: true, stage: 'hr' })).status, 'the HR step stays with HR').toBe(403);
    expect((await answer('sec2', 'leave', id)).body).toEqual({ done: false });
    expect(await leave(id)).toMatchObject({ status: 'pending_hr', manager_status: 'approved', manager_action_by: who.sec2.id });
    expect(await sees('sec1', 'leave', id), 'answered once').toBe(false);
    expect((await waiting('hr2', 'leave')).find((i) => Number(i.id) === id)!.steps.map((s) => s.state)).toEqual(['approved', 'pending']);
    expect((await answer('hr2', 'leave', id)).body, 'another HR than the chosen one').toEqual({ done: true });
    expect((await leave(id))!.status).toBe('approved');
    for (const key of ['hr', 'hr3']) expect(await sees(key, 'leave', id), `${key}: the first answer counts`).toBe(false);
    const row = (await who.staff.agent.get('/api/leave')).body.items.find((l: { id: number }) => l.id === id);
    expect(row, 'shows who really answered').toMatchObject({ managerName: who.sec2.name, hrName: who.hr2.name });
    const next = await leaveOf('staff', 'sec1');
    const names = (await who.staff.agent.get('/api/leave')).body.items.find((l: { id: number }) => l.id === next).hrName;
    for (const key of ['hr', 'hr2', 'hr3']) expect(names).toContain(who[key].name);
    expect((await answer('hr3', 'leave', next)).status, 'HR of another store assigned to this one').toBe(200);
  });

  it('the Junior Admin Manager has no part in leave, also as head of a section or as the one people report to', async () => {
    const id = await leaveOf('staff', 'jam');
    const none = async () => {
      expect(await sees('jam', 'leave', id)).toBe(false);
      for (const stage of ['manager', 'hr']) expect((await who.jam.agent.post(`/api/leave/${id}/decide`).send({ approve: true, stage })).status, stage).toBe(403);
      for (const scope of ['team', 'all']) expect((await who.jam.agent.get(`/api/leave?scope=${scope}`)).body.items.filter((l: { employeeId: number }) => l.employeeId !== who.jam.id)).toEqual([]);
      expect((await who.jam.agent.get(`/api/leave?employeeId=${who.staff.id}`)).status).toBe(403);
      expect((await who.jam.agent.get(`/api/leave/balances?employeeId=${who.staff.id}`)).status).toBe(403);
      expect((await who.jam.agent.get(`/api/leave/for/${who.staff.id}`)).status).toBe(403);
    };
    await none();
    await makeHead(who.jam.id, dav, { section: shirts });
    await none();
    await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id = ?', [who.jam.id]);
    // Their own leave is asked for as before, and goes past them for the people who report to them.
    expect((await who.jam.agent.get('/api/leave/application-context')).body).toMatchObject({ canApply: true, manager: { id: who.asm.id } });
    await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [who.jam.id, who.staff.id]);
    expect((await who.staff.agent.get('/api/leave/application-context')).body.manager.id).toBe(who.asm.id);
    await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [who.sec1.id, who.staff.id]);
    expect((await answer('sec1', 'leave', id)).status, 'an old request addressed to them is answered by the head').toBe(200);
  });

  it('a head is not answered for by the other head of the same unit', async () => {
    const ofHead = await leaveOf('sec1', 'dept1');
    expect(await sees('sec2', 'leave', ofHead)).toBe(false);
    for (const key of ['dept1', 'dept2']) expect(await sees(key, 'leave', ofHead), key).toBe(true);
    const deptHead = await leaveOf('dept1', 'asm');
    expect(await sees('dept2', 'leave', deptHead)).toBe(false);
    expect(await sees('asm', 'leave', deptHead)).toBe(true);
  });

  it('people given to the other head of a section stay with that head', async () => {
    await execute('UPDATE employees SET assigned_supervisor_id = ? WHERE id = ?', [who.sec1.id, who.staff.id]);
    const id = await leaveOf('staff', 'sec1');
    expect(await sees('sec2', 'leave', id)).toBe(false);
    expect(await sees('sec1', 'leave', id)).toBe(true);
    await execute('UPDATE employees SET assigned_supervisor_id = NULL WHERE id = ?', [who.staff.id]);
  });

  it('a new request tells the heads of the section and every HR of the store, and either head may apply for staff', async () => {
    const day = addDays(today(), 80);
    const sent = await who.sec2.agent.post(`/api/leave/for/${who.staff.id}`).send({ leaveTypeId: leaveType, startDate: day, endDate: day, reason: 'Family' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(await leave(sent.body.id), 'applying is the head\'s own yes').toMatchObject({ manager_status: 'approved', manager_action_by: who.sec2.id });
    expect((await told('sec1', 'New Leave Request%')).length).toBeGreaterThan(0);
    expect((await told('jam', '%eave%')).length, 'nothing about leave').toBe(0);
    expect((await told('dept2', `Leave to approve: ${who.staff.name}`)).length, 'the section has heads').toBe(0);
    for (const key of ['hr', 'hr2', 'hr3']) { expect((await told(key, 'New Leave Request%')).length, key).toBe(1); expect((await told(key, 'Leave approved by Reporting Manager')).length, key).toBeGreaterThan(0); }
    expect((await told('belHr', 'New Leave Request%')).length).toBe(0);
  });

  it('the paper of a request opens for those who answer it, and for nobody else', async () => {
    const up = await who.staff.agent.post('/api/files/upload').attach('file', PNG, { filename: 'paper.png', contentType: 'image/png' });
    await leaveOf('staff', 'sec1', Number(up.body.id));
    for (const key of ['sec1', 'sec2', 'hr', 'hr2', 'hr3', 'asm']) expect((await who[key].agent.get(`/api/files/${up.body.id}`)).status, key).toBe(200);
    for (const key of ['other', 'jam', 'belJam', 'belHr']) expect([403, 404], key).toContain((await who[key].agent.get(`/api/files/${up.body.id}`)).status);
  });
});

describe('stationery and other requests in Approvals', () => {
  const ask = async (key: string, body: Record<string, unknown>) => {
    const res = await who[key].agent.post('/api/support-requests').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return Number(res.body.id);
  };
  const status = async (id: number) => (await queryOne<{ status: string }>('SELECT status FROM support_requests WHERE id = ?', [id]))!.status;

  it('stationery waits for the Junior Admin Manager and HR of the store; the first answer counts and stock goes down at handing over', async () => {
    await execute("INSERT INTO stationery_items (location_id, name, quantity, updated_by) VALUES (?, 'Shared test pens', 10, ?) ON DUPLICATE KEY UPDATE quantity = 10, is_active = 1", [dav, who.jam.id]);
    const pens = (await queryOne<{ id: number }>("SELECT id FROM stationery_items WHERE location_id = ? AND name = 'Shared test pens'", [dav]))!.id;
    const left = async () => Number((await queryOne<{ quantity: number }>('SELECT quantity FROM stationery_items WHERE id = ?', [pens]))!.quantity);
    const id = await ask('sec1', { kind: 'stationery', items: [{ itemId: Number(pens), quantity: 4 }] });
    for (const key of ['jam', 'hr', 'hr2']) { expect(await sees(key, 'support', id), key).toBe(true); expect((await told(key, 'Stationery request%')).length, key).toBeGreaterThan(0); }
    for (const key of ['sec1', 'sec2', 'dept1', 'belJam', 'belHr', 'asm']) expect(await sees(key, 'support', id), key).toBe(false);
    expect((await answer('dept1', 'support', id)).status).toBe(404);
    expect((await answer('belJam', 'support', id)).status).toBe(404);
    expect((await answer('jam', 'support', id)).status).toBe(200);
    expect(await status(id)).toBe('in_progress');
    expect(await left()).toBe(10);
    expect((await answer('hr', 'support', id)).status, 'already accepted').toBe(409);
    expect((await who.hr.agent.post(`/api/support-requests/${id}`).send({ status: 'done' })).status).toBe(200);
    expect(await left()).toBe(6);
    expect((await who.hr.agent.get('/api/support-requests/stationery')).status, 'the list stays with the Junior Admin Manager').toBe(403);
  });

  it('not accepting needs a reason, buying also waits for the store\'s managers, a question to HR only for HR', async () => {
    const id = await ask('sec1', { kind: 'stationery', items: [{ name: 'Shared test printer', quantity: 1 }] });
    expect(await sees('asm', 'support', id)).toBe(true);
    expect((await answer('jam', 'support', id, false)).status).toBe(400);
    expect((await answer('jam', 'support', id, false, 'Too expensive')).status).toBe(200);
    expect(await status(id)).toBe('declined');
    const question = await ask('sec1', { kind: 'hr', subject: 'Uniform size' });
    expect(await sees('hr', 'support', question)).toBe(true);
    expect(await sees('jam', 'support', question)).toBe(false);
    expect(await sees('asm', 'support', question), 'the manager has it only when nobody answers').toBe(false);
    await execute("INSERT INTO request_escalations (kind, request_id, step, sent_to) VALUES ('support', ?, 1, 'Store Manager')", [question]);
    expect(await sees('asm', 'support', question)).toBe(true);
  });
});

describe('what the heads did, for the Assistant Store Manager', () => {
  interface Item { kind: string; id: number; title: string; people: number[]; state: string; at: string | null; photoId: number | null; value: string | null; late: boolean; toCheck: boolean }
  const all = async (key: string, date = today()) => (await who[key].agent.get(`/api/heads-work/all?date=${date}`)).body as { people: { id: number; kind: string; units: { name: string; department: string }[] }[]; items: Item[] };
  let shared: number;
  let photo: number;

  it('lists every task with who did it, when and the photo, also one that was due on another day', async () => {
    const make = async (title: string, day: string, people: string[]) => {
      const { insertId } = await execute("INSERT INTO tasks (task_no, title, status, priority, created_by, manager_id, location_id, start_date, due_date) VALUES (?, ?, 'assigned', 'medium', ?, ?, ?, ?, ?)",
        [`AH-${Date.now()}-${title.slice(0, 6)}`, title, who.hr.id, who.hr.id, dav, day, day]);
      for (const p of people) await execute("INSERT INTO task_assignments (task_id, employee_id, assigned_by, status) VALUES (?, ?, ?, 'assigned')", [insertId, who[p].id, who.hr.id]);
      return insertId;
    };
    shared = await make('Arrange shirts', today(), ['sec1', 'sec2']);
    const old = await make('Old count', addDays(today(), -3), ['other']);
    const late = await make('Still late', addDays(today(), -3), ['other']);
    const loose = await make('Loose task', today(), ['loose']);
    photo = Number((await who.sec2.agent.post('/api/files/upload').attach('file', PNG, { filename: 'shirts.png', contentType: 'image/png' })).body.id);
    for (const [key, id, extra] of [['sec2', shared, { evidenceFileId: photo }], ['other', old, {}]] as const) {
      expect((await who[key].agent.post(`/api/tasks/${id}/action`).send({ action: 'start' })).status).toBe(200);
      expect((await who[key].agent.post(`/api/tasks/${id}/action`).send({ action: 'submit', completionNote: 'Finished it', ...extra })).status).toBe(200);
    }
    const { items, people } = await all('asm');
    const of = (id: number) => items.filter((i) => i.kind === 'task' && i.id === id);
    expect(of(shared), 'a shared task is there once, under the one who did it').toHaveLength(1);
    expect(of(shared)[0]).toMatchObject({ people: [who.sec2.id], state: 'done', photoId: photo, toCheck: true });
    expect(of(shared)[0].at).toBeTruthy();
    expect(of(old)[0]).toMatchObject({ state: 'done', people: [who.other.id] });
    expect(of(late), 'not of today and not done today').toHaveLength(0);
    expect(of(loose)[0]).toMatchObject({ state: 'open', people: [who.loose.id] });
    expect(people.find((p) => p.id === who.loose.id)!.kind).toBe('supervisor');
    expect(people.find((p) => p.id === who.sec1.id)!.units).toEqual([expect.objectContaining({ name: 'Shared Shirts', department: 'Test Shared Dept' })]);
  });

  it('work handed in after its day waits for the check and does not become overdue again', async () => {
    const day = addDays(today(), -2);
    const { insertId: id } = await execute("INSERT INTO tasks (task_no, title, status, priority, created_by, manager_id, location_id, start_date, due_date, requires_evidence) VALUES (?, 'Finished late', 'overdue', 'medium', ?, ?, ?, ?, ?, 0)", [`AH-late-${Date.now()}`, who.hr.id, who.hr.id, dav, day, day]);
    await execute("INSERT INTO task_assignments (task_id, employee_id, assigned_by, status) VALUES (?, ?, ?, 'assigned')", [id, who.other.id, who.hr.id]);
    const state = async () => (await queryOne<{ status: string }>('SELECT status FROM tasks WHERE id = ?', [id]))!.status;
    const act = (key: string, action: string) => who[key].agent.post(`/api/tasks/${id}/action`).send({ action, completionNote: 'Finished as asked' });
    expect((await act('other', 'start')).status).toBe(200);
    expect((await act('other', 'submit')).status).toBe(200);
    await TaskService.markOverdue();
    expect(await state()).toBe('pending_approval');
    expect((await who.asm.agent.get(`/api/tasks/${id}`)).body.isOverdue).toBe(false);
    // One that was marked by the earlier version comes back.
    await execute("UPDATE tasks SET status = 'overdue' WHERE id = ?", [id]);
    await TaskService.markOverdue();
    expect(await state()).toBe('pending_approval');
    expect((await act('asm', 'approve')).status).toBe(200);
    expect(await state()).toBe('completed');
  });

  it('keeps to the own store, the own sections and the own photos', async () => {
    expect((await who.sec1.agent.get('/api/heads-work/all')).status).toBe(403);
    expect((await who.staff.agent.get('/api/heads-work/all')).status).toBe(403);
    expect((await who.asm.agent.get(`/api/heads-work/all?date=${addDays(today(), 1)}`)).status).toBe(400);
    expect((await all('belAsm')).items.filter((i) => i.kind === 'task' && i.id === shared)).toHaveLength(0);
    for (const key of ['dept1', 'dept2']) expect((await all(key)).items.filter((i) => i.kind === 'task' && i.id === shared), key).toHaveLength(1);
    for (const key of ['asm', 'dept1', 'dept2', 'sec2']) expect((await who[key].agent.get(`/api/files/${photo}`)).status, key).toBe(200);
    for (const key of ['belAsm', 'other', 'staff']) expect([403, 404], key).toContain((await who[key].agent.get(`/api/files/${photo}`)).status);
  });

  it('what one head sent counts for the other, by name', async () => {
    expect((await who.sec1.agent.post('/api/department-attendance/submit').send({ date: today(), locationId: dav, sectionId: shirts })).status).toBeLessThan(300);
    const { people } = (await who.asm.agent.get('/api/heads-work')).body as { people: { id: number; team: { submittedAt: string | null; submittedBy: string | null } }[] };
    const of = (key: string) => people.find((p) => p.id === who[key].id)!.team;
    expect(of('sec1')).toMatchObject({ submittedAt: expect.any(String), submittedBy: null });
    expect(of('sec2')).toMatchObject({ submittedAt: expect.any(String), submittedBy: who.sec1.name });
    expect(of('other').submittedAt).toBeNull();
  });

  it('a head sees who shares the section and who heads the department', async () => {
    const unit = async (key: string) => (await who[key].agent.get('/api/store-org/my-section')).body.units[0];
    expect(await unit('sec1')).toMatchObject({ sharedWith: [who.sec2.name], departmentHeads: [who.dept2.name, who.dept1.name].sort() });
    expect(await unit('dept1')).toMatchObject({ sharedWith: [who.dept2.name], departmentHeads: [] });
    expect(await unit('other')).toMatchObject({ sharedWith: [] });
  });
});

describe('end-of-day report of a shared unit', () => {
  const report = async (key: string, sectionId?: number) => {
    const draft = await who[key].agent.post('/api/department-eod/generate').send({ businessDate: today(), locationId: dav, departmentId: dept, ...(sectionId ? { sectionId } : {}) });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    const sent = await who[key].agent.post(`/api/department-eod/${draft.body.id}/submit`).send({ supervisorRemarks: 'All done', exceptionReason: 'Test' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    return Number(draft.body.id);
  };
  const review = (key: string, id: number, status = 'approved') => who[key].agent.post(`/api/department-eod/${id}/review`).send({ status, note: 'Checked' });

  it('goes from the section to the department heads; nobody approves the report of their own unit', async () => {
    const section = await report('sec1', shirts);
    for (const key of ['dept1', 'dept2', 'asm']) expect((await told(key, 'EOD report: %')).length, key).toBe(1);
    expect((await review('sec2', section)).status).toBe(403);
    expect((await review('dept2', section, 'revision_requested')).status).toBe(200);
    for (const key of ['sec1', 'sec2']) expect((await told(key, 'EOD report revision requested%')).length, key).toBe(1);
    const whole = await report('dept1');
    expect((await review('dept2', whole)).status, 'the other head of the department').toBe(403);
    expect((await review('asm', whole)).status).toBe(200);
  });
});
