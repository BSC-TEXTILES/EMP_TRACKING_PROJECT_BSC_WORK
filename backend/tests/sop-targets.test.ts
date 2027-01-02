import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
type Person = Awaited<ReturnType<typeof addEmployee>>;
type Target = { type: string; id: number };

let admin: Agent;
let dav: number;
let bel: number;
let saree: Unit;
let kids: Unit;
let belSaree: Unit;
const who: Record<string, Person> = {};

beforeAll(async () => {
  await syncRbac();
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  [dav, bel] = [await storeId('DAV'), await storeId('BEL')];
  [saree, kids, belSaree] = [await sectionOf(dav, 'Saree'), await sectionOf(dav, 'Kids'), await sectionOf(bel, 'Saree')];
  who.saree = await addEmployee('employee', { location: dav, department: saree.department_id, section: saree.id });
  who.kids = await addEmployee('employee', { location: dav, department: kids.department_id, section: kids.id });
  who.tailor = await addEmployee('tailors', { location: dav, department: kids.department_id, section: kids.id });
  who.other = await addEmployee('employee', { location: bel, department: belSaree.department_id, section: belSaree.id });
  who.nowhere = await addEmployee('employee', {});
  who.manager = await addEmployee('store_manager', { location: dav });
});
afterAll(async () => {
  // SOPs for everyone would otherwise show up for the people of the test files that run later.
  await execute("UPDATE role_sop_templates SET is_active = 0 WHERE category = 'Test'");
  await closePool();
});

let n = 0;
const body = (targets: Target[] | 'everyone') => ({
  title: `Target test ${(n += 1)}`, category: 'Test', shift: 'both', code: `TT-${Date.now()}-${n}`,
  ...(targets === 'everyone' ? { audience: 'everyone' } : { audience: 'targeted', targets }),
});
async function create(targets: Target[] | 'everyone', as = admin): Promise<number> {
  const res = await as.post('/api/role-sop/templates').send(body(targets));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}
const names = Object.keys;
/** Who really gets the SOP: the dashboard and the execute check must agree for each person. */
async function receivers(id: number): Promise<string[]> {
  const got: string[] = [];
  for (const key of names(who)) {
    const agent = await signIn(app, who[key].email);
    const listed = (await agent.get('/api/role-sop/dashboard')).body.sops.some((s: { templateId: number }) => s.templateId === id);
    const run = await agent.post('/api/role-sop/execute').send({ sopDate: today(), templateId: id, status: 'completed' });
    expect(run.status, `${key}: ${JSON.stringify(run.body)}`).toBe(listed ? 200 : 403);
    if (listed) got.push(key);
  }
  return got.sort();
}
const previewed = async (targets: Target[]) => {
  const res = await admin.post('/api/role-sop/preview').send({ audience: 'targeted', targets });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.count).toBe(res.body.people.length);
  return names(who).filter((k) => res.body.people.some((p: { id: number }) => p.id === who[k].id)).sort();
};

