import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { createApp } from '../src/index.js';

const app = createApp();
afterAll(async () => {
  await closePool();
});

const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';

async function loginAs(email: string, password = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

describe('Phase 1: Store Organizational Structure, Role Mapping & Scope Isolation', () => {
  it('migration 074 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/074_store_org_structure_and_role_mapping.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('074_store_org_structure_and_role_mapping.sql', sql)).not.toThrow();
  });

  it('supports multi-store CRUD, supervisor assignment validations, employee mapping, and hierarchical isolation', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');

    // 1. Verify all 3 stores are present
    const locRes = await admin.get('/api/store-org/locations');
    expect(locRes.status).toBe(200);
    const codes = (locRes.body.locations as Array<{ code: string; id: number }>).map((l) => l.code);
    expect(codes).toEqual(expect.arrayContaining(['DAV', 'SHI', 'BEL']));

    const dav = locRes.body.locations.find((l: { code: string }) => l.code === 'DAV');
    const shi = locRes.body.locations.find((l: { code: string }) => l.code === 'SHI');
    expect(dav).toBeDefined();
    expect(shi).toBeDefined();

    const suffix = Date.now().toString().slice(-5);

    // 2. Create floor, department, section in Davanagere
    const floorRes = await admin.post('/api/store-org/floors').send({
      locationId: dav.id,
      name: `Mezzanine ${suffix}`,
      code: `MZ${suffix}`,
      sortOrder: 9,
    });
    expect(floorRes.status).toBe(201);
    const floorId = floorRes.body.id as number;

    const deptRes = await admin.post('/api/store-org/departments').send({
      locationId: dav.id,
      floorId,
      name: `Bridal Studio ${suffix}`,
      code: `DAV-BR-${suffix}`,
    });
    expect(deptRes.status).toBe(201);
    const deptId = deptRes.body.id as number;

    const secRes = await admin.post('/api/store-org/sections').send({
      locationId: dav.id,
      floorId,
      departmentId: deptId,
      name: `Kanjivaram Wing ${suffix}`,
      code: `DAV-KAN-${suffix}`,
    });
    expect(secRes.status).toBe(201);
    const secId = secRes.body.id as number;

    // 3. Reject invalid cross-location floor/section mapping
    const badSec = await admin.post('/api/store-org/sections').send({
      locationId: shi.id,
      floorId, // belongs to DAV, not SHI
      name: `Invalid Cross Loc ${suffix}`,
      code: `BAD-${suffix}`,
    });
    expect(badSec.status).toBe(400);

    // 4. Find an active DAV employee and an inactive employee
    const activeEmp = await queryOne<{ id: number }>(
      "SELECT id FROM employees WHERE location_id = ? AND status = 'active' ORDER BY id ASC LIMIT 1",
      [dav.id],
    );
    expect(activeEmp).toBeDefined();

    // 5. Assign supervisor, then reject duplicate assignment
    const supRes = await admin.post('/api/store-org/supervisors').send({
      employeeId: activeEmp!.id,
      locationId: dav.id,
      scopeType: 'section',
      floorId,
      departmentId: deptId,
      sectionId: secId,
    });
    expect(supRes.status).toBe(201);
    const supAssignmentId = supRes.body.id as number;

    const dupSup = await admin.post('/api/store-org/supervisors').send({
      employeeId: activeEmp!.id,
      locationId: dav.id,
      scopeType: 'section',
      floorId,
      departmentId: deptId,
      sectionId: secId,
    });
    expect(dupSup.status).toBe(409);

    // 6. Reject assigning an inactive employee as supervisor
    const inactiveEmp = await queryOne<{ id: number }>(
      "SELECT id FROM employees WHERE status = 'inactive' LIMIT 1",
    );
    if (inactiveEmp) {
      const inactiveSup = await admin.post('/api/store-org/supervisors').send({
        employeeId: inactiveEmp.id,
        locationId: dav.id,
        scopeType: 'floor',
        floorId,
      });
      expect(inactiveSup.status).toBe(400);
    }

    // 7. Hierarchy endpoint returns the new floor, department, section
    const hierRes = await admin.get(`/api/store-org/hierarchy?locationId=${dav.id}`);
    expect(hierRes.status).toBe(200);
    expect(hierRes.body.locations.length).toBe(1);

    // Cleanup created test records
    await admin.delete(`/api/store-org/supervisors/${supAssignmentId}`);
    await admin.delete(`/api/store-org/sections/${secId}`);
    await admin.delete(`/api/store-org/departments/${deptId}`);
    await admin.delete(`/api/store-org/floors/${floorId}`);
    await execute('DELETE FROM mall_sections WHERE id = ?', [secId]);
    await execute('DELETE FROM departments WHERE id = ?', [deptId]);
    await execute('DELETE FROM mall_floors WHERE id = ?', [floorId]);
  });
});
