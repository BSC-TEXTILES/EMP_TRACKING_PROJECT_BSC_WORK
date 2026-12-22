import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { datesInMonth } from '../src/lib/calendar.js';
import { today } from '../src/lib/dates.js';
import { createApp } from '../src/index.js';
import { WeeklyOffService } from '../src/services/WeeklyOffService.js';

/**
 * Advanced attendance: full / morning / afternoon half days, location-specific holidays,
 * server-side filters + pagination, bulk marking, duplicates, concurrency, permissions,
 * monthly sheet totals, exports and payroll integration.
 */

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';

async function loginAs(email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

const loc: Record<'SHI' | 'BEL' | 'DAV', number> = { SHI: 0, BEL: 0, DAV: 0 };
const emp: Record<string, number> = {};
let floorId = 0;
let sectionId = 0;
let month = '';
let d1 = '';
let d2 = '';

beforeAll(async () => {
  for (const code of ['SHI', 'BEL', 'DAV'] as const) {
    const row = await queryOne<{ id: number }>('SELECT id FROM locations WHERE code = ?', [code]);
    expect(row, `location ${code} seeded`).toBeTruthy();
    loc[code] = Number(row!.id);
  }
  // Previous month is entirely in the past; use two Wednesdays without any holiday.
  const now = today();
  const prev = new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)) - 2, 1));
  month = prev.toISOString().slice(0, 7);
  const holidayDates = new Set(
    (await query<{ d: string }>("SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS d FROM holidays WHERE DATE_FORMAT(holiday_date, '%Y-%m') = ?", [month])).map((r) => r.d),
  );
  const weds = datesInMonth(prev.getUTCFullYear(), prev.getUTCMonth() + 1).filter(
    (d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 3 && !holidayDates.has(d),
  );
  [d1, d2] = [weds[0], weds[1]];

  const template = await queryOne<{ password_hash: string }>("SELECT password_hash FROM employees WHERE email = 'renukaradhya@bsctextiles.in'");
  const staffRole = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee'");
  const smRole = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'store_manager'");

  await execute(
    `INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, 'ATT Test Floor', 'ATTF', 90, 1)
     ON DUPLICATE KEY UPDATE is_active = 1`,
    [loc.SHI],
  ).catch(() => undefined);
  floorId = Number((await queryOne<{ id: number }>("SELECT id FROM mall_floors WHERE code = 'ATTF' AND location_id = ?", [loc.SHI]))!.id);
  await execute(
    `INSERT INTO mall_sections (floor_id, location_id, name, code, is_active) VALUES (?, ?, 'ATT MENS', 'ATTM', 1)
     ON DUPLICATE KEY UPDATE is_active = 1`,
    [floorId, loc.SHI],
  ).catch(() => undefined);
  sectionId = Number((await queryOne<{ id: number }>("SELECT id FROM mall_sections WHERE code = 'ATTM' AND floor_id = ?", [floorId]))!.id);

  const fixtures: [string, string, keyof typeof loc, number, boolean][] = [
    ['ATT-SHI-01', 'Attn Full Day', 'SHI', staffRole!.id, true],
    ['ATT-SHI-02', 'Attn Morning Half', 'SHI', staffRole!.id, true],
    ['ATT-SHI-03', 'Attn Afternoon Half', 'SHI', staffRole!.id, true],
    ['ATT-SHI-04', 'Attn Absent Person', 'SHI', staffRole!.id, false],
    ['ATT-BEL-01', 'Attn Belagavi Staff', 'BEL', staffRole!.id, false],
    ['ATT-DAV-01', 'Attn Davanagere Staff', 'DAV', staffRole!.id, false],
    ['ATT-SHI-SM', 'Attn Shivamogga Manager', 'SHI', smRole!.id, false],
  ];
  let i = 0;
  for (const [code, name, l, roleId, inSection] of fixtures) {
    i += 1;
    await execute(
      `INSERT INTO employees (employee_code, full_name, email, mobile, password_hash, role_id, location_id, floor_id, section_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
       ON DUPLICATE KEY UPDATE status = 'active', location_id = VALUES(location_id), floor_id = VALUES(floor_id), section_id = VALUES(section_id), role_id = VALUES(role_id)`,
      [code, name, `${code.toLowerCase()}@attendance.test`, `90000083${String(i).padStart(2, '0')}`, template!.password_hash, roleId, loc[l],
        inSection ? floorId : null, inSection ? sectionId : null],
    );
    emp[code] = Number((await queryOne<{ id: number }>('SELECT id FROM employees WHERE employee_code = ?', [code]))!.id);
  }
});

