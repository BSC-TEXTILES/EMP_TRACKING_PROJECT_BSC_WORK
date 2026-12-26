import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { addDays, dayBounds, today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, signIn, storeId, type Agent } from './helpers.js';

const app = createApp();
type Person = Awaited<ReturnType<typeof addEmployee>>;
const date = addDays(today(), -2);
let dav: number;
let bel: number;
const floor: Record<number, number> = {};
const agents: Record<string, Agent> = {};
const people: Record<string, Person> = {};

/** Who may do what, exactly as the business asked for it. */
const ALLOWED = {
  store_manager: { verify: true, everyStore: false },
  location_manager: { verify: true, everyStore: false },
  assistant_store_manager: { verify: false, everyStore: false },
  junior_admin_manager: { verify: false, everyStore: false },
  general_manager: { verify: true, everyStore: true },
  super_admin: { verify: true, everyStore: true },
} as const;
const REFUSED = ['employee', 'section_supervisor', 'floor_operations_manager', 'department_head', 'manager', 'hr_manager', 'executive', 'company_owner'];

beforeAll(async () => {
  await syncRbac();
  [dav, bel] = [await storeId('DAV'), await storeId('BEL')];
  for (const id of [dav, bel]) floor[id] = Number((await queryOne<{ id: number }>('SELECT id FROM mall_floors WHERE location_id = ? AND is_active = 1 ORDER BY sort_order, id LIMIT 1', [id]))!.id);
  for (const slug of [...Object.keys(ALLOWED), ...REFUSED]) {
    people[slug] = await addEmployee(slug, { location: dav });
    agents[slug] = await signIn(app, people[slug].email);
  }
});
afterAll(async () => { await closePool(); });

const context = (store: number, shift = 'morning', day = date) => `date=${day}&shift=${shift}&locationId=${store}&floorId=${floor[store]}`;
async function submitAudit(agent: Agent, store: number, shift = 'morning', day = date, issueFor?: number): Promise<number> {
  const { tasks } = (await agent.get(`/api/mall/checklist?${context(store, shift, day)}`)).body;
  const items = tasks.map((t: { sopTaskId: number }, i: number) => (i === 0 && issueFor
    ? { sopTaskId: t.sopTaskId, status: 'need_action', notes: 'Light fused', priority: 'high', correctiveAction: 'Replace it', dueDate: today(), responsibleEmployeeId: issueFor }
    : { sopTaskId: t.sopTaskId, status: 'compliant' }));
  const res = await agent.post('/api/mall/checklist').send({ auditDate: day, floorId: floor[store], shift, locationId: store, items, declaration: true });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.reportId;
}
const draft = (agent: Agent, store: number, day: string) => agent.put('/api/mall/checklist/draft').send({ auditDate: day, floorId: floor[store], shift: 'night', locationId: store, items: [] });

