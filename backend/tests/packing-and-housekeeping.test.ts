import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { createApp } from '../src/index.js';
import { addDays, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { HOUSEKEEPING_CHECKS, namesPacking, PACKING_CHECKS, supplyDuty } from '../src/lib/supplies.js';
import { DailyTaskService, MASTER_SOP_TEMPLATES } from '../src/services/DailyTaskService.js';
import { renderEmail } from '../src/lib/emailTemplates.js';
import { templateForNotification } from '../src/services/EmailService.js';
import { KIDS_SECTION_CHECKS } from '../src/services/HeadUnitService.js';
import { addHousekeepingDesignation } from '../src/services/OneTimeUpdateService.js';
import { SupportRequestService } from '../src/services/SupportRequestService.js';
import { addEmployee, makeHead, signIn, type Agent } from './helpers.js';

const app = createApp();
const tag = Date.now().toString().slice(-7);
type Person = Awaited<ReturnType<typeof addEmployee>>;
const who: Record<string, Person> = {};
const as: Record<string, Agent> = {};
let store: number;
let far: number;
const dept: Record<string, number> = {};

const makeStore = async (code: string) => (await execute("INSERT INTO locations (name, code, city, state, country, timezone, is_active) VALUES (?, ?, 'X', 'KA', 'India', 'Asia/Kolkata', 1)", [`Shop ${code}${tag}`, `${code}${tag}`])).insertId;
const told = async (key: string, title: string) => Number((await queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.title LIKE ?', [who[key].id, title]))!.n);
const titles = async (id: number, day = today()) => (await query<{ title: string }>('SELECT t.title FROM tasks t JOIN task_assignments a ON a.task_id = t.id WHERE a.employee_id = ? AND t.start_date = ? AND t.archived_at IS NULL', [id, day])).map((t) => t.title).sort();
const setOf = (name: string, slots?: string[]) => MASTER_SOP_TEMPLATES.filter((t) => t.designationTitle === name && (!slots || slots.includes(t.timeSlot))).map((t) => t.title).sort();
const bags = async (key: string, more = '') => (await as[key].get(`/api/carry-bags?locationId=${store}${more}`)).body;
const size = async (name: string) => (await bags('pack')).sizes.find((s: { name: string }) => s.name === name) as { id: number; inHand: number };
const enter = (key: string, date: string, lines: object[]) => as[key].post('/api/carry-bags').send({ locationId: store, date, lines });
const ask = (key: string, body: object) => as[key].post('/api/support-requests').send(body);
const one = async (key: string, id: number) => ((await as[key].get('/api/support-requests')).body.requests as Record<string, unknown>[]).find((r) => r.id === id);
const waiting = async (key: string, id: number) => ((await as[key].get('/api/approvals')).body.items as { kind: string; id: number }[]).some((i) => i.kind === 'support' && i.id === id);

beforeAll(async () => {
  await syncRbac();
  await ensureStoreOpsSchema();
  await DailyTaskService.ensureTemplatesExist();
  store = await makeStore('P');
  far = await makeStore('Q');
  for (const name of ['PACKING', 'HOUSEKEEPING']) dept[name] = (await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [name, `${name.slice(0, 2)}${tag}`, store])).insertId;
  who.pack = await addEmployee('packing_supervisor', { location: store, department: dept.PACKING });
  // Given only the general role, but made head of the department.
  who.clean = await addEmployee('section_supervisor', { location: store, department: dept.HOUSEKEEPING });
  who.jam = await addEmployee('junior_admin_manager', { location: store });
  who.hr = await addEmployee('hr_manager', { location: store });
  who.sm = await addEmployee('store_manager', { location: store });
  who.other = await addEmployee('section_supervisor', { location: store });
  who.farPack = await addEmployee('packing_supervisor', { location: far });
  who.farJam = await addEmployee('junior_admin_manager', { location: far });
  who.asm = await addEmployee('assistant_store_manager', { location: store });
  who.farSm = await addEmployee('store_manager', { location: far });
  await execute('UPDATE employees SET app_access = 1 WHERE id IN (?)', [Object.values(who).map((p) => p.id)]);
  await makeHead(who.pack.id, store, { department: dept.PACKING });
  await makeHead(who.clean.id, store, { department: dept.HOUSEKEEPING });
  for (const key of Object.keys(who)) as[key] = await signIn(app, who[key].email);
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => {
  await execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [Object.values(who).map((p) => p.id)]);
  await execute('UPDATE locations SET is_active = 0 WHERE id IN (?)', [[store, far]]);
  await closePool();
});

describe('the database change', () => {
  it('deletes nothing, runs twice and keeps the lists there were', async () => {
    const file = '105_carry_bags_and_housekeeping.sql';
    const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations', file), 'utf8');
    expect(() => assertNonDestructive(file, sql)).not.toThrow();
    const { insertId } = await execute("INSERT INTO stationery_items (location_id, name, quantity, updated_by) VALUES (?, 'Kept pens', 7, ?)", [far, who.farJam.id]);
    const mysql = await import('mysql2/promise');
    const conn = await mysql.createConnection({ uri: process.env.TEST_DATABASE_URL, multipleStatements: true });
    await conn.query(sql);
    await conn.query(sql);
    await conn.end();
    await ensureStoreOpsSchema();
    expect(await queryOne('SELECT kind, quantity FROM stationery_items WHERE id = ?', [insertId])).toMatchObject({ kind: 'stationery', quantity: 7 });
  });
});

describe('who is a packing or housekeeping supervisor', () => {
  it('goes by role, designation or the department they head, and by nothing else', () => {
    expect(supplyDuty({ roleSlug: 'packing_supervisor' })).toEqual({ packing: true, housekeeping: false });
    expect(supplyDuty({ roleSlug: 'section_supervisor', units: ['HOUSE KEEPING'] })).toEqual({ packing: false, housekeeping: true });
    expect(supplyDuty({ roleSlug: 'employee', designationTitle: ' packing  SUPERVISOR ' }).packing).toBe(true);
    for (const units of [['Billing & Packing'], ['Stock & Packing'], ['2F – LADIES WEAR'], ['']]) expect(supplyDuty({ roleSlug: 'section_supervisor', units }), units[0]).toEqual({ packing: false, housekeeping: false });
    expect(supplyDuty({ roleSlug: 'employee', designationTitle: 'Housekeeping' }).housekeeping, 'staff are no supervisor').toBe(false);
  });

  it('tells the app, and the role can be given on the Heads screen', async () => {
    expect((await as.pack.get('/api/auth/me')).body.user).toMatchObject({ packing: true, housekeeping: false, seesCarryBags: true });
    expect((await as.clean.get('/api/auth/me')).body.user).toMatchObject({ packing: false, housekeeping: true, seesCarryBags: false });
    expect((await as.jam.get('/api/auth/me')).body.user).toMatchObject({ packing: false, housekeeping: false, seesCarryBags: true });
    expect(await queryOne("SELECT id FROM roles WHERE slug = 'housekeeping_supervisor'")).toBeTruthy();
  });

  it('adds the designation once', async () => {
    await execute("DELETE FROM system_settings WHERE setting_key = 'housekeeping_supervisor_designation'");
    await addHousekeepingDesignation();
    const count = async () => Number((await queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM designations WHERE title = 'Housekeeping Supervisor'"))!.n);
    expect(await count()).toBe(1);
    await addHousekeepingDesignation();
    expect(await count()).toBe(1);
  });
});

describe('their daily tasks', () => {
  it('on the first day only what can still be done in time, once', async () => {
    await execute("DELETE FROM system_settings WHERE setting_key = 'packing_and_housekeeping_tasks_given'");
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today()}T14:00:00+05:30`).getTime() });
    expect(await DailyTaskService.createSupplyTasksOnce()).toBeGreaterThan(0);
    const later = ['operations', 'evening', 'closing'];
    expect(await titles(who.pack.id)).toEqual(setOf('Packing Supervisor', later));
    expect(await titles(who.clean.id)).toEqual(setOf('Housekeeping Supervisor', later));
    expect(await titles(who.other.id)).toEqual([]);
    expect(await DailyTaskService.createSupplyTasksOnce()).toBe(0);
  });

  it('from then on all of them every day, also for a second supervisor without a department', async () => {
    const second = await addEmployee('packing_supervisor', { location: store });
    who.second = second;
    await DailyTaskService.generateDailyTasksForStore(store);
    for (const id of [who.pack.id, second.id]) expect(await titles(id)).toEqual(setOf('Packing Supervisor'));
    expect(await titles(who.clean.id)).toEqual(setOf('Housekeeping Supervisor'));
    expect(setOf('Packing Supervisor')).toHaveLength(10);
    expect(setOf('Housekeeping Supervisor')).toHaveLength(11);
  });
});

describe('the housekeeping checklist', () => {
  const unit = async (key: string) => (await queryOne<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1', [who[key].id]))!.id;

  it('is there by itself for the housekeeping supervisor only, in its order, and keeps the time', async () => {
    const url = `/api/my-unit/${await unit('clean')}/checklist`;
    // A line they wrote themselves is not added a second time.
    await as.clean.post(url).send({ titles: ['dry mopping'] });
    const { items, usual, ready } = (await as.clean.get(url)).body;
    expect(ready).toBe('housekeeping');
    expect(items.map((i: { title: string }) => i.title)).toEqual(['dry mopping', ...HOUSEKEEPING_CHECKS.filter((t) => t !== 'Dry mopping')]);
    expect(usual).toEqual([]);
    const pack = (await as.pack.get(`/api/my-unit/${await unit('pack')}/checklist`)).body;
    expect([...pack.usual, ...pack.items.map((i: { title: string }) => i.title)]).not.toContain('Dry mopping');

    expect((await as.clean.put(`${url}/${items[1].id}/mark`).send({ answer: 'done' })).status).toBe(200);
    const [, gardening, wet] = (await as.clean.get(url)).body.items;
    expect(gardening).toMatchObject({ title: 'Gardening', result: 'done', markedBy: who.clean.name });
    expect(gardening.markedAt).toBeTruthy();
    expect(wet).toMatchObject({ result: 'open', markedAt: null });
  });
});

describe('the kids checklist', () => {
  it('is in every kids section and department once it is opened, and a renamed or removed point does not come back', async () => {
    const kids = (await execute("INSERT INTO departments (name, code, location_id, is_active) VALUES ('2F - KIDS WEAR', ?, ?, 1)", [`KD${tag}`, store])).insertId;
    const section = (await execute("INSERT INTO mall_sections (name, code, location_id, department_id, is_active) VALUES ('Kids & Infants', ?, ?, ?, 1)", [`KS${tag}`, store, kids])).insertId;
    who.kids = await addEmployee('kids_supervisor', { location: store, department: kids, section });
    await execute('UPDATE employees SET app_access = 1 WHERE id = ?', [who.kids.id]);
    await makeHead(who.kids.id, store, { department: kids });
    await makeHead(who.kids.id, store, { section });
    as.kids = await signIn(app, who.kids.email);
    const units = await query<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ? ORDER BY id', [who.kids.id]);
    const titlesOf = async (id: number) => ((await as.kids.get(`/api/my-unit/${id}/checklist`)).body.items as { id: number; title: string }[]);
    expect(KIDS_SECTION_CHECKS).toHaveLength(14);
    for (const u of units) expect((await titlesOf(u.id)).map((i) => i.title)).toEqual(KIDS_SECTION_CHECKS);
    const url = `/api/my-unit/${units[0].id}/checklist`;
    const [first, second] = await titlesOf(units[0].id);
    await as.kids.patch(`${url}/${first.id}`).send({ title: 'Racks are neat' });
    await as.kids.patch(`${url}/${second.id}`).send({ active: false });
    await ensureStoreOpsSchema();
    expect((await titlesOf(units[0].id)).map((i) => i.title)).toEqual(['Racks are neat', ...KIDS_SECTION_CHECKS.slice(2)]);
  });
});

describe('the mail about a message', () => {
  it('is headed by what happened and not by the kind of message', () => {
    const heading = (type: string, title: string) => /<h1[^>]*>([^<]*)</.exec(renderEmail(templateForNotification(type), { title, body: 'x' }).html)?.[1].trim();
    for (const [type, title] of [['daily_report', 'Daily work report submitted'], ['daily_report_packing', 'Packing report'], ['task_update', 'Task cancelled'], ['meeting', 'Meeting cancelled'], ['registration', 'New employee registration'], ['daily_report_reminder', 'End-of-Day report pending']]) {
      expect(heading(type, title), type).toBe(title);
    }
    expect(templateForNotification('daily_report_reminder')).toBe('report_reminder');
    expect(templateForNotification('account')).toBe('welcome');
  });
});

describe('the packing checklist', () => {
  interface Line { id: number; title: string; answerType: string; answer: string | null; label: string | null; result: string; note: string | null; markedAt: string | null; markedBy: string | null }
  const unitOf = async (key: string) => Number((await queryOne<{ id: number }>('SELECT id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 ORDER BY id LIMIT 1', [who[key].id]))!.id);
  const url = async (key = 'pack') => `/api/my-unit/${await unitOf(key)}/checklist`;
  const list = async (key = 'pack') => (await as[key].get(await url(key))).body as { items: Line[]; usual: string[]; packing: boolean; reportTo: string[]; remarks: string | null; submission: { remarks: string | null } | null; answerTypes: { key: string; na: boolean; remark: boolean; options: { label: string }[] }[] };
  const line = async (title: string) => (await list()).items.find((i) => i.title === title)!;
  const mark = async (title: string, body: object) => (await as.pack.put(`${await url()}/${(await line(title)).id}/mark`).send(body)).status;
  const messages = async (key: string) => query<{ title: string; body: string; link: string }>("SELECT n.title, n.body, n.link FROM notifications n JOIN notification_recipients r ON r.notification_id = n.id WHERE r.employee_id = ? AND n.notif_type = 'daily_report_packing' ORDER BY n.id", [who[key].id]);

  it('is there by itself with all points in their order, once, next to what they wrote themselves', async () => {
    await execute('DELETE FROM system_settings WHERE setting_key LIKE ?', [`packing_checklist:department:${store}:%`]);
    await execute('DELETE FROM section_checklist_items WHERE location_id = ? AND department_id = ?', [store, dept.PACKING]);
    await execute("INSERT INTO section_checklist_items (location_id, department_id, title, created_by) VALUES (?, ?, 'Tape is in place', ?)", [store, dept.PACKING, who.pack.id]);
    await Promise.all([list(), list(), list()]);
    const day = await list();
    expect(PACKING_CHECKS).toHaveLength(21);
    expect(Math.max(...PACKING_CHECKS.map((t) => t.length)), 'fits the column').toBeLessThanOrEqual(160);
    expect(day.items.map((i) => i.title)).toEqual(['Tape is in place', ...PACKING_CHECKS]);
    expect(day.items.slice(1).every((i) => i.answerType === 'progress' && i.result === 'open')).toBe(true);
    expect(day).toMatchObject({ packing: true, usual: [] });
    expect(day.answerTypes.find((t) => t.key === 'progress')).toMatchObject({ na: false, remark: true, options: [{ label: 'Completed' }, { label: 'WIP' }, { label: 'Not completed' }] });
    expect((await list('clean')).packing, 'nobody else gets it').toBe(false);

    const taken = day.items.find((i) => i.title === 'Saree box check')!;
    expect((await as.pack.patch(`${await url()}/${taken.id}`).send({ active: false })).status).toBe(200);
    expect((await list()).items, 'taken off stays off').toHaveLength(21);
    expect((await list()).usual).toEqual(['Saree box check']);
    expect((await as.pack.post(await url()).send({ titles: ['Saree box check'], answerType: 'progress' })).status).toBe(201);
  });

  it('goes only into the packing unit of somebody who heads another one as well', async () => {
    expect(['PACKING', 'Stock & Packing', 'Billing & Packing', 'Packers'].every(namesPacking)).toBe(true);
    expect(['Packaged food', 'Sarees', '', null].some(namesPacking)).toBe(false);
    const [stock, sarees] = await Promise.all(['Stock & Packing', 'Sarees'].map(async (name, n) => (await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [name, `U${n}${tag}`, far])).insertId));
    await makeHead(who.farPack.id, far, { department: sarees });
    const only = await unitOf('farPack');
    await makeHead(who.farPack.id, far, { department: stock });
    const units = (await query<{ id: number; department_id: number }>('SELECT id, department_id FROM supervisor_assignments WHERE employee_id = ?', [who.farPack.id]));
    as.farPack = await signIn(app, who.farPack.email);
    expect((await as.farPack.get(`/api/my-unit/${only}/checklist`)).body).toMatchObject({ packing: false, items: [] });
    const own = (await as.farPack.get(`/api/my-unit/${units.find((u) => Number(u.department_id) === stock)!.id}/checklist`)).body;
    expect(own.packing).toBe(true);
    expect(own.items).toHaveLength(21);
    expect(own.reportTo).toEqual([who.farSm.name]);
  });

  it('keeps Completed, WIP or Not completed and a remark for each point, neither changing the other', async () => {
    expect(await mark('Bag setting', { note: ' Large bags are short ' })).toBe(200);
    expect(await line('Bag setting')).toMatchObject({ result: 'open', note: 'Large bags are short', markedAt: null });
    expect(await mark('Bag setting', { answer: 'wip' })).toBe(200);
    expect(await line('Bag setting')).toMatchObject({ result: 'wip', label: 'WIP', note: 'Large bags are short', markedBy: who.pack.name });
    await execute("UPDATE section_checklist_marks SET marked_at = '2026-01-01 04:30:00' WHERE item_id = ?", [(await line('Bag setting')).id]);
    const { markedAt } = await line('Bag setting');
    expect(await mark('Bag setting', { note: 'Came at noon' })).toBe(200);
    expect(await line('Bag setting'), 'a remark does not move the time of the answer').toMatchObject({ result: 'wip', note: 'Came at noon', markedAt });
    expect(await mark('Bag setting', { note: null })).toBe(200);
    expect(await line('Bag setting')).toMatchObject({ result: 'wip', note: null });
    await mark('Bag setting', { note: 'Came at noon' });
    expect(await mark('Attendance check', { answer: 'completed' })).toBe(200);
    expect(await mark('Grooming check', { answer: 'not_completed' })).toBe(200);
    expect(await line('Attendance check')).toMatchObject({ result: 'done', label: 'Completed' });
    expect(await line('Grooming check')).toMatchObject({ result: 'not_done', label: 'Not completed' });
    for (const answer of ['na', 'done', 'maybe']) expect(await mark('Grooming check', { answer }), answer).toBe(400);
    expect(await mark('Grooming check', { note: 'x'.repeat(256) })).toBe(400);
    expect(await mark('Tape is in place', { answer: 'na' }), 'other questions keep NA').toBe(200);
  });

  it('sends the daily report to the ASM and the SM of the store, who see every answer and remark', async () => {
    expect((await list()).reportTo).toEqual([who.asm.name, who.sm.name]);
    const sent = await as.pack.post(`${await url()}/submit`).send({ remarks: 'Tape machine is broken' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    for (const key of ['asm', 'sm']) {
      const [message, ...more] = await messages(key);
      expect(more, key).toEqual([]);
      expect(message.title).toContain('Packing report');
      expect(message.body).toBe(`${who.pack.name}: 1 completed, 1 WIP, 1 not completed, 18 not answered. Issues and follow-up: Tape machine is broken`);
      expect(message.link).toBe(`/heads-work?view=people&person=${who.pack.id}&date=${today()}`);
      const day = (await as[key].get(`/api/heads-work/${who.pack.id}?date=${today()}`)).body;
      expect(day.submissions).toMatchObject([{ by: who.pack.name, remarks: 'Tape machine is broken' }]);
      expect(day.checklist.find((c: Line) => c.title === 'Bag setting')).toMatchObject({ label: 'WIP', result: 'wip', note: 'Came at noon' });
      const all = (await as[key].get(`/api/heads-work/all?date=${today()}`)).body.items as { title: string; state: string; note: string | null }[];
      expect(all.find((i) => i.title === 'Bag setting' && i.note)).toMatchObject({ state: 'wip', note: 'Came at noon' });
    }
    for (const key of ['farSm', 'jam', 'hr', 'pack', 'clean']) expect(await messages(key), key).toEqual([]);
    expect(await mark('Bag setting', { note: 'late' }), 'a sent day is closed').toBe(409);
  });

  it('can be downloaded, and after opening it again the issues are still there and the managers are told again', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const file = async (format: string) => as.pack.get(`${await url()}/export?format=${format}`).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
    const pdf = await file('pdf');
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await file('xlsx')).body);
    const rows = Array.from(wb.worksheets[0].getSheetValues(), (r) => (Array.isArray(r) ? r.slice(1).join(' | ') : ''));
    expect(rows.join('\n')).toContain('Issues and follow-up: Tape machine is broken');
    expect(rows.find((r) => r.includes('Bag setting') && !r.includes('Repeat'))).toMatch(/WIP.*Came at noon/);

    expect((await as.pack.post(`${await url()}/reopen`).send({})).status).toBe(200);
    expect(await list()).toMatchObject({ submission: null, remarks: 'Tape machine is broken' });
    expect(await mark('Bag setting', { answer: 'completed' })).toBe(200);
    await as.pack.post(`${await url()}/submit`).send({ remarks: 'Tape machine is broken' });
    expect((await messages('sm'))[1].body).toContain('2 completed, 0 WIP');
  });

  it('other heads submit as before, and nobody gets a packing report from them', async () => {
    const before = (await messages('sm')).length;
    expect((await as.clean.post(`${await url('clean')}/submit`).send({ remarks: null })).status).toBe(200);
    expect(await messages('sm')).toHaveLength(before);
  });
});

describe('carry bags', () => {
  const yesterday = addDays(today(), -1);

  it('starts with the sizes and what was counted', async () => {
    expect((await bags('pack')).sizes).toEqual([]);
    const add = (key: string, sizes: object[], at = store) => as[key].post('/api/carry-bags/sizes').send({ locationId: at, sizes });
    for (const key of ['jam', 'clean', 'hr', 'other']) expect((await add(key, [{ name: 'Small', inHand: 1 }])).status, key).toBe(403);
    expect((await add('farPack', [{ name: 'Small', inHand: 1 }])).status, 'another store').toBe(403);
    const res = await add('pack', [{ name: 'Small', inHand: 500 }, { name: 'Large', inHand: 200 }]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await add('pack', [{ name: 'small', inHand: 1 }])).status).toBe(409);
    for (const key of ['clean', 'hr', 'other']) expect((await as[key].get('/api/carry-bags')).status, key).toBe(403);
    expect((await as.farJam.get(`/api/carry-bags?locationId=${store}`)).status).toBe(403);
    expect(await bags('jam')).toMatchObject({ canEdit: false, sizes: [{ name: 'Small', inHand: 500 }, { name: 'Large', inHand: 200 }] });
    expect((await bags('sm')).canEdit).toBe(true);
  });

  it('what is used is taken off, a correction counts only the difference, and a count wins', async () => {
    const [small, large] = [(await size('Small')).id, (await size('Large')).id];
    expect((await enter('jam', today(), [{ id: small, used: 1 }])).status).toBe(403);
    expect((await enter('pack', today(), [{ id: small, used: 120 }, { id: large, used: 40 }])).status).toBe(200);
    expect([(await size('Small')).inHand, (await size('Large')).inHand]).toEqual([380, 160]);
    await enter('pack', today(), [{ id: small, used: 100 }]);
    expect((await size('Small')).inHand).toBe(400);
    const tooMany = await enter('pack', today(), [{ id: large, used: 60 }, { id: small, used: 501 }]);
    expect(tooMany.status).toBe(400);
    expect(JSON.stringify(tooMany.body)).toContain('Only 500 bags of size Small were in hand');
    expect((await size('Large')).inHand, 'nothing of that save is kept').toBe(160);
    await enter('pack', today(), [{ id: small, used: 110, inHand: 385 }]);
    expect((await size('Small')).inHand).toBe(385);
    expect((await bags('sm')).days[0]).toMatchObject({ date: today(), used: { [small]: 110, [large]: 40 }, left: { [small]: 385, [large]: 160 }, by: who.pack.name });
  });

  it('a forgotten day does not change bags that were counted since, and old or coming days are closed', async () => {
    const small = (await size('Small')).id;
    expect((await enter('pack', yesterday, [{ id: small, used: 90 }])).status).toBe(200);
    expect((await size('Small')).inHand).toBe(385);
    expect((await enter('pack', yesterday, [{ id: small, inHand: 5 }])).status).toBe(400);
    expect((await enter('pack', addDays(today(), -8), [{ id: small, used: 1 }])).status).toBe(400);
    expect((await enter('pack', addDays(today(), 1), [{ id: small, used: 1 }])).status).toBe(400);
    const view = await bags('jam', `&from=${yesterday}&to=${today()}`);
    expect(view.days.map((d: { date: string }) => d.date)).toEqual([today(), yesterday]);
    expect(view.recent[yesterday]).toEqual({ [small]: 90 });
    expect((await as.jam.get(`/api/carry-bags?locationId=${store}&from=${today()}&to=${yesterday}`)).status).toBe(400);
  });

  it('counted before a forgotten day, that day is taken off and the days after it follow', async () => {
    await as.pack.post('/api/carry-bags/sizes').send({ locationId: store, sizes: [{ name: 'Jumbo', inHand: 50 }] });
    const { id } = await size('Jumbo');
    await execute('UPDATE carry_bag_sizes SET counted_on = ? WHERE id = ?', [addDays(today(), -3), id]);
    await enter('pack', today(), [{ id, used: 10 }]);
    await enter('pack', yesterday, [{ id, used: 5 }]);
    expect((await size('Jumbo')).inHand).toBe(35);
    const left = Object.fromEntries((await bags('pack')).days.map((d: { date: string; left: Record<number, number> }) => [d.date, d.left[id]]));
    expect(left).toMatchObject({ [today()]: 35, [yesterday]: 45 });
  });

  it('are asked for by size from the Junior Admin Manager only; handed over they are in hand', async () => {
    const [small, large] = [await size('Small'), await size('Large')];
    for (const key of ['clean', 'other', 'sm']) expect((await ask(key, { kind: 'bags', items: [{ name: 'Small', quantity: 1 }] })).status, key).toBe(403);
    expect((await ask('pack', { kind: 'bags', items: [] })).status).toBe(400);
    expect((await ask('pack', { kind: 'bags', items: [{ itemId: small.id, quantity: 5 }, { name: 'small', quantity: 5 }] })).status).toBe(400);
    expect((await as.pack.get('/api/support-requests/form')).body.bags.map((b: { name: string }) => b.name)).toEqual(expect.arrayContaining(['Small', 'Large']));
    // More than there is: that is why they ask. A size nobody had yet can be written down.
    const res = await ask('pack', { kind: 'bags', items: [{ itemId: small.id, quantity: 12000 }, { itemId: large.id, quantity: 300 }, { name: 'Gift  bag', quantity: 80 }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { id } = res.body;
    expect(await one('jam', id)).toMatchObject({ kind: 'bags', subject: '12000 Small, 300 Large, 80 Gift bag', canAnswer: true, purchase: false });
    expect(await waiting('jam', id)).toBe(true);
    expect(await told('jam', 'Carry bags request%')).toBe(1);
    expect(await one('hr', id)).toBeUndefined();
    expect(await waiting('sm', id), 'the manager only when nobody answers').toBe(false);
    expect(await told('sm', 'Carry bags request%') + await told('hr', 'Carry bags request%')).toBe(0);
    expect(await one('farJam', id)).toBeUndefined();

    expect((await as.jam.post(`/api/support-requests/${id}`).send({ status: 'in_progress' })).status).toBe(200);
    expect((await size('Small')).inHand, 'accepted is not handed over').toBe(small.inHand);
    expect((await as.jam.post(`/api/support-requests/${id}`).send({ status: 'done' })).status).toBe(200);
    expect((await as.jam.post(`/api/support-requests/${id}`).send({ status: 'done' })).status).toBe(409);
    expect([(await size('Small')).inHand, (await size('Large')).inHand, (await size('Gift bag')).inHand]).toEqual([small.inHand + 12000, large.inHand + 300, 80]);
    expect((await bags('jam')).days[0].received).toMatchObject({ [small.id]: 12000, [large.id]: 300 });
    expect(await told('pack', 'Carry bags request is handed over')).toBe(1);
  });

  it('a size taken off the list keeps its days and comes back under its name', async () => {
    const { id } = await size('Jumbo');
    expect((await as.jam.delete(`/api/carry-bags/sizes/${id}`)).status).toBe(403);
    expect((await as.pack.delete(`/api/carry-bags/sizes/${id}`)).status).toBe(200);
    expect(await size('Jumbo')).toMatchObject({ active: false });
    expect((await enter('pack', today(), [{ id, used: 1 }])).status).toBe(400);
    await as.pack.post('/api/carry-bags/sizes').send({ locationId: store, sizes: [{ name: 'Jumbo', inHand: 9 }] });
    expect(await size('Jumbo')).toMatchObject({ id, active: true, inHand: 9 });
  });
});

describe('housekeeping materials', () => {
  it('work like stationery, with a list of their own, and only for the Junior Admin Manager', async () => {
    for (const key of ['pack', 'other']) expect((await ask(key, { kind: 'housekeeping', items: [{ name: 'Mops', quantity: 1 }] })).status, key).toBe(403);
    const words = await ask('clean', { kind: 'housekeeping', items: [{ name: 'Mops', quantity: 4 }] });
    expect(words.status, JSON.stringify(words.body)).toBe(201);
    expect(await one('jam', words.body.id)).toMatchObject({ kind: 'housekeeping', canAnswer: true, purchase: false });
    expect(await one('hr', words.body.id)).toBeUndefined();

    const list = '/api/support-requests/stationery';
    for (const key of ['clean', 'hr']) expect((await as[key].get(`${list}?kind=housekeeping`)).status, key).toBe(403);
    expect((await as.jam.get('/api/support-requests')).body).toMatchObject({ managesStationery: true, managesHousekeeping: true });
    expect((await as.jam.post(list).send({ locationId: store, items: [{ name: 'Tissue', quantity: 3 }] })).status).toBe(201);
    // The same name in both lists: two different things.
    const added = await as.jam.post(list).send({ kind: 'housekeeping', locationId: store, items: [{ name: 'Tissue', quantity: 20 }, { name: 'Phenyl', quantity: 6 }] });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect((await as.jam.get(list)).body.items).toMatchObject([{ name: 'Tissue', quantity: 3 }]);
    const form = (await as.clean.get('/api/support-requests/form')).body;
    expect(form.housekeeping).toMatchObject([{ name: 'Phenyl', quantity: 6 }, { name: 'Tissue', quantity: 20 }]);
    expect((await as.other.get('/api/support-requests/form')).body).toMatchObject({ housekeeping: [], bags: [] });
    const phenyl = form.housekeeping[0].id;
    expect((await ask('clean', { kind: 'housekeeping', items: [{ itemId: phenyl, quantity: 7 }] })).status).toBe(400);
    expect((await ask('clean', { kind: 'stationery', items: [{ itemId: phenyl, quantity: 1 }] })).status, 'not from the other list').toBe(400);

    const both = await ask('clean', { kind: 'housekeeping', items: [{ itemId: phenyl, quantity: 2 }, { name: 'Vacuum cleaner', quantity: 1 }] });
    expect(both.body.ids).toHaveLength(2);
    expect((await as.jam.post(`/api/support-requests/${both.body.ids[0]}`).send({ status: 'done' })).status).toBe(200);
    expect((await as.jam.get(`${list}?kind=housekeeping`)).body.items).toMatchObject([{ name: 'Phenyl', quantity: 4 }, { name: 'Tissue', quantity: 20 }]);

    const buy = both.body.ids[1];
    expect(await one('jam', buy)).toMatchObject({ purchase: true });
    expect(await waiting('jam', buy)).toBe(true);
    expect(await waiting('sm', buy)).toBe(false);
    expect(await told('sm', 'Purchase request%') + await told('hr', 'Purchase request%') + await told('hr', 'Housekeeping request%')).toBe(0);
    // Nobody answered for a day: the store manager has it then, like every other request.
    await execute('UPDATE support_requests SET created_at = DATE_SUB(created_at, INTERVAL 25 HOUR) WHERE id = ?', [buy]);
    await SupportRequestService.escalate();
    expect(await waiting('sm', buy)).toBe(true);
  });
});
