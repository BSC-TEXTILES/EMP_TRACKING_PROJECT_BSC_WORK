import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent } from './helpers.js';

/** Marks that waited on a phone without internet and arrive later. */
const app = createApp();
const day = today();
const WAITED = 3600;
let dav: number;
let a: Awaited<ReturnType<typeof addEmployee>>;
let b: typeof a;
let head: Agent;
let admin: Agent;
const statusOf = async (id: number) => (await queryOne<{ status: string }>('SELECT status FROM attendance WHERE employee_id = ? AND work_date = ?', [id, day]))?.status;
const mark = (who: Agent, entries: [number, string][], offlineSeconds?: number) =>
  who.post('/api/department-attendance/mark').send({ date: day, offlineSeconds, entries: entries.map(([employeeId, status]) => ({ employeeId, status })) });

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  const unit = await sectionOf(dav, 'Saree');
  const place = { location: dav, department: unit.department_id, section: unit.id };
  a = await addEmployee('employee', place);
  b = await addEmployee('employee', place);
  const boss = await addEmployee('section_supervisor', place);
  await makeHead(boss.id, dav, { section: unit.id });
  head = await signIn(app, boss.email);
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
});
afterAll(closePool);

describe('marks from a phone without internet', () => {
  it('are saved, and never undo what somebody else decided meanwhile', async () => {
    expect((await mark(admin, [[a.id, 'half_day']])).status).toBe(200);
    const late = await mark(head, [[a.id, 'absent'], [b.id, 'absent']], WAITED);
    expect(late.status, JSON.stringify(late.body)).toBe(200);
    expect(late.body).toMatchObject({ saved: 1, skipped: [a.name] });
    expect(await statusOf(a.id)).toBe('half_day');
    expect(await statusOf(b.id)).toBe('absent');
    // Their own older mark, and an older one of somebody else, are replaced as always.
    expect((await mark(head, [[b.id, 'half_day']], WAITED)).body.skipped).toEqual([]);
    expect(await statusOf(b.id)).toBe('half_day');
    await execute('UPDATE attendance SET updated_at = DATE_SUB(NOW(3), INTERVAL 2 HOUR) WHERE employee_id = ? AND work_date = ?', [a.id, day]);
    expect((await mark(head, [[a.id, 'absent']], WAITED)).body.skipped).toEqual([]);
    expect(await statusOf(a.id)).toBe('absent');
  });

  it('follow the same rule for grooming', async () => {
    const tick = (who: Agent, status: string, offlineSeconds?: number) =>
      who.put('/api/mall/grooming/item').send({ employeeId: a.id, locationId: dav, date: day, itemKey: 'shoes', status, offlineSeconds });
    expect((await tick(admin, 'completed')).body.changed).toBe(true);
    expect((await tick(head, 'pending', WAITED)).body).toMatchObject({ changed: false, skipped: [a.name] });
    expect((await tick(head, 'pending')).body.changed).toBe(true);
  });

  it('cannot reach people of another team', async () => {
    const stranger = await addEmployee('employee', { location: await storeId('SHI') });
    expect((await mark(head, [[stranger.id, 'absent']], WAITED)).status).toBe(403);
  });
});