describe('Who may use store audits', () => {
  it('permissions new to a running database are given to the right roles at startup, once', async () => {
    await execute("DELETE rp FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.code LIKE 'audit.%' AND p.code <> 'audit.view'");
    await execute("DELETE FROM permissions WHERE code IN ('audit.conduct', 'audit.verify')");
    expect((await syncRbac()).newPermissions.sort()).toEqual(['audit.conduct', 'audit.verify']);
    const holders = async (code: string) => (await query<{ slug: string }>(
      'SELECT r.slug FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE p.code = ? ORDER BY r.slug', [code])).map((r) => r.slug);
    expect(await holders('audit.conduct')).toEqual(Object.keys(ALLOWED).sort());
    expect(await holders('audit.verify')).toEqual(Object.entries(ALLOWED).filter(([, a]) => a.verify).map(([slug]) => slug).sort());
    // An administrator takes it away: the next start must not give it back.
    const asm = people.assistant_store_manager.roleId;
    const permission = (await queryOne<{ id: number }>("SELECT id FROM permissions WHERE code = 'audit.conduct'"))!.id;
    await execute('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?', [asm, permission]);
    await syncRbac();
    expect(await holders('audit.conduct')).not.toContain('assistant_store_manager');
    await execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [asm, permission]);
  });

  it.each(Object.entries(ALLOWED))('%s conducts audits, only in permitted stores', async (slug, { verify, everyStore }) => {
    const agent = agents[slug];
    const setup = await agent.get('/api/mall/audit/setup');
    expect(setup.status).toBe(200);
    expect(setup.body).toMatchObject({ canConduct: true, canVerify: verify });
    const stores = setup.body.locations.map((l: { id: number }) => l.id);
    expect(stores).toContain(dav);
    expect(stores.includes(bel)).toBe(everyStore);
    const day = addDays(date, -10 - Object.keys(ALLOWED).indexOf(slug));
    expect((await draft(agent, dav, day)).status).toBe(200);
    const other = everyStore ? 200 : 403;
    expect((await agent.get(`/api/mall/checklist?${context(bel)}`)).status).toBe(other);
    expect((await draft(agent, bel, day)).status).toBe(other);
    expect((await agent.get(`/api/mall/audit/dashboard?date=${date}&locationId=${bel}`)).status).toBe(other);
    expect((await agent.get(`/api/mall/audit/assignees?locationId=${bel}`)).status).toBe(other);
    // A floor of another store cannot be slipped in under the person's own store.
    if (!everyStore) expect((await agent.get(`/api/mall/checklist?date=${date}&shift=morning&locationId=${dav}&floorId=${floor[bel]}`)).status).toBe(403);
    expect((await agent.get('/api/mall/checklist/reports')).status).toBe(200);
    expect((await agent.get('/api/mall/audit/people')).status).toBe(200);
  });

  it.each(REFUSED)('%s is refused everywhere, even with the old checklist permission', async (slug) => {
    await execute(`INSERT IGNORE INTO user_permissions (employee_id, permission_id, effect) SELECT ?, id, 'grant' FROM permissions WHERE code IN ('checklist.view.own', 'checklist.view.all')`, [people[slug].id]);
    const agent = agents[slug];
    const report = (await queryOne<{ id: number }>("SELECT id FROM floor_audit_reports WHERE location_id = ? LIMIT 1", [dav]))!.id;
    for (const path of ['audit/setup', 'audit/dashboard', 'audit/people', 'audit/assignees', `checklist?${context(dav)}`, 'checklist/reports', `checklist/reports/${report}`, `checklist/reports/${report}/export?format=csv`,
      `reports/preview?reportType=checklist&fromDate=${date}&toDate=${date}`]) {
      expect((await agent.get(`/api/mall/${path}`)).status, path).toBe(403);
    }
    expect((await draft(agent, dav, date)).status).toBe(403);
    expect((await agent.post('/api/mall/checklist').send({ auditDate: date, floorId: floor[dav], shift: 'night', locationId: dav, items: [], declaration: true })).status).toBe(403);
    expect((await agent.post(`/api/mall/checklist/reports/${report}/verify`)).status).toBe(403);
    expect((await agent.post(`/api/mall/checklist/reports/${report}/reopen`).send({ reason: 'Not allowed' })).status).toBe(403);
    expect((await agent.get('/api/mall/audit-issues')).status).toBe(200); // their own issues stay open to them
  });
});

describe('Verifying', () => {
  it('nobody verifies their own audit, conduct-only roles never verify, and other stores are out of reach', async () => {
    const own = await submitAudit(agents.store_manager, dav);
    const verify = (slug: string, id: number) => agents[slug].post(`/api/mall/checklist/reports/${id}/verify`);
    expect((await verify('store_manager', own)).status).toBe(403);
    expect((await agents.store_manager.get(`/api/mall/checklist?${context(dav)}`)).body).toMatchObject({ canVerify: false, canReopen: true, submittedByMe: true });
    expect((await verify('assistant_store_manager', own)).status).toBe(403);
    expect((await verify('junior_admin_manager', own)).status).toBe(403);
    expect((await verify('location_manager', own)).status).toBe(200);
    expect((await agents.assistant_store_manager.post(`/api/mall/checklist/reports/${own}/reopen`).send({ reason: 'Not allowed' })).status).toBe(403);
    expect((await agents.store_manager.post(`/api/mall/checklist/reports/${own}/reopen`).send({ reason: 'Recount' })).status).toBe(200);

    const far = await submitAudit(agents.general_manager, bel);
    expect((await agents.store_manager.get(`/api/mall/checklist/reports/${far}`)).status).toBe(403);
    expect((await verify('store_manager', far)).status).toBe(403);
    const listed = (await agents.store_manager.get(`/api/mall/checklist/reports?fromDate=${date}&toDate=${date}`)).body.reports.map((r: { id: number }) => r.id);
    expect(listed).toContain(own);
    expect(listed).not.toContain(far);
    expect((await verify('general_manager', far)).status).toBe(403);
    expect((await verify('super_admin', far)).status).toBe(200);
    const mine = await submitAudit(agents.super_admin, bel, 'night');
    expect((await verify('super_admin', mine)).status).toBe(403);
  });
});

