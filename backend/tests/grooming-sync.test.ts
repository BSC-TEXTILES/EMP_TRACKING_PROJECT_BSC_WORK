import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { datesInMonth } from '../src/lib/calendar.js';
import { today } from '../src/lib/dates.js';
import { createApp } from '../src/index.js';

/**
 * Shop Daily Checklist → Attendance grooming sync, women-only Hair Tied,
 * shop-wise Not Marked, location isolation, persistence and bulk attendance.
 * (Mandatory workflows A–F of the mall management spec.)
 */

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
const ADMIN = 'renukaradhya@bsctextiles.in';

async function loginAs(email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

const loc: Record<'SHI' | 'BEL' | 'DAV', number> = { SHI: 0, BEL: 0, DAV: 0 };
const emp: Record<string, number> = {};
let day = '';

type Item = { key: string; status: string };
type Row = { employeeId: number; status: string; groomingItems: Item[]; groomingCompliance: { label: string; checked: number; applicable: number; pending: number } };

async function registerRow(agent: request.Agent, code: string, locationId: number, date = day): Promise<Row> {
  const res = await agent.get(`/api/mall/attendance-register?date=${date}&locationId=${locationId}&search=${code}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const row = res.body.records.find((r: Row) => r.employeeId === emp[code]);
  expect(row, `${code} in register`).toBeTruthy();
  return row;
}

const statusOf = (row: Row, key: string) => row.groomingItems.find((i) => i.key === key)?.status;

beforeAll(async () => {
  for (const code of ['SHI', 'BEL', 'DAV'] as const) {
    const row = await queryOne<{ id: number }>('SELECT id FROM locations WHERE code = ?', [code]);
    expect(row, `location ${code} seeded`).toBeTruthy();
    loc[code] = Number(row!.id);
  }
  // A past working day (Wednesday, no holiday) two months back, so no other test touches it.
  const now = today();
  const prev = new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)) - 3, 1));
  const month = prev.toISOString().slice(0, 7);
  const holidayDates = new Set(
    (await query<{ d: string }>("SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS d FROM holidays WHERE DATE_FORMAT(holiday_date, '%Y-%m') = ?", [month])).map((r) => r.d),
  );
  day = datesInMonth(prev.getUTCFullYear(), prev.getUTCMonth() + 1).filter(
    (d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 3 && !holidayDates.has(d),
  )[0];

  const template = await queryOne<{ password_hash: string }>('SELECT password_hash FROM employees WHERE email = ?', [ADMIN]);
  const staffRole = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee'");
  const smRole = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'store_manager'");

  const fixtures: [string, string, keyof typeof loc, number, 'male' | 'female' | null][] = [
    ['GRM-DAV-F1', 'Grm Dav Woman', 'DAV', staffRole!.id, 'female'],
    ['GRM-DAV-M1', 'Grm Dav Man', 'DAV', staffRole!.id, 'male'],
    ['GRM-DAV-X1', 'Grm Dav Nogender', 'DAV', staffRole!.id, null],
    ['GRM-BEL-F1', 'Grm Bel Woman', 'BEL', staffRole!.id, 'female'],
    ['GRM-BEL-M1', 'Grm Bel Man', 'BEL', staffRole!.id, 'male'],
    ['GRM-BEL-M2', 'Grm Bel Second', 'BEL', staffRole!.id, 'male'],
    ['GRM-SHI-M1', 'Grm Shi Man', 'SHI', staffRole!.id, 'male'],
    ['GRM-DAV-SM', 'Grm Dav Manager', 'DAV', smRole!.id, 'male'],
  ];
  let i = 0;
  for (const [code, name, l, roleId, gender] of fixtures) {
    i += 1;
    await execute(
      `INSERT INTO employees (employee_code, full_name, gender, email, mobile, password_hash, role_id, location_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
       ON DUPLICATE KEY UPDATE status = 'active', gender = VALUES(gender), location_id = VALUES(location_id), role_id = VALUES(role_id)`,
      [code, name, gender, `${code.toLowerCase()}@grooming.test`, `90000085${String(i).padStart(2, '0')}`, template!.password_hash, roleId, loc[l]],
    );
    emp[code] = Number((await queryOne<{ id: number }>('SELECT id FROM employees WHERE employee_code = ?', [code]))!.id);
  }
});

afterAll(async () => {
  await closePool();
});

describe('Grooming checklist sync and shop-wise attendance', () => {
  it('migration 085 passes the non-destructive guard', async () => {
    const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations/085_grooming_sync_location_source.sql'), 'utf8');
    expect(() => assertNonDestructive('085_grooming_sync_location_source.sql', sql)).not.toThrow();
  });

  it('A: checking Shoes in the DAV Daily Checklist marks it Checked in Attendance, and it survives a reload', async () => {
    const admin = await loginAs(ADMIN);
    const roster = await admin.get(`/api/mall/grooming?locationId=${loc.DAV}&date=${day}&search=GRM-DAV-M1`);
    expect(roster.status, JSON.stringify(roster.body)).toBe(200);
    expect(roster.body.employees).toHaveLength(1);
    expect(roster.body.employees[0].items.every((i: Item) => i.status === 'pending')).toBe(true);

    const save = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-DAV-M1'], locationId: loc.DAV, date: day, itemKey: 'shoes', status: 'completed' });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    expect(save.body.changed).toBe(true);
    expect(save.body.compliance).toMatchObject({ checked: 1, applicable: 4, label: '1/4 Pending' });

    // Attendance register (a fresh request = a page refresh) shows the same item as checked.
    const row = await registerRow(admin, 'GRM-DAV-M1', loc.DAV);
    expect(statusOf(row, 'shoes')).toBe('completed');
    expect(statusOf(row, 'no_phone')).toBe('pending');
    expect(row.groomingCompliance.label).toBe('1/4 Pending');

    const stored = await queryOne<{ location_id: number; source: string; checked_by: number }>(
      "SELECT location_id, source, checked_by FROM employee_grooming_checklists WHERE employee_id = ? AND work_date = ? AND item_key = 'shoes'",
      [emp['GRM-DAV-M1'], day],
    );
    expect(stored).toMatchObject({ location_id: loc.DAV, source: 'daily_checklist' });
    expect(stored!.checked_by).toBeTruthy();
  });

  it('the same action twice is idempotent: one row, one audit entry', async () => {
    const admin = await loginAs(ADMIN);
    const body = { employeeId: emp['GRM-DAV-M1'], locationId: loc.DAV, date: day, itemKey: 'decent_dress', status: 'completed' };
    expect((await admin.put('/api/mall/grooming/item').send(body)).body.changed).toBe(true);
    const again = await admin.put('/api/mall/grooming/item').send(body);
    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);
    const rows = await query("SELECT id FROM employee_grooming_checklists WHERE employee_id = ? AND work_date = ? AND item_key = 'decent_dress'", [emp['GRM-DAV-M1'], day]);
    expect(rows).toHaveLength(1);
    const logs = await query(
      "SELECT id FROM attendance_change_log WHERE employee_id = ? AND work_date = ? AND change_source = 'grooming' AND new_grooming_json LIKE '%decent_dress%'",
      [emp['GRM-DAV-M1'], day],
    );
    expect(logs).toHaveLength(1);
  });

  it('B: Hair Tied shows and counts for women only; men never see it or have it pending', async () => {
    const admin = await loginAs(ADMIN);
    const woman = await registerRow(admin, 'GRM-DAV-F1', loc.DAV);
    expect(woman.groomingItems.map((i) => i.key)).toEqual(['hair_tied', 'shoes', 'decent_dress', 'no_phone', 'no_chocolate']);
    expect(woman.groomingCompliance.label).toBe('0/5 Pending');

    const tick = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-DAV-F1'], locationId: loc.DAV, date: day, itemKey: 'hair_tied', status: 'completed' });
    expect(tick.status, JSON.stringify(tick.body)).toBe(200);
    expect(tick.body.compliance.label).toBe('1/5 Pending');

    const man = await registerRow(admin, 'GRM-DAV-M1', loc.DAV);
    expect(man.groomingItems.map((i) => i.key)).not.toContain('hair_tied');
    expect(man.groomingCompliance.applicable).toBe(4);

    const refused = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-DAV-M1'], locationId: loc.DAV, date: day, itemKey: 'hair_tied', status: 'completed' });
    expect(refused.status).toBe(400);
    // Also refused from the Attendance register side.
    const refused2 = await admin.post('/api/mall/attendance-register/grooming-toggle').send({ employeeId: emp['GRM-DAV-M1'], date: day, itemKey: 'hair_tied', status: 'completed' });
    expect(refused2.status).toBe(400);

    // Gender not recorded: no gendered items, flagged for correction, Hair Tied refused.
    const x = await admin.get(`/api/mall/grooming?locationId=${loc.DAV}&date=${day}&search=GRM-DAV-X1`);
    expect(x.body.employees[0].genderMissing).toBe(true);
    expect(x.body.employees[0].items.map((i: Item) => i.key)).not.toContain('hair_tied');
    const xr = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-DAV-X1'], locationId: loc.DAV, date: day, itemKey: 'hair_tied', status: 'completed' });
    expect(xr.status).toBe(400);
    expect(xr.body.error?.message ?? xr.body.message ?? JSON.stringify(xr.body)).toMatch(/gender/i);
  });

  it('compliance: all four checked is 4/4 Compliant; N/A leaves the denominator', async () => {
    const admin = await loginAs(ADMIN);
    for (const itemKey of ['shoes', 'decent_dress', 'no_phone', 'no_chocolate']) {
      const r = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-DAV-M1'], locationId: loc.DAV, date: day, itemKey, status: 'completed' });
      expect(r.status).toBe(200);
    }
    expect((await registerRow(admin, 'GRM-DAV-M1', loc.DAV)).groomingCompliance.label).toBe('4/4 Compliant');

    const na = await admin.post('/api/mall/attendance-register/grooming-toggle').send({ employeeId: emp['GRM-DAV-F1'], date: day, itemKey: 'no_chocolate', status: 'not_applicable' });
    expect(na.status, JSON.stringify(na.body)).toBe(200);
    expect(na.body.compliance).toMatchObject({ checked: 1, applicable: 4, notApplicable: 1 });
    // The Attendance edit shows up in the shop checklist too.
    const shop = await admin.get(`/api/mall/grooming?locationId=${loc.DAV}&date=${day}&search=GRM-DAV-F1`);
    expect(shop.body.employees[0].items.find((i: Item) => i.key === 'no_chocolate').status).toBe('not_applicable');
  });

  it('C: BEL attendance shows Not Marked until saved, then moves the employee to Present', async () => {
    const admin = await loginAs(ADMIN);
    const before = await admin.get(`/api/mall/attendance-register?date=${day}&locationId=${loc.BEL}&search=GRM-BEL&status=not_marked`);
    expect(before.status).toBe(200);
    const ids = before.body.records.map((r: Row) => r.employeeId);
    expect(ids).toEqual(expect.arrayContaining([emp['GRM-BEL-F1'], emp['GRM-BEL-M1'], emp['GRM-BEL-M2']]));
    expect(before.body.records.every((r: Row) => r.status === 'not_marked')).toBe(true);
    const notMarkedBefore = before.body.summary.notMarkedCount;
    const presentBefore = before.body.summary.presentCount;

    const save = await admin.post('/api/mall/attendance-register').send({ date: day, entries: [{ employeeId: emp['GRM-BEL-M1'], status: 'present' }] });
    expect(save.status, JSON.stringify(save.body)).toBe(200);

    const after = await admin.get(`/api/mall/attendance-register?date=${day}&locationId=${loc.BEL}&search=GRM-BEL&status=not_marked`);
    expect(after.body.records.map((r: Row) => r.employeeId)).not.toContain(emp['GRM-BEL-M1']);
    expect(after.body.summary.notMarkedCount).toBe(notMarkedBefore - 1);
    expect(after.body.summary.presentCount).toBe(presentBefore + 1);
    const present = await admin.get(`/api/mall/attendance-register?date=${day}&locationId=${loc.BEL}&search=GRM-BEL&status=present`);
    expect(present.body.records.map((r: Row) => r.employeeId)).toContain(emp['GRM-BEL-M1']);
  });

  it('D: a DAV update never touches BEL or SHI, and shops are permission-scoped', async () => {
    const admin = await loginAs(ADMIN);
    const others = () => query(
      'SELECT employee_id, item_key, status FROM employee_grooming_checklists WHERE work_date = ? AND location_id IN (?, ?) ORDER BY employee_id, item_key',
      [day, loc.BEL, loc.SHI],
    );
    const before = await others();
    const r = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-DAV-F1'], locationId: loc.DAV, date: day, itemKey: 'shoes', status: 'completed' });
    expect(r.status).toBe(200);
    expect(await others()).toEqual(before);
    expect(statusOf(await registerRow(admin, 'GRM-DAV-F1', loc.DAV), 'shoes')).toBe('completed');
    // BEL/SHI rows remain untouched (still pending).
    expect(statusOf(await registerRow(admin, 'GRM-BEL-F1', loc.BEL), 'shoes')).toBe('pending');
    expect(statusOf(await registerRow(admin, 'GRM-SHI-M1', loc.SHI), 'shoes')).toBe('pending');

    // Writing a BEL employee while claiming the DAV shop is refused: nothing changes.
    const wrongShop = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-BEL-F1'], locationId: loc.DAV, date: day, itemKey: 'shoes', status: 'completed' });
    expect(wrongShop.status).toBe(409);
    expect(statusOf(await registerRow(admin, 'GRM-BEL-F1', loc.BEL), 'shoes')).toBe('pending');

    // The DAV store manager sees DAV only and cannot touch BEL.
    const sm = await loginAs('grm-dav-sm@grooming.test');
    const own = await sm.get(`/api/mall/grooming?locationId=${loc.DAV}&date=${day}`);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect((await sm.get(`/api/mall/grooming?locationId=${loc.BEL}&date=${day}`)).status).toBe(403);
    const foreign = await sm.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-BEL-M2'], locationId: loc.BEL, date: day, itemKey: 'shoes', status: 'completed' });
    expect(foreign.status).toBe(403);

    // A plain employee cannot change grooming at all.
    const staff = await loginAs('grm-bel-m2@grooming.test');
    const denied = await staff.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-BEL-M2'], locationId: loc.BEL, date: day, itemKey: 'shoes', status: 'completed' });
    expect(denied.status).toBe(403);
  });

  it('E: saving attendance keeps checklist items; everything persists across reloads', async () => {
    const admin = await loginAs(ADMIN);
    for (const itemKey of ['hair_tied', 'shoes', 'no_phone']) {
      await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-BEL-F1'], locationId: loc.BEL, date: day, itemKey, status: 'completed' });
    }
    // An attendance save from an older client that still sends grooming fields must not overwrite them.
    const save = await admin.post('/api/mall/attendance-register').send({
      date: day,
      entries: [{ employeeId: emp['GRM-BEL-F1'], status: 'half_day', halfDaySession: 'morning', groomingChecklist: { hair_tied: false, shoes: false }, groomingItems: [{ key: 'no_phone', status: 'pending' }] }],
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);

    const row = await registerRow(admin, 'GRM-BEL-F1', loc.BEL);
    expect(row.status).toBe('half_day');
    expect(statusOf(row, 'hair_tied')).toBe('completed');
    expect(statusOf(row, 'shoes')).toBe('completed');
    expect(statusOf(row, 'no_phone')).toBe('completed');
    expect(row.groomingCompliance.label).toBe('3/5 Pending');

    const shop = await admin.get(`/api/mall/grooming?locationId=${loc.BEL}&date=${day}&search=GRM-BEL-F1`);
    expect(shop.body.employees[0].compliance.label).toBe('3/5 Pending');
    expect(shop.body.employees[0].attendanceStatus).toBe('half_day');
  });

  it('F: bulk attendance updates only the selected employees', async () => {
    const admin = await loginAs(ADMIN);
    const save = await admin.post('/api/mall/attendance-register').send({
      date: day,
      source: 'bulk',
      entries: [
        { employeeId: emp['GRM-DAV-F1'], status: 'present' },
        { employeeId: emp['GRM-DAV-M1'], status: 'present' },
      ],
    });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    const rows = await query<{ employee_id: number; status: string }>(
      `SELECT employee_id, status FROM attendance WHERE work_date = ? AND employee_id IN (${Object.values(emp).map(() => '?').join(',')})`,
      [day, ...Object.values(emp)],
    );
    const marked = new Map(rows.map((r) => [Number(r.employee_id), r.status]));
    expect(marked.get(emp['GRM-DAV-F1'])).toBe('present');
    expect(marked.get(emp['GRM-DAV-M1'])).toBe('present');
    expect(marked.has(emp['GRM-DAV-X1'])).toBe(false);
    expect(marked.has(emp['GRM-SHI-M1'])).toBe(false);
    expect(marked.has(emp['GRM-BEL-M2'])).toBe(false);
    // Grooming items survived the bulk save.
    expect((await registerRow(admin, 'GRM-DAV-M1', loc.DAV)).groomingCompliance.label).toBe('4/4 Compliant');
  });

  it('future dates cannot record grooming', async () => {
    const admin = await loginAs(ADMIN);
    const future = `${Number(today().slice(0, 4)) + 1}-01-15`;
    const r = await admin.put('/api/mall/grooming/item').send({ employeeId: emp['GRM-DAV-M1'], locationId: loc.DAV, date: future, itemKey: 'shoes', status: 'completed' });
    expect(r.status).toBe(400);
  });
});
