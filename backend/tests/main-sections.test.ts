import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, makeHead, signIn, storeId, type Agent } from './helpers.js';

const app = createApp();
type Row = { id: number; name: string; main: boolean; chosen: boolean; unitId: number | null; people: number; others: number; departmentName: string | null };
const who: Record<string, Awaited<ReturnType<typeof addEmployee>>> = {};
const as: Record<string, Agent> = {};
const dep: Record<string, number> = {};
const sec: Record<string, number> = {};
let shi: number;
const floor: Record<string, number> = {};
const add = async (sql: string, params: unknown[]) => Number((await execute(sql, params)).insertId);
const list = async (agent: Agent) => { const r = await agent.get('/api/my-unit/main-sections'); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body as { canChoose: boolean; departments: { unitId: number; name: string; floorId: number | null }[]; sections: Row[] }; };
const names = (rows: Row[]) => rows.map((r) => r.name).sort();

beforeAll(async () => {
  await syncRbac();
  shi = await storeId('SHI');
  for (const k of ['3', '1']) floor[k] = await add('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, 90, 1)', [shi, `T Main Floor ${k}`, `T-MF${k}`]);
  // As in the live store: the departments say nothing about their floor.
  for (const k of ['mens', 'tailor', 'other']) dep[k] = await add('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [`T Main ${k}`, `T-MS-${k}`, shi]);
  const section = (key: string, name: string, f: string, d: string | null) => add('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, is_active) VALUES (?, ?, ?, ?, ?, 1)', [shi, floor[f], d ? dep[d] : null, name, `T-MS-${key}`]).then((id) => { sec[key] = id; });
  await section('dhothi', 'Dhothi & Ramraj', '3', 'mens');
  await section('ready', "Men's Readymade 1", '3', null);
  await section('tailor', 'Tailoring', '3', 'tailor');
  await section('watch', 'Watch Section (3 F)', '3', 'other');
  await section('far', 'Sarees Far Away', '1', 'other');
  const at = (d: string, s: string) => ({ location: shi, department: dep[d], section: sec[s] });
  who.a = await addEmployee('employee', at('mens', 'dhothi'));
  who.b = await addEmployee('employee', at('mens', 'ready'));
  who.c = await addEmployee('employee', at('tailor', 'tailor'));
  who.d = await addEmployee('employee', at('other', 'ready'));
  who.head = await addEmployee('department_head', { location: shi, department: dep.mens });
  who.sect = await addEmployee('section_supervisor', at('mens', 'dhothi'));
  who.hr = await addEmployee('hr_manager', { location: shi });
  await makeHead(who.head.id, shi, { department: dep.mens });
  await makeHead(who.head.id, shi, { department: dep.tailor });
  await makeHead(who.sect.id, shi, { section: sec.dhothi });
  await execute('UPDATE employees SET app_access = 1 WHERE id IN (?)', [['head', 'sect', 'hr'].map((k) => who[k].id)]);
  await execute('UPDATE employees SET weekly_off_day = 9 WHERE id IN (?)', [Object.values(who).map((p) => p.id)]);
  for (const k of ['head', 'sect', 'hr']) as[k] = await signIn(app, who[k].email);
  as.admin = await signIn(app, 'renukaradhya@bsctextiles.in');
});
afterAll(async () => {
  await execute("UPDATE employees SET status = 'inactive' WHERE id IN (?)", [Object.values(who).map((p) => p.id)]);
  await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE employee_id IN (?)', [[who.head.id, who.sect.id]]);
  await execute('UPDATE mall_sections SET is_active = 0, is_main = 0 WHERE floor_id IN (?)', [Object.values(floor)]);
  await execute('UPDATE mall_floors SET is_active = 0 WHERE id IN (?)', [Object.values(floor)]);
  await execute('UPDATE departments SET is_active = 0 WHERE id IN (?)', [Object.values(dep)]);
  await closePool();
});

describe('main sections of a head', () => {
  it('lists every section of the floor in one list, over all departments', async () => {
    const data = await list(as.head);
    expect(data.canChoose).toBe(true);
    expect(data.departments.map((d) => d.name).sort()).toEqual(['T Main mens', 'T Main tailor']);
    expect(names(data.sections)).toEqual(['Dhothi & Ramraj', "Men's Readymade 1", 'Tailoring', 'Watch Section (3 F)']);
    expect(data.sections.every((s) => s.main && !s.chosen), 'nothing chosen yet: all of them').toBe(true);
    const by = (n: string) => data.sections.find((s) => s.name === n)!;
    expect(by('Dhothi & Ramraj').unitId).not.toBeNull();
    expect(by('Tailoring').unitId).not.toBe(by('Dhothi & Ramraj').unitId);
    expect(by("Men's Readymade 1")).toMatchObject({ unitId: null, people: 1, others: 1 });
    expect(by('Watch Section (3 F)')).toMatchObject({ unitId: null, people: 0, others: 0, departmentName: 'T Main other' });
  });

  it('shows the people of a section, but only those of the own departments', async () => {
    await execute("INSERT INTO attendance (employee_id, work_date, status, source, marked_by) VALUES (?, ?, 'absent', 'register', ?)", [who.b.id, today(), who.head.id]);
    const res = await as.head.get(`/api/my-unit/main-sections/${sec.ready}/people`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.people.map((p: { employeeId: number }) => p.employeeId)).toEqual([who.b.id]);
    expect(res.body.people[0]).toMatchObject({ sectionName: "Men's Readymade 1", status: 'absent' });
    expect(res.body.people[0].unitId).not.toBeNull();
    expect(res.body.people[0].phone).toBeTruthy();
    expect((await as.head.get(`/api/my-unit/main-sections/${sec.watch}/people`)).body.people).toEqual([]);
    expect((await as.head.get(`/api/my-unit/main-sections/${sec.far}/people`)).status).toBe(403);
  });

  it('gives a section head the own section only', async () => {
    const data = await list(as.sect);
    expect(data.canChoose).toBe(false);
    expect(names(data.sections)).toEqual(['Dhothi & Ramraj']);
    const people = (await as.sect.get(`/api/my-unit/main-sections/${sec.dhothi}/people`)).body.people.map((p: { employeeId: number }) => p.employeeId).sort();
    expect(people).toEqual([who.a.id, who.sect.id].sort());
    expect((await as.sect.get(`/api/my-unit/main-sections/${sec.ready}/people`)).status).toBe(403);
    expect((await as.sect.put('/api/my-unit/main-sections').send({ sectionIds: [sec.dhothi] })).status).toBe(403);
  });

  it('is closed to everybody who heads nothing', async () => {
    expect((await as.hr.get('/api/my-unit/main-sections')).status).toBe(403);
    expect((await as.hr.put('/api/my-unit/main-sections').send({ sectionIds: [] })).status).toBe(403);
    expect((await as.hr.get(`/api/my-unit/main-sections/${sec.dhothi}/people`)).status).toBe(403);
  });

  it('lets the department head choose the list, within reach, without touching anything else', async () => {
    const before = await query('SELECT id, name, department_id, floor_id, is_active FROM mall_sections ORDER BY id');
    expect((await as.head.put('/api/my-unit/main-sections').send({ sectionIds: [sec.dhothi, sec.far] })).status).toBe(403);
    const res = await as.head.put('/api/my-unit/main-sections').send({ sectionIds: [sec.dhothi, sec.watch] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(names(res.body.sections.filter((s: Row) => s.main))).toEqual(['Dhothi & Ramraj', 'Watch Section (3 F)']);
    expect(res.body.sections, 'the others can be chosen again').toHaveLength(4);
    expect(await query('SELECT id, name, department_id, floor_id, is_active FROM mall_sections ORDER BY id')).toEqual(before);
    expect(await queryOne("SELECT id FROM audit_logs WHERE action = 'store_org.section.main_chosen' AND actor_id = ?", [who.head.id])).toBeTruthy();
  });

  it('puts a new section into the chosen list', async () => {
    const { departments } = await list(as.head);
    const made = await as.head.post(`/api/my-unit/${departments[0].unitId}/sections`).send({ name: 'Oxemberg', floorId: floor['3'] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await list(as.head)).sections.find((s) => s.id === made.body.id)).toMatchObject({ main: true, chosen: true });
    // Nothing chosen: everything is listed again.
    expect((await as.head.put('/api/my-unit/main-sections').send({ sectionIds: [] })).body.sections.every((s: Row) => s.main)).toBe(true);
  });

  it('can be set by an administrator too', async () => {
    expect((await as.admin.patch(`/api/store-org/sections/${sec.tailor}`).send({ isMain: true })).status).toBe(200);
    const row = (await as.admin.get(`/api/store-org/sections?locationId=${shi}`)).body.sections.find((s: { id: number }) => s.id === sec.tailor);
    expect(row).toMatchObject({ isMain: true, name: 'Tailoring' });
    expect(names((await list(as.head)).sections.filter((s) => s.main))).toEqual(['Tailoring']);
    expect((await as.head.patch(`/api/store-org/sections/${sec.tailor}`).send({ isMain: false })).status).toBe(403);
  });
});

describe('the card "Grooming to do" of the daily register', () => {
  it('lists as many people as it counts, and never those who are absent', async () => {
    const url = `/api/mall/attendance-register?date=${today()}&locationId=${shi}&pageSize=100`;
    const all = (await as.hr.get(url)).body;
    const open = (await as.hr.get(`${url}&groomingStatus=pending`)).body;
    expect(all.summary.groomingPendingCount).toBeGreaterThan(0);
    expect(open.total).toBe(all.summary.groomingPendingCount);
    expect(open.summary).toEqual(all.summary);
    const ids = open.records.map((r: { employeeId: number }) => r.employeeId);
    expect(ids).toContain(who.a.id);
    expect(ids).not.toContain(who.b.id);
    expect(open.records.every((r: { groomingCompliance: { isCompliant: boolean } }) => !r.groomingCompliance.isCompliant)).toBe(true);
    expect((await as.hr.get(`${url.replace('register?', 'register/export-daily?')}&groomingStatus=pending&format=xlsx`)).status).toBe(200);
  });
});