describe('Issues and times', () => {
  it('an employee opens, fixes and proves an issue given to them, without seeing the audit', async () => {
    const day = addDays(date, -1);
    const report = await submitAudit(agents.assistant_store_manager, dav, 'morning', day, people.employee.id);
    const worker = agents.employee;
    const issue = (await worker.get('/api/mall/audit-issues')).body.issues.find((i: { reportId: number }) => i.reportId === report);
    expect(issue).toBeDefined();
    expect((await worker.get(`/api/mall/audit-issues/${issue.id}`)).status).toBe(200);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const file = await worker.post('/api/files/upload').attach('file', png, { filename: 'fixed.png', contentType: 'image/png' });
    expect(file.status, JSON.stringify(file.body)).toBe(201);
    const fileId = file.body.id ?? file.body.file?.id;
    expect((await worker.post(`/api/mall/checklist/items/${issue.id}/evidence`).send({ fileId })).status).toBe(201);
    expect((await agents.section_supervisor.post(`/api/mall/checklist/items/${issue.id}/evidence`).send({ fileId })).status).toBe(403);
    expect((await worker.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'submit_for_verification', resolutionNotes: 'Replaced' })).status).toBe(200);
    expect((await agents.assistant_store_manager.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'verify' })).status).toBe(403);
    const done = await agents.store_manager.patch(`/api/mall/audit-issues/${issue.id}`).send({ action: 'verify' });
    expect(done.status).toBe(200);
    expect(done.body.verifiedAt).toMatch(/Z$/);

    // 00:30 in India is still the previous day in UTC. It must count for the India day.
    const early = dayBounds(today()).start.replace(/:\d\d:\d\d$/, ':59:00');
    await execute('UPDATE floor_audit_items SET verified_at = ? WHERE id = ?', [early, issue.id]);
    const resolved = async (d: string) => (await agents.store_manager.get(`/api/mall/audit/dashboard?date=${d}&locationId=${dav}`)).body.issues.resolvedToday;
    expect(await resolved(today())).toBe(1);
    expect(await resolved(addDays(today(), -1))).toBe(0);
  });

  it('times are sent with their time zone, so the screen shows India time', async () => {
    const saved = await draft(agents.store_manager, dav, addDays(date, -5));
    expect(saved.body.lastSavedAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(Math.abs(Date.now() - new Date(saved.body.lastSavedAt).getTime())).toBeLessThan(60_000);
  });
});

describe('Who can audit', () => {
  it('lists people by store with their access and points out missing roles', async () => {
    const custom = await addEmployee('store_manager', { location: bel });
    await execute("INSERT INTO user_access_profiles (employee_id, permission_mode) VALUES (?, 'custom')", [custom.id]);
    const all = (await agents.super_admin.get('/api/mall/audit/people')).body;
    const store = (id: number) => all.stores.find((s: { id: number }) => s.id === id);
    expect(store(dav).missingRoles).toEqual([]);
    expect(store(dav).people.find((p: { id: number }) => p.id === people.assistant_store_manager.id)).toMatchObject({ canConduct: true, canVerify: false });
    expect(store(bel).people.find((p: { id: number }) => p.id === custom.id)).toMatchObject({ canConduct: false, canVerify: false });
    expect(store(bel).missingRoles).toContain('Junior Admin Manager');
    expect(all.allStores.some((p: { id: number }) => p.id === people.general_manager.id)).toBe(true);
    expect(JSON.stringify(all)).not.toContain(people.section_supervisor.name);
    const own = (await agents.store_manager.get('/api/mall/audit/people')).body.stores.map((s: { id: number }) => s.id);
    expect(own).toEqual([dav]);
    const before = await query('SELECT id FROM sop_audit_manager_allowlist');
    expect((await agents.super_admin.put('/api/mall/audit/managers').send({ employeeIds: [] })).status).toBe(404);
    expect(await query('SELECT id FROM sop_audit_manager_allowlist')).toHaveLength(before.length);
  });
});
