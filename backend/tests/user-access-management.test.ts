import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';

afterAll(async () => {
  await closePool();
});

async function loginAs(email: string, password = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

describe('User-Wise Module Access, Full Project Access, ID Card Access & Store/Floor Access', () => {
  it('applies custom, ID card, store/floor, and full project access immediately without re-login and logs audit trail', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');

    const empRow = await queryOne<{ id: number; email: string }>(
      `SELECT e.id, e.email FROM employees e
       JOIN roles r ON r.id = e.role_id
       WHERE r.slug = 'employee' AND e.status = 'active' LIMIT 1`,
    );
    expect(empRow).toBeDefined();

    const emp = await loginAs(empRow!.email);

    // 1. Ordinary employee cannot access user-access management
    expect((await emp.get('/api/user-access/employees')).status).toBe(403);

    // 2. Admin lists employees & fetches target access profile
    const listRes = await admin.get('/api/user-access/employees');
    expect(listRes.status).toBe(200);
    expect(listRes.body.employees.length).toBeGreaterThan(0);

    const profileRes = await admin.get(`/api/user-access/employees/${empRow!.id}`);
    expect(profileRes.status).toBe(200);
    const catalog = profileRes.body.catalog as { key: string }[];
    const belLoc = profileRes.body.storeAccess.availableLocations.find((l: { code: string }) => l.code === 'BEL');

    // 3. Grant View-Only on stock_management + Full ID Card Access + BEL store only
    const customModules = catalog.map((c) => ({
      moduleKey: c.key,
      view: c.key === 'stock_management' || c.key === 'id_card',
      create: false,
      edit: false,
      delete: false,
      export: false,
      approve: false,
    }));

    const saveCustom = await admin.put(`/api/user-access/employees/${empRow!.id}`).send({
      permissionMode: 'custom',
      fullProjectAccess: false,
      idCardMode: 'full',
      modules: customModules,
      allLocations: false,
      locationIds: belLoc ? [belLoc.id] : [],
      floorIds: [],
      sectionIds: [],
    });
    expect(saveCustom.status).toBe(200);

    // Verify immediate permission update via /api/auth/me without re-login!
    const meAfterCustom = await emp.get('/api/auth/me');
    expect(meAfterCustom.status).toBe(200);
    expect(meAfterCustom.body.user.permissions).toContain('stock.view');
    expect(meAfterCustom.body.user.permissions).toContain('id_card.generate');
    expect(meAfterCustom.body.user.permissions).toContain('id_card.approve');
    expect(meAfterCustom.body.user.permissions).not.toContain('stock.manage');

    // View-only employee can view stock but cannot create stock items
    expect((await emp.get('/api/mall/stock')).status).toBe(200);
    expect((await emp.post('/api/mall/stock').send({
      locationId: belLoc?.id ?? 1,
      sku: 'UNAUTH-01',
      name: 'Blocked',
      category: 'Test',
      openingQty: 1,
      unitPrice: 10,
    })).status).toBe(403);

    // 4. Full access belongs to the one Super Admin and cannot be granted
    const saveFull = await admin.put(`/api/user-access/employees/${empRow!.id}`).send({
      permissionMode: 'full_access',
      fullProjectAccess: true,
      idCardMode: 'full',
      allLocations: true,
      modules: catalog.map((c) => ({
        moduleKey: c.key,
        view: true,
        create: true,
        edit: true,
        delete: true,
        export: true,
        approve: true,
      })),
    });
    expect(saveFull.status).toBe(403);

    const meAfterFull = await emp.get('/api/auth/me');
    expect(meAfterFull.status).toBe(200);
    expect(meAfterFull.body.user.permissions).not.toContain('*');

    // 5. Revoke back to Role Defaults
    const revokeRes = await admin.put(`/api/user-access/employees/${empRow!.id}`).send({
      permissionMode: 'role_default',
      fullProjectAccess: false,
      idCardMode: 'none',
      allLocations: false,
      modules: catalog.map((c) => ({
        moduleKey: c.key,
        view: false,
        create: false,
        edit: false,
        delete: false,
        export: false,
        approve: false,
      })),
    });
    expect(revokeRes.status).toBe(200);

    const meAfterRevoke = await emp.get('/api/auth/me');
    expect(meAfterRevoke.status).toBe(200);
    expect(meAfterRevoke.body.user.permissions).not.toContain('*');
    expect(meAfterRevoke.body.user.permissions).not.toContain('stock.view');
    expect((await emp.get('/api/mall/stock')).status).toBe(403);

    // 6. Audit trail recorded both saved changes
    const afterProfile = await admin.get(`/api/user-access/employees/${empRow!.id}`);
    expect(afterProfile.status).toBe(200);
    expect(afterProfile.body.auditLogs.length).toBeGreaterThanOrEqual(2);
  });

  it('lets someone given full access go on to grant access to other people', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');

    // Two ordinary employees: one becomes a full-access administrator, the other is the person they manage.
    const pair = await queryOne<{ delegate_id: number; delegate_email: string; target_id: number }>(
      `SELECT d.id AS delegate_id, d.email AS delegate_email, t.id AS target_id
       FROM employees d
       JOIN roles dr ON dr.id = d.role_id
       JOIN employees t ON t.id <> d.id
       JOIN roles tr ON tr.id = t.role_id
       WHERE dr.slug = 'employee' AND d.status = 'active'
         AND tr.slug = 'employee' AND t.status = 'active'
       LIMIT 1`,
    );
    expect(pair, 'need two ordinary employees').toBeTruthy();

    // Super Admin gives the delegate full access (every module, every action) — the "Select all" preset.
    const catalogRes = await admin.get(`/api/user-access/employees/${pair!.delegate_id}`);
    const catalog = catalogRes.body.catalog as { key: string }[];
    const grantAll = await admin.put(`/api/user-access/employees/${pair!.delegate_id}`).send({
      permissionMode: 'custom',
      fullProjectAccess: false,
      idCardMode: 'full',
      allLocations: true,
      modules: catalog.map((c) => ({ moduleKey: c.key, view: true, create: true, edit: true, delete: true, export: true, approve: true, manage: true })),
      locationIds: [],
      floorIds: [],
      sectionIds: [],
    });
    expect(grantAll.status, JSON.stringify(grantAll.body)).toBe(200);

    const delegate = await loginAs(pair!.delegate_email);
    const me = await delegate.get('/api/auth/me');
    expect(me.body.user.permissions).toContain('roles.manage');

    // The delegate can now reach user-access management, open another person, and grant them access.
    expect((await delegate.get('/api/user-access/employees')).status).toBe(200);
    expect((await delegate.get(`/api/user-access/employees/${pair!.target_id}`)).status).toBe(200);

    const give = await delegate.post('/api/user-access/app-access').send({ employeeIds: [pair!.target_id], give: true });
    expect(give.status, JSON.stringify(give.body)).toBe(200);
    expect(give.body.notAllowed).toBe(0);

    const saveForTarget = await delegate.put(`/api/user-access/employees/${pair!.target_id}`).send({
      permissionMode: 'custom',
      fullProjectAccess: false,
      idCardMode: 'none',
      allLocations: false,
      modules: catalog.map((c) => ({ moduleKey: c.key, view: c.key === 'dashboard', create: false, edit: false, delete: false, export: false, approve: false })),
      locationIds: [],
      floorIds: [],
      sectionIds: [],
    });
    expect(saveForTarget.status, JSON.stringify(saveForTarget.body)).toBe(200);

    // But the Super Admin stays off-limits to a delegated administrator.
    const superRow = await queryOne<{ id: number }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' LIMIT 1");
    expect((await delegate.get(`/api/user-access/employees/${superRow!.id}`)).status).toBe(403);

    // And so does everybody from General Manager up, whichever way it is tried.
    const target = await queryOne<{ role_id: number }>('SELECT role_id FROM employees WHERE id = ?', [pair!.target_id]);
    for (const slug of ['general_manager', 'company_owner']) {
      await execute('UPDATE employees SET role_id = (SELECT id FROM roles WHERE slug = ?) WHERE id = ?', [slug, pair!.target_id]);
      expect((await delegate.get(`/api/user-access/employees/${pair!.target_id}`)).status, slug).toBe(403);
      expect((await delegate.put(`/api/user-access/employees/${pair!.target_id}`).send({ permissionMode: 'role_default', modules: [] })).status, slug).toBe(403);
      expect((await delegate.post('/api/user-access/app-access').send({ employeeIds: [pair!.target_id], give: false })).body, slug).toMatchObject({ changed: 0, notAllowed: 1 });
    }
    await execute('UPDATE employees SET role_id = ? WHERE id = ?', [target!.role_id, pair!.target_id]);
  });
});
