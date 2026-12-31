import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { FollowUpService } from '../src/services/FollowUpService.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const day = today();
const HOUR = 3_600_000;
let dav: number;
let unit: Unit;
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
const told = (id: number, title = '%') => query<{ title: string; body: string }>(
  'SELECT n.title, n.body FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE ? ORDER BY n.id', [id, title]);
const leaveFor = async (person: Person, manager: number, hr: number) => (await execute(
  `INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, days, reason, status, manager_id, hr_approver_id, request_location_id)
   SELECT ?, id, DATE_ADD(?, INTERVAL 20 DAY), DATE_ADD(?, INTERVAL 20 DAY), 1, 'Family function', 'pending_both', ?, ?, ? FROM leave_types WHERE code = 'LWP' LIMIT 1`,
  [person.id, day, day, manager, hr, dav])).insertId;
const later = (hours: number) => new Date(Date.now() + hours * HOUR);

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  unit = await sectionOf(dav, 'Saree');
  // A section of its own: other test files leave attendance in the first one.
  unit = { ...unit, id: (await execute("INSERT INTO mall_sections (location_id, floor_id, department_id, name, code) VALUES (?, ?, ?, 'Follow up', 'T-FOLLOWUP')", [dav, unit.floor_id, unit.department_id])).insertId };
  const place = { location: dav, department: unit.department_id, section: unit.id };
  for (const key of ['a', 'b', 'c']) who[key] = await addEmployee('employee', place);
  who.asm = await addEmployee('assistant_store_manager', { location: dav });
  who.sm = await addEmployee('store_manager', { location: dav });
  who.hr = await addEmployee('hr_manager', { location: dav });
  who.other = await addEmployee('store_manager', { location: await storeId('SHI') });
  who.head = await addEmployee('section_supervisor', place).catch(() => addEmployee('employee', place));
  await makeHead(who.head.id, dav, { section: unit.id });
  await execute('UPDATE employees SET manager_id = ? WHERE id IN (?)', [who.head.id, [who.a.id, who.b.id, who.c.id]]);
  await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [who.asm.id, who.head.id]);
  await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [who.sm.id, who.asm.id]);
  // Nobody has a day off today.
  await execute('UPDATE employees SET weekly_off_day = MOD(DAYOFWEEK(?), 7)', [day]);
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  for (const key of ['asm', 'sm', 'hr', 'head', 'other']) as[key] = await signIn(app, who[key].email);
});
afterAll(async () => {
  await execute('UPDATE employees SET weekly_off_day = 0');
  await closePool();
});

describe('evening reminder', () => {
  it('says what is still open, only once, and in Kannada for who chose it', async () => {
    const mine = (await FollowUpService.openWork(day)).find((u) => u.headId === who.head.id)!;
    expect(mine.notMarked).toBeGreaterThanOrEqual(4);
    expect(mine).toMatchObject({ notChecked: 0, report: true });
    await FollowUpService.remindHeads(day);
    await FollowUpService.remindHeads(day);
    const [message, ...more] = await told(who.head.id, 'Before you go home');
    expect(more).toHaveLength(0);
    expect(message.body).toContain('attendance of');
    expect(message.body).toContain('end-of-day report');

    await as.head.post('/api/me/language').send({ language: 'kn' }).expect(200);
    await execute("UPDATE notifications SET dedupe_key = CONCAT('old-', id) WHERE dedupe_key = ?", [`evening:${day}:${who.head.id}`]);
    await FollowUpService.remindHeads(day);
    expect(await told(who.head.id, 'ಮನೆಗೆ%')).toHaveLength(1);
  });

  it('tells the managers of the store, not of another one', async () => {
    await FollowUpService.tellManagers(day);
    for (const key of ['asm', 'sm']) expect((await told(who[key].id, '%not finished today'))).toHaveLength(1);
    const other = await told(who.other.id, '%not finished today');
    expect(other.every((n) => !n.body.includes(who.head.name))).toBe(true);
  });

  it('is quiet about a department that finished or does not work that day', async () => {
    const holiday = await execute("INSERT INTO holidays (holiday_date, name, holiday_type, location_id) VALUES (?, 'Test closing', 'company', ?)", [day, dav]);
    expect((await FollowUpService.openWork(day)).some((u) => u.headId === who.head.id)).toBe(false);
    await execute('DELETE FROM holidays WHERE id = ?', [holiday.insertId]);

    const team = await query<{ id: number }>("SELECT id FROM employees WHERE section_id = ? AND status = 'active'", [unit.id]);
    for (const e of team) await execute("INSERT IGNORE INTO attendance (employee_id, work_date, status) VALUES (?, ?, 'present')", [e.id, day]);
    const open = (await FollowUpService.openWork(day)).find((u) => u.headId === who.head.id)!;
    expect(open).toMatchObject({ notMarked: 0, notChecked: team.length, report: true });
  });
});

