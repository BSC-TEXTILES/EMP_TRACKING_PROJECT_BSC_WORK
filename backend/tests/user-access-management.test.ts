import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, queryOne } from '../src/db/index.js';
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

    // 4. Grant Full Project Access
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
    expect(saveFull.status).toBe(200);

    const meAfterFull = await emp.get('/api/auth/me');
    expect(meAfterFull.status).toBe(200);
    expect(meAfterFull.body.user.permissions).toContain('*');
    expect(meAfterFull.body.user.permissions).toContain('sales.manage');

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

    // 6. Audit trail recorded all 3 changes
    const afterProfile = await admin.get(`/api/user-access/employees/${empRow!.id}`);
    expect(afterProfile.status).toBe(200);
    expect(afterProfile.body.auditLogs.length).toBeGreaterThanOrEqual(3);
  });
});
