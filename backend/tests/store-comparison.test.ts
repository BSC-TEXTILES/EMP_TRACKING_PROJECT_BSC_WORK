import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute } from '../src/db/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, signIn, storeId, type Agent } from './helpers.js';

const app = createApp();
let shi: number;
let admin: Agent;
let manager: Agent;
/** Monday three weeks ago. */
const now = today();
const monday = addDays(now, -((new Date(`${now}T00:00:00Z`).getUTCDay() + 6) % 7) - 21);
const week = async () => {
  const res = await admin.get('/api/me/store-comparison?weeks=6').set('X-Location-Id', String(await storeId('DAV')));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.weeks).toHaveLength(6);
  return res.body.stores.find((s: { id: number }) => s.id === shi).weeks.find((w: { start: string }) => w.start === monday);
};

beforeAll(async () => {
  await syncRbac();
  shi = await storeId('SHI');
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  manager = await signIn(app, (await addEmployee('store_manager', { location: shi })).email);
  await execute('DELETE a FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE e.location_id = ? AND a.work_date BETWEEN ? AND ?', [shi, monday, addDays(monday, 6)]);
});
afterAll(closePool);

describe('store comparison', () => {
  it('is for the people who look after all stores', async () => {
    expect((await manager.get('/api/me/store-comparison')).status).toBe(403);
    expect((await admin.get('/api/me/store-comparison?weeks=500')).status).toBe(400);
  });

  it('counts attendance, grooming, stock and issues of the right week, whatever store is chosen', async () => {
    const before = await week();
    expect(before.attendance).toBeNull();
    const [a, b, c, d] = await Promise.all(['a', 'b', 'c', 'd'].map(() => addEmployee('employee', { location: shi })));
    for (const [person, status] of [[a, 'present'], [b, 'half_day'], [c, 'absent'], [d, 'weekly_off']] as const) await execute('INSERT INTO attendance (employee_id, work_date, status) VALUES (?, ?, ?)', [person.id, addDays(monday, 6), status]);
    await execute("INSERT INTO employee_grooming_checklists (employee_id, work_date, item_key, item_label, status) VALUES (?, ?, 'shoes', 'Shoes', 'completed')", [a.id, addDays(monday, 6)]);
    await execute("INSERT INTO issues (issue_no, title, description, category, status, reporter_id, location_id, created_at, resolved_at) VALUES (?, 'Lift', 'Lift', 'other', 'resolved', ?, ?, ?, ?)",
      [`T-${Date.now()}`, a.id, shi, `${addDays(monday, 1)} 08:00:00`, `${addDays(monday, 8)} 08:00:00`]);
    const after = await week();
    // One and a half of three; the weekly off is not counted.
    expect(after.attendance).toBe(50);
    expect(after.grooming).toBe(50);
    expect(after.openIssues).toBe(before.openIssues + 1);
  });
});