describe('SOP targets', () => {
  it('several sections: any one of them is enough, and the preview names the same people', async () => {
    const targets = [{ type: 'section', id: saree.id }, { type: 'section', id: kids.id }];
    expect(await previewed(targets)).toEqual(['kids', 'saree', 'tailor']);
    expect(await receivers(await create(targets))).toEqual(['kids', 'saree', 'tailor']);
  });

  it('several roles, and different kinds of target must all match', async () => {
    const roles = [{ type: 'role', id: who.tailor.roleId }, { type: 'role', id: who.manager.roleId }];
    expect(await receivers(await create(roles))).toEqual(['manager', 'tailor']);
    const both = [...roles, { type: 'section', id: kids.id }];
    expect(await previewed(both)).toEqual(['tailor']);
    expect(await receivers(await create(both))).toEqual(['tailor']);
    expect(await receivers(await create([{ type: 'role', id: who.kids.roleId }, { type: 'location', id: dav }]))).toEqual(['kids', 'saree']);
  });

  it('named people: only they get it, or they are added to a group', async () => {
    expect(await receivers(await create([{ type: 'employee', id: who.other.id }]))).toEqual(['other']);
    expect(await receivers(await create([{ type: 'employee', id: who.nowhere.id }, { type: 'section', id: saree.id }]))).toEqual(['nowhere', 'saree']);
  });

  it('everyone must be chosen on purpose', async () => {
    expect((await admin.post('/api/role-sop/templates').send({ title: 'No audience', category: 'Test' })).status).toBe(400);
    expect((await admin.post('/api/role-sop/templates').send({ title: 'Empty', category: 'Test', audience: 'targeted', targets: [] })).status).toBe(400);
    expect((await admin.post('/api/role-sop/preview').send({ audience: 'targeted', targets: [{ type: 'section', id: 99999999 }] })).status).toBe(400);
    expect(await receivers(await create('everyone'))).toEqual(names(who).sort());
  });

  it('a target that is removed leaves the SOP with nobody, never with everyone', async () => {
    const id = await create([{ type: 'section', id: saree.id }]);
    await execute('DELETE FROM role_sop_targets WHERE template_id = ?', [id]);
    expect(await receivers(id)).toEqual([]);
  });

  it('changing the targets keeps earlier submissions', async () => {
    const id = await create([{ type: 'section', id: saree.id }]);
    expect(await receivers(id)).toEqual(['saree']);
    const res = await admin.patch(`/api/role-sop/templates/${id}`).send({ audience: 'targeted', targets: [{ type: 'section', id: kids.id }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await query('SELECT id FROM role_sop_submissions WHERE template_id = ? AND employee_id = ?', [id, who.saree.id])).toHaveLength(1);
    expect(await receivers(id)).toEqual(['kids', 'tailor']);
    expect((await admin.patch(`/api/role-sop/templates/${id}`).send({ isActive: false })).status).toBe(200);
    expect((await (await signIn(app, who.kids.email)).post('/api/role-sop/execute').send({ sopDate: today(), templateId: id, status: 'completed' })).status).toBe(404);
  });

  it('a head receives the SOPs of the section or department they head, not only their own', async () => {
    const id = await create([{ type: 'section', id: saree.id }]);
    const deptId = await create([{ type: 'department', id: saree.department_id }]);
    const head = await addEmployee('section_supervisor', { location: dav, department: kids.department_id, section: kids.id });
    const agent = await signIn(app, head.email);
    const has = async (tpl: number) => (await agent.get('/api/role-sop/dashboard')).body.sops.some((s: { templateId: number }) => s.templateId === tpl);
    expect(await has(id)).toBe(false);
    const assign = (scope: string, col: string, unit: number) => execute(
      `INSERT INTO supervisor_assignments (employee_id, location_id, scope_type, ${col}, is_active) VALUES (?, ?, ?, ?, 1)`, [head.id, dav, scope, unit]);
    const { insertId } = await assign('section', 'section_id', saree.id);
    expect(await has(id)).toBe(true);
    expect((await agent.post('/api/role-sop/execute').send({ sopDate: today(), templateId: id, status: 'completed' })).status).toBe(200);
    const listed = (await admin.get(`/api/store-org/heads?locationId=${dav}`)).body.heads.find((h: { employeeId: number }) => h.employeeId === head.id);
    expect(listed.sopCount).toBe((await agent.get('/api/role-sop/dashboard')).body.sops.length);
    await execute('UPDATE supervisor_assignments SET is_active = 0 WHERE id = ?', [insertId]);
    expect(await has(id)).toBe(false);
    await assign('department', 'department_id', saree.department_id);
    expect(await has(deptId)).toBe(true);
  });

  it('a store manager works only inside their own store', async () => {
    const manager = await signIn(app, who.manager.email);
    const attempt = async (targets: Target[] | 'everyone') => (await manager.post('/api/role-sop/templates').send(body(targets))).status;
    expect(await attempt('everyone')).toBe(403);
    expect(await attempt([{ type: 'location', id: bel }])).toBe(403);
    expect(await attempt([{ type: 'section', id: belSaree.id }])).toBe(403);
    expect(await attempt([{ type: 'employee', id: who.other.id }])).toBe(403);
    expect(await attempt([{ type: 'employee', id: who.nowhere.id }])).toBe(403);
    expect(await attempt([{ type: 'role', id: who.tailor.roleId }])).toBe(403); // would reach every store
    const own = await create([{ type: 'role', id: who.tailor.roleId }, { type: 'location', id: dav }], manager);
    expect((await manager.patch(`/api/role-sop/templates/${own}`).send({ audience: 'everyone' })).status).toBe(403);
    expect((await manager.post('/api/role-sop/preview').send({ audience: 'targeted', targets: [{ type: 'location', id: bel }] })).status).toBe(403);

    const shared = await create([{ type: 'role', id: who.tailor.roleId }]);
    const elsewhere = await create([{ type: 'location', id: bel }]);
    for (const id of [shared, elsewhere]) {
      expect((await manager.patch(`/api/role-sop/templates/${id}`).send({ title: 'Taken over' })).status).toBe(403);
      expect((await manager.delete(`/api/role-sop/templates/${id}`)).status).toBe(403);
    }
    const list = (await manager.get('/api/role-sop/templates')).body.templates as { id: number; canEdit: boolean }[];
    expect(list.find((t) => t.id === own)?.canEdit).toBe(true);
    expect(list.find((t) => t.id === shared)?.canEdit).toBe(false);
    expect(list.some((t) => t.id === elsewhere)).toBe(false);
    const options = (await manager.get('/api/role-sop/options')).body;
    expect(options.canChooseEveryone).toBe(false);
    expect(options.locations.map((l: { id: number }) => l.id)).toEqual([dav]);
    expect(options.employees.some((e: { id: number }) => e.id === who.other.id)).toBe(false);
  });

  it('employees cannot see or change the setup', async () => {
    const agent = await signIn(app, who.saree.email);
    expect((await agent.get('/api/role-sop/templates')).status).toBe(403);
    expect((await agent.get('/api/role-sop/options')).status).toBe(403);
    expect((await agent.post('/api/role-sop/preview').send({ audience: 'everyone' })).status).toBe(403);
    expect((await agent.post('/api/role-sop/templates').send(body('everyone'))).status).toBe(403);
  });

  it('list filters by store, section, role and words, and shows every target', async () => {
    const id = await create([{ type: 'section', id: saree.id }, { type: 'section', id: kids.id }, { type: 'role', id: who.tailor.roleId }]);
    const listed = async (q: string) => (await admin.get(`/api/role-sop/templates?${q}`)).body.templates.find((t: { id: number }) => t.id === id);
    expect((await listed(`locationId=${dav}`)).targets).toHaveLength(3);
    expect(await listed(`locationId=${bel}`)).toBeUndefined();
    expect(await listed(`sectionId=${kids.id}&roleId=${who.tailor.roleId}`)).toBeDefined();
    expect(await listed(`sectionId=${belSaree.id}`)).toBeUndefined();
    expect(await listed('search=no-such-words')).toBeUndefined();
  });
});

describe('Copying the old single assignments', () => {
  it('the default SOPs of a new database belong to their roles and are open to nobody else', async () => {
    const rows = await query<{ audience: string; targets: number }>(
      `SELECT t.audience, (SELECT COUNT(*) FROM role_sop_targets g WHERE g.template_id = t.id AND g.target_type = 'role') AS targets
       FROM role_sop_templates t WHERE t.code REGEXP '^SOP-[A-Z]+-[0-9]$'`);
    expect(rows.length).toBeGreaterThan(70);
    expect(rows.filter((r) => r.audience !== 'targeted' || Number(r.targets) !== 1)).toEqual([]);
  });

  it('is done once and never brings back a target that was removed later', async () => {
    const insert = (code: string, section: number | null) => execute(
      "INSERT INTO role_sop_templates (code, title, category, section_id, audience) VALUES (?, 'Old style', 'Test', ?, 'targeted')", [`${code}-${Date.now()}`, section]);
    const one = (await insert('OLD-S', saree.id)).insertId;
    const all = (await insert('OLD-A', null)).insertId;
    const state = async (id: number) => ({
      audience: (await queryOne<{ audience: string }>('SELECT audience FROM role_sop_templates WHERE id = ?', [id]))!.audience,
      targets: (await query<{ target_type: string; target_id: number }>('SELECT target_type, target_id FROM role_sop_targets WHERE template_id = ?', [id])).map((r) => `${r.target_type}:${r.target_id}`),
    });
    await ensureStoreOpsSchema();
    expect(await state(one)).toEqual({ audience: 'targeted', targets: [] }); // already copied: left alone
    await execute("DELETE FROM system_settings WHERE setting_key = 'sop_targets_copied'");
    await ensureStoreOpsSchema();
    expect(await state(one)).toEqual({ audience: 'targeted', targets: [`section:${saree.id}`] });
    expect(await state(all)).toEqual({ audience: 'everyone', targets: [] });
    await execute('DELETE FROM role_sop_targets WHERE template_id = ?', [one]);
    await ensureStoreOpsSchema();
    expect((await state(one)).targets).toEqual([]);
  });
});
