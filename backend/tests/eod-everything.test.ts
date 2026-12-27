import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const day = today();
let dav: number;
let unit: Unit;
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
let admin: Agent;
let sm: Agent;
type Team = Record<string, number> & { departmentName: string; people: { id: number; mark: string }[]; reports: { section: string | null; remarks: string }[]; eodStatus: string };

const eod = async (agent: Agent) => {
  const res = await agent.get(`/api/consolidated-eod/dashboard?date=${day}&locationId=${dav}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { storeSummary: Record<string, number>; departments: Team[]; otherStaff: Team[] };
};
const mark = (id: number, status: string, session = 1) =>
  execute('INSERT INTO attendance (employee_id, work_date, session_number, status) VALUES (?, ?, ?, ?)', [id, day, session, status]);

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  unit = await sectionOf(dav, 'Saree');
  const place = { location: dav, department: unit.department_id, section: unit.id };
  for (const key of ['late', 'half', 'absent', 'leave', 'off', 'none']) who[key] = await addEmployee('employee', place);
  who.loose = await addEmployee('employee', { location: dav });
  who.sm = await addEmployee('store_manager', { location: dav });
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  sm = await signIn(app, who.sm.email);
});
afterAll(async () => { await closePool(); });

describe('end of day shows everything', () => {
  it('counts every employee once, names them, and includes people without a department', async () => {
    const before = await eod(admin);
    await mark(who.late.id, 'late');
    await mark(who.late.id, 'late', 2);
    await mark(who.half.id, 'half_day');
    await mark(who.absent.id, 'absent');
    await mark(who.leave.id, 'on_leave');
    await mark(who.off.id, 'weekly_off');
    await mark(who.loose.id, 'absent');
    for (const agent of [admin, sm]) {
      const after = await eod(agent);
      const change = (key: string) => after.storeSummary[key] - before.storeSummary[key];
      expect(['totalAssignedEmployees', 'totalPresent', 'totalHalf', 'totalAbsent', 'totalLeave', 'totalOff', 'totalNotMarked'].map(change)).toEqual([0, 1, 1, 2, 1, 1, -6]);
      const s = after.storeSummary;
      expect(s.totalPresent + s.totalHalf + s.totalAbsent + s.totalLeave + s.totalOff + s.totalNotMarked).toBe(s.totalAssignedEmployees);

      const row = after.departments.find((d) => d.departmentId === unit.department_id)!;
      expect(row.people).toHaveLength(row.totalStaff);
      const marks = Object.fromEntries(row.people.map((p) => [p.id, p.mark]));
      expect(['late', 'half', 'absent', 'leave', 'off', 'none'].map((k) => marks[who[k].id])).toEqual(['present', 'half', 'absent', 'leave', 'off', 'notMarked']);
      expect(after.otherStaff.flatMap((t) => t.people).find((p) => p.id === who.loose.id)?.mark).toBe('absent');
    }
    const register = await admin.get(`/api/mall/attendance-register?date=${day}&locationId=${dav}`);
    expect((await eod(admin)).storeSummary.totalAssignedEmployees).toBe(register.body.summary.total);
  });

  it('the department report agrees with it, and section reports stay beside the main one', async () => {
    for (const [section, remarks] of [[null, 'Whole floor fine'], [unit.id, 'Section short of staff']] as const) {
      const made = await admin.post('/api/department-eod/generate').send({ businessDate: day, locationId: dav, departmentId: unit.department_id, sectionId: section, supervisorRemarks: remarks });
      expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    }
    const row = (await eod(admin)).departments.find((d) => d.departmentId === unit.department_id)!;
    expect(row.reports.map((r) => r.remarks)).toEqual(['Whole floor fine', 'Section short of staff']);
    expect(row.reports[0].section).toBeNull();

    const drill = await sm.get(`/api/consolidated-eod/department/${unit.department_id}?date=${day}`);
    expect(drill.status).toBe(200);
    expect(drill.body.reports).toHaveLength(2);
    expect(drill.body.live.attendance).toMatchObject({ totalStaff: row.totalStaff, present: row.present, halfDay: row.half, absent: row.absent, leave: row.leave, weeklyOff: row.off, notMarked: row.notMarked });
    expect(Array.isArray(drill.body.live.tasks.items)).toBe(true);
    expect(drill.body.live.attendance.away.map((p: { mark: string }) => p.mark)).not.toContain('present');
    expect(drill.body.live.attendance.away).toHaveLength(row.totalStaff - row.present);
    const pdf = await admin.get(`/api/department-eod/${drill.body.reports[0].id}/pdf`);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    expect((await admin.get(`/api/consolidated-eod/pdf?date=${day}`)).body.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('the removed pages no longer answer', async () => {
    expect((await admin.get('/api/id-cards')).status).toBe(404);
    expect((await admin.get('/api/me/store-comparison')).status).toBe(404);
  });
});