afterAll(async () => {
  await closePool();
});

describe('Advanced attendance register', () => {
  it('migration 083 passes the non-destructive guard', async () => {
    const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations/083_attendance_types_and_holiday_calendar.sql'), 'utf8');
    expect(() => assertNonDestructive('083_attendance_types_and_holiday_calendar.sql', sql)).not.toThrow();
  });

  it('marks full day, morning half, afternoon half and absent; summary is computed from records', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const save = await admin.post('/api/mall/attendance-register').send({
      date: d1,
      entries: [
        { employeeId: emp['ATT-SHI-01'], status: 'present' },
        { employeeId: emp['ATT-SHI-02'], status: 'half_day', halfDaySession: 'morning' },
        { employeeId: emp['ATT-SHI-03'], status: 'half_day', halfDaySession: 'afternoon' },
        { employeeId: emp['ATT-SHI-04'], status: 'absent' },
      ],
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    expect(save.body.saved).toBe(4);

    const row = await queryOne<{ status: string; half_day_session: string | null }>(
      'SELECT status, half_day_session FROM attendance WHERE employee_id = ? AND work_date = ?',
      [emp['ATT-SHI-02'], d1],
    );
    expect(row).toEqual({ status: 'half_day', half_day_session: 'morning' });

    const reg = await admin.get(`/api/mall/attendance-register?date=${d1}&search=ATT-SHI-0&locationId=${loc.SHI}`);
    expect(reg.status).toBe(200);
    expect(reg.body.total).toBe(4);
    expect(reg.body.summary).toMatchObject({ presentCount: 1, halfDayCount: 2, morningHalfCount: 1, afternoonHalfCount: 1, absentCount: 1, notMarkedCount: 0 });
    expect(reg.body.summary.attendanceUnits).toBe(2); // 1 + 0.5 + 0.5
    const afternoon = reg.body.records.find((r: { employeeId: number }) => r.employeeId === emp['ATT-SHI-03']);
    expect(afternoon).toMatchObject({ status: 'half_day', halfDaySession: 'afternoon', statusLabel: 'Afternoon Half Day' });

    // A half day without the session is rejected
    const bad = await admin.post('/api/mall/attendance-register').send({ date: d1, entries: [{ employeeId: emp['ATT-SHI-01'], status: 'half_day' }] });
    expect(bad.status).toBe(400);
  });

  it('filters by location + floor + section, searches by name and ID, and paginates server-side', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const combo = await admin.get(`/api/mall/attendance-register?date=${d1}&locationId=${loc.SHI}&floorId=${floorId}&sectionId=${sectionId}`);
    expect(combo.status).toBe(200);
    const ids = combo.body.records.map((r: { employeeId: number }) => r.employeeId).sort();
    expect(ids).toEqual([emp['ATT-SHI-01'], emp['ATT-SHI-02'], emp['ATT-SHI-03']].sort());
    expect(combo.body.total).toBe(3);
    expect(combo.body.summary.total).toBe(3);

    const byName = await admin.get(`/api/mall/attendance-register?date=${d1}&search=${encodeURIComponent('Attn Belagavi')}`);
    expect(byName.body.records.map((r: { employeeCode: string }) => r.employeeCode)).toEqual(['ATT-BEL-01']);
    const byCode = await admin.get(`/api/mall/attendance-register?date=${d1}&search=ATT-DAV-01`);
    expect(byCode.body.records.map((r: { employeeCode: string }) => r.employeeCode)).toEqual(['ATT-DAV-01']);

    const bel = await admin.get(`/api/mall/attendance-register?date=${d1}&locationId=${loc.BEL}&pageSize=25`);
    expect(bel.body.records.every((r: { locationCode: string }) => r.locationCode === 'BEL')).toBe(true);
    expect(bel.body.pageSize).toBe(25);

    const statusFiltered = await admin.get(`/api/mall/attendance-register?date=${d1}&search=ATT-SHI-0&attendanceType=morning`);
    expect(statusFiltered.body.records.map((r: { employeeCode: string }) => r.employeeCode)).toEqual(['ATT-SHI-02']);

    const p1 = await admin.get(`/api/mall/attendance-register?date=${d1}&pageSize=25&page=1`);
    const total = p1.body.total as number;
    expect(p1.body.records.length).toBe(Math.min(25, total));
    if (total > 25) {
      const p2 = await admin.get(`/api/mall/attendance-register?date=${d1}&pageSize=25&page=2`);
      expect(p2.body.records[0].sl).toBe(26);
      const overlap = p2.body.records.filter((r: { employeeId: number }) => p1.body.records.some((x: { employeeId: number }) => x.employeeId === r.employeeId));
      expect(overlap).toEqual([]);
    }
  });

  it('a SHI-only government holiday does not affect BEL or DAV and needs an override to mark work', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const created = await admin.post('/api/mall/holidays').send({ name: 'Shivamogga Local Holiday', date: d2, type: 'government', description: 'Test', locationIds: [loc.SHI] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const dup = await admin.post('/api/mall/holidays').send({ name: 'Shivamogga Local Holiday', date: d2, type: 'government', locationIds: [loc.SHI] });
    expect(dup.status).toBe(409);

    const reg = await admin.get(`/api/mall/attendance-register?date=${d2}&search=Attn`);
    const byCode = Object.fromEntries(reg.body.records.map((r: { employeeCode: string }) => [r.employeeCode, r]));
    expect(byCode['ATT-SHI-01']).toMatchObject({ status: 'holiday', dayType: 'government_holiday', holidayName: 'Shivamogga Local Holiday' });
    expect(byCode['ATT-BEL-01']).toMatchObject({ status: 'not_marked', dayType: 'working' });
    expect(byCode['ATT-DAV-01']).toMatchObject({ status: 'not_marked', dayType: 'working' });

    // Leave/weekly-off calendar logic used across HRMS agrees
    expect((await WeeklyOffService.employeeHolidays(emp['ATT-SHI-01'], d2, d2)).has(d2)).toBe(true);
    expect((await WeeklyOffService.employeeHolidays(emp['ATT-BEL-01'], d2, d2)).has(d2)).toBe(false);

    const blocked = await admin.post('/api/mall/attendance-register').send({ date: d2, entries: [{ employeeId: emp['ATT-SHI-01'], status: 'present' }] });
    expect(blocked.status).toBe(409);
    expect(blocked.body.details?.holiday).toBe(true);

    const belOk = await admin.post('/api/mall/attendance-register').send({ date: d2, entries: [{ employeeId: emp['ATT-BEL-01'], status: 'present' }] });
    expect(belOk.status).toBe(200);

    const overridden = await admin.post('/api/mall/attendance-register').send({
      date: d2,
      entries: [{ employeeId: emp['ATT-SHI-01'], status: 'present' }],
      override: { reason: 'Store opened for festival sale' },
    });
    expect(overridden.status).toBe(200);
    const log = await queryOne<{ is_override: number; reason: string }>(
      'SELECT is_override, reason FROM attendance_change_log WHERE employee_id = ? AND work_date = ? ORDER BY id DESC LIMIT 1',
      [emp['ATT-SHI-01'], d2],
    );
    expect(log).toEqual({ is_override: 1, reason: 'Store opened for festival sale' });

    const list = await admin.get(`/api/mall/holidays?from=${month}-01&to=${d2}&locationId=${loc.BEL}`);
    expect(list.body.holidays.some((h: { name: string }) => h.name === 'Shivamogga Local Holiday')).toBe(false);
  });

  it('enforces location permissions for a Shivamogga store manager', async () => {
    const sm = await loginAs('att-shi-sm@attendance.test');
    const own = await sm.get(`/api/mall/attendance-register?date=${d1}&search=Attn&pageSize=100`);
    expect(own.status).toBe(200);
    expect(own.body.records.length).toBeGreaterThan(0);
    expect(own.body.records.every((r: { locationCode: string }) => r.locationCode === 'SHI')).toBe(true);

    expect((await sm.get(`/api/mall/attendance-register?date=${d1}&locationId=${loc.BEL}`)).status).toBe(403);
    const save = await sm.post('/api/mall/attendance-register').send({ date: d1, entries: [{ employeeId: emp['ATT-BEL-01'], status: 'absent' }] });
    expect(save.status).toBe(403);
    expect((await sm.get(`/api/mall/attendance/monthly?month=${month}&locationId=${loc.DAV}`)).status).toBe(403);

    const filters = await sm.get('/api/mall/attendance-register/filters');
    expect(filters.body.locations.map((l: { code: string }) => l.code)).toEqual(['SHI']);

    const holiday = await sm.post('/api/mall/holidays').send({ name: 'Not allowed', date: d1, type: 'government', locationIds: null });
    expect(holiday.status).toBe(403);

    const staff = await loginAs('att-bel-01@attendance.test');
    expect((await staff.post('/api/mall/attendance-register').send({ date: d1, entries: [{ employeeId: emp['ATT-BEL-01'], status: 'present' }] })).status).toBe(403);
  });

  it('handles bulk marking, duplicate submissions and concurrent updates without duplicate rows', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const bulkDate = d1;
    const entries = [emp['ATT-BEL-01'], emp['ATT-DAV-01']].map((id) => ({ employeeId: id, status: 'on_duty' }));
    const first = await admin.post('/api/mall/attendance-register').send({ date: bulkDate, entries, source: 'bulk' });
    expect(first.body.saved).toBe(2);
    const again = await admin.post('/api/mall/attendance-register').send({ date: bulkDate, entries, source: 'bulk' });
    expect(again.body).toMatchObject({ saved: 0, unchanged: 2 });
    const rows = await query('SELECT id FROM attendance WHERE employee_id = ? AND work_date = ?', [emp['ATT-BEL-01'], bulkDate]);
    expect(rows.length).toBe(1);

    // Optimistic concurrency: a stale expectedMarkedAt is reported as a conflict, not overwritten
    const reg = await admin.get(`/api/mall/attendance-register?date=${bulkDate}&search=ATT-DAV-01`);
    const markedAt = reg.body.records[0].markedAt as string;
    await admin.post('/api/mall/attendance-register').send({ date: bulkDate, entries: [{ employeeId: emp['ATT-DAV-01'], status: 'absent' }] });
    const stale = await admin.post('/api/mall/attendance-register').send({
      date: bulkDate,
      entries: [{ employeeId: emp['ATT-DAV-01'], status: 'on_leave', expectedMarkedAt: markedAt }],
    });
    expect(stale.status).toBe(200);
    expect(stale.body.conflicts.map((c: { employeeId: number }) => c.employeeId)).toEqual([emp['ATT-DAV-01']]);
    const still = await queryOne<{ status: string }>('SELECT status FROM attendance WHERE employee_id = ? AND work_date = ?', [emp['ATT-DAV-01'], bulkDate]);
    expect(still?.status).toBe('absent');

    // Truly concurrent saves for the same employee serialise: one row, every change logged
    const results = await Promise.all(
      ['present', 'absent', 'on_leave'].map((status) =>
        admin.post('/api/mall/attendance-register').send({ date: bulkDate, entries: [{ employeeId: emp['ATT-BEL-01'], status }] }),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    const after = await query('SELECT id FROM attendance WHERE employee_id = ? AND work_date = ?', [emp['ATT-BEL-01'], bulkDate]);
    expect(after.length).toBe(1);

    // restore BEL to on duty for the monthly assertions below
    await admin.post('/api/mall/attendance-register').send({ date: bulkDate, entries: [{ employeeId: emp['ATT-BEL-01'], status: 'on_duty' }] });
  });

  it('monthly sheet totals count half days as 0.5 and holidays are not absences', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const res = await admin.get(`/api/mall/attendance/monthly?month=${month}&search=Attn&pageSize=25`);
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.body.rows.map((r: { employeeCode: string }) => [r.employeeCode, r]));
    const d1Day = Number(d1.slice(8));
    const d2Day = Number(d2.slice(8));

    expect(by['ATT-SHI-02'].days[d1Day].code).toBe('MH');
    expect(by['ATT-SHI-03'].days[d1Day].code).toBe('AH');
    expect(by['ATT-SHI-02'].totals.attendedDays).toBe(0.5);
    expect(by['ATT-SHI-03'].totals.attendedDays).toBe(0.5);
    expect(by['ATT-SHI-04'].totals.absent).toBe(1);
    // SHI holiday: GH on d2 for unmarked SHI staff, excluded from working days, not absent
    expect(by['ATT-SHI-02'].days[d2Day]).toMatchObject({ code: 'GH', auto: true });
    expect(by['ATT-BEL-01'].days[d2Day].code).toBe('P');
    expect(by['ATT-SHI-02'].totals.workingDays).toBe(by['ATT-BEL-01'].totals.workingDays - 1);
    expect(by['ATT-SHI-01'].totals.present).toBe(2); // d1 + overridden holiday

    const xlsx = await admin.get(`/api/mall/attendance/monthly/export?month=${month}&search=Attn&format=xlsx`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(xlsx.status).toBe(200);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const pdf = await admin.get(`/api/mall/attendance/monthly/export?month=${month}&search=Attn&format=pdf`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('payroll deducts recorded absences and unpaid half days, never holidays', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    for (const code of ['ATT-SHI-01', 'ATT-SHI-02', 'ATT-SHI-04']) {
      await execute(
        `INSERT INTO employee_salaries (employee_id, basic_salary, gross_salary, total_deductions, net_salary)
         VALUES (?, 15500, 31000, 0, 31000)
         ON DUPLICATE KEY UPDATE gross_salary = 31000, total_deductions = 0, net_salary = 31000`,
        [emp[code]],
      );
    }
    const [y, m] = month.split('-').map(Number);
    const gen = await admin.post('/api/hr/payroll/generate').send({ month: m, year: y, locationId: loc.SHI });
    expect(gen.status, JSON.stringify(gen.body)).toBe(200);
    const days = datesInMonth(y, m).length;
    const payable = async (code: string) =>
      Number((await queryOne<{ payable_days: number }>('SELECT payable_days FROM payroll_records WHERE employee_id = ? AND month = ? AND year = ?', [emp[code], m, y]))!.payable_days);
    expect(await payable('ATT-SHI-01')).toBe(days); // present + worked holiday: full pay
    expect(await payable('ATT-SHI-02')).toBe(days - 0.5); // morning half day only
    expect(await payable('ATT-SHI-04')).toBe(days - 1); // one absence

    // A processed record is never rewritten by regeneration
    const rec = await queryOne<{ id: number }>('SELECT id FROM payroll_records WHERE employee_id = ? AND month = ? AND year = ?', [emp['ATT-SHI-04'], m, y]);
    await execute("UPDATE payroll_records SET payment_status = 'processed' WHERE id = ?", [rec!.id]);
    await admin.post('/api/mall/attendance-register').send({ date: d1, entries: [{ employeeId: emp['ATT-SHI-04'], status: 'present' }] });
    await admin.post('/api/hr/payroll/generate').send({ month: m, year: y, locationId: loc.SHI });
    expect(await payable('ATT-SHI-04')).toBe(days - 1);
  });
});