describe('approvals', () => {
  it('needs a sign-in, and shows each person only what they may decide', async () => {
    const { default: request } = await import('supertest');
    expect((await request(app).get('/api/approvals')).status).toBe(401);
    const id = await leaveFor(who.a, who.head.id, who.hr.id);
    const has = async (agent: Agent) => (await agent.get('/api/approvals')).body.items.some((i: { kind: string; id: number }) => i.kind === 'leave' && i.id === id);
    expect(await has(as.head)).toBe(true);
    expect(await has(as.sm)).toBe(true);
    expect(await has(as.hr)).toBe(true);
    expect(await has(as.other)).toBe(false);
    expect((await as.other.post(`/api/approvals/leave/${id}`).send({ approve: true })).status).toBe(409);
    expect((await as.head.post(`/api/approvals/leave/${id}`).send({ approve: false })).status).toBe(400);

    expect((await as.head.post(`/api/approvals/leave/${id}`).send({ approve: true })).body).toEqual({ done: false });
    expect(await has(as.head)).toBe(false);
    expect((await as.hr.post(`/api/approvals/leave/${id}`).send({ approve: true })).body).toEqual({ done: true });
    expect((await queryOne<{ status: string }>('SELECT status FROM leave_requests WHERE id = ?', [id]))!.status).toBe('approved');
  });

  it('lets the Super Admin finish a leave with one answer', async () => {
    const id = await leaveFor(who.b, who.head.id, who.hr.id);
    expect((await as.admin.post(`/api/approvals/leave/${id}`).send({ approve: true })).body).toEqual({ done: true });
  });

  it('holds shift changes, resignations and corrections too', async () => {
    const shift = (await as.head.post('/api/shift-changes').send({ employeeId: who.b.id, toShift: 'FEM2' })).body.id;
    const unitId = (await queryOne<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ?', [who.head.id]))!.id;
    const resign = (await as.head.post('/api/employee-requests/resignation').send({ unitId, employeeId: who.c.id, lastDay: day, reason: 'Moves away' })).body.id;
    const correction = (await as.head.post('/api/department-attendance/corrections').send({ employeeId: who.a.id, workDate: day, requestedStatus: 'half_day', reason: 'Left at noon' })).body.id;
    expect(await told(who.sm.id, `Attendance correction to approve: ${who.a.name}`)).toHaveLength(1);
    const items: { kind: string; id: number; resignation: boolean }[] = (await as.sm.get('/api/approvals')).body.items;
    expect(items.find((i) => i.kind === 'employee' && i.id === resign)?.resignation).toBe(true);
    for (const [kind, id] of [['shift', shift], ['correction', correction]] as const) {
      expect(items.some((i) => i.kind === kind && i.id === id)).toBe(true);
      expect((await as.sm.post(`/api/approvals/${kind}/${id}`).send({ approve: true })).status).toBe(200);
      expect((await as.sm.post(`/api/approvals/${kind}/${id}`).send({ approve: true })).status).toBe(409);
    }
    expect((await as.sm.post(`/api/approvals/employee/${resign}`).send({ approve: false, note: 'They stay' })).status).toBe(200);
    expect((await as.sm.post('/api/approvals/other/1').send({ approve: true })).status).toBe(400);
  });
});

describe('escalation', () => {
  it('goes one role up for every day without an answer, and stops when it is decided', async () => {
    const id = await leaveFor(who.a, who.head.id, who.hr.id);
    const steps = () => query<{ sent_to: string }>("SELECT sent_to FROM request_escalations WHERE kind = 'leave_manager' AND request_id = ? ORDER BY step", [id]);
    await FollowUpService.escalate(later(20));
    expect(await steps()).toHaveLength(0);
    await FollowUpService.escalate(later(25));
    await FollowUpService.escalate(later(26));
    expect(await steps()).toHaveLength(1);
    expect((await told(who.asm.id, '%nobody answered%')).at(-1)!.body).toContain(who.a.name);
    expect((await told(who.sm.id, '%nobody answered%')).some((n) => n.body.includes(who.a.name))).toBe(false);
    await FollowUpService.escalate(later(50));
    expect(await steps()).toHaveLength(2);
    expect((await told(who.sm.id, '%nobody answered%')).at(-1)!.body).toContain(who.a.name);
    const seen = (await as.sm.get('/api/approvals')).body.items.find((i: { id: number; kind: string }) => i.kind === 'leave' && i.id === id);
    expect(seen.sentTo).toBeTruthy();
    expect((await as.asm.post(`/api/approvals/leave/${id}`).send({ approve: false, note: 'Too many away' })).status).toBe(200);
    await FollowUpService.escalate(later(80));
    expect(await steps()).toHaveLength(2);
  });

  it('leaves very old requests alone', async () => {
    const id = await leaveFor(who.b, who.head.id, who.hr.id);
    await execute('UPDATE leave_requests SET created_at = DATE_SUB(NOW(3), INTERVAL 60 DAY) WHERE id = ?', [id]);
    await FollowUpService.escalate();
    expect(await query("SELECT id FROM request_escalations WHERE kind = 'leave_manager' AND request_id = ?", [id])).toHaveLength(0);
  });
});
