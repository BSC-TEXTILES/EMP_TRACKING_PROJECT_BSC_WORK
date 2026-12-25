import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';

async function loginAs(email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

const suffix = Date.now().toString().slice(-5);
const grantedPermissionIds: number[] = [];
let scopedAdminId = 0;

afterAll(async () => {
  if (scopedAdminId && grantedPermissionIds.length) {
    await execute(
      `DELETE FROM user_permissions WHERE employee_id = ? AND permission_id IN (${grantedPermissionIds.map(() => '?').join(',')})`,
      [scopedAdminId, ...grantedPermissionIds],
    );
  }
  await closePool();
});

describe('Floor & Section Management workflow', () => {
  const ids: Record<string, number> = {};

  it('creates a location with several floors and several sections per floor', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');

    const loc = await admin.post('/api/employees/locations').send({ name: `Hubballi ${suffix}`, code: `H${suffix}`, city: 'Hubballi', state: 'Karnataka' });
    expect(loc.status, JSON.stringify(loc.body)).toBe(201);
    ids.location = loc.body.id;

    const gf = await admin.post('/api/store-org/floors').send({ locationId: ids.location, name: 'Ground Floor', code: 'GF', sortOrder: 0 });
    const ff = await admin.post('/api/store-org/floors').send({ locationId: ids.location, name: 'First Floor', code: 'FF', sortOrder: 1 });
    expect(gf.status).toBe(201);
    expect(ff.status).toBe(201);
    ids.gf = gf.body.id;
    ids.ff = ff.body.id;

    const sections = [
      { floorId: ids.gf, name: 'Sarees', code: `H${suffix}-SAR` },
      { floorId: ids.gf, name: 'Menswear', code: `H${suffix}-MEN` },
      { floorId: ids.ff, name: "Women's Wear", code: `H${suffix}-WW` },
      { floorId: ids.ff, name: 'Home Furnishing', code: `H${suffix}-HF` },
    ];
    for (const s of sections) {
      const res = await admin.post('/api/store-org/sections').send({ locationId: ids.location, ...s });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      ids[s.code] = res.body.id;
    }
    ids.sarees = ids[`H${suffix}-SAR`];
    ids.homeFurnishing = ids[`H${suffix}-HF`];
  });

  it('rejects duplicate names, invalid combinations and sections on inactive floors', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');

    const dupFloor = await admin.post('/api/store-org/floors').send({ locationId: ids.location, name: 'ground floor', code: 'GF2' });
    expect(dupFloor.status).toBe(409);

    const dupSection = await admin.post('/api/store-org/sections').send({ locationId: ids.location, floorId: ids.gf, name: 'SAREES', code: `H${suffix}-SAR2` });
    expect(dupSection.status).toBe(409);

    const dav = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV'");
    const crossStore = await admin.post('/api/store-org/sections').send({ locationId: dav!.id, floorId: ids.gf, name: 'Kids Wear', code: `H${suffix}-KW` });
    expect(crossStore.status).toBe(400);

    const spare = await admin.post('/api/store-org/floors').send({ locationId: ids.location, name: 'Second Floor', code: 'SF', sortOrder: 2 });
    expect(spare.status).toBe(201);
    const off = await admin.patch(`/api/store-org/floors/${spare.body.id}`).send({ isActive: false });
    expect(off.status).toBe(200);
    const onInactive = await admin.post('/api/store-org/sections').send({ locationId: ids.location, floorId: spare.body.id, name: 'Kids Wear', code: `H${suffix}-KW` });
    expect(onInactive.status).toBe(400);
  });

  it('blocks deactivating a floor through PATCH while it still has active sections', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const res = await admin.patch(`/api/store-org/floors/${ids.gf}`).send({ isActive: false });
    expect(res.status).toBe(409);
    const floor = await queryOne<{ is_active: number }>('SELECT is_active FROM mall_floors WHERE id = ?', [ids.gf]);
    expect(Number(floor!.is_active)).toBe(1);
  });

  it('edits location, floor and section and shows the new structure in Employee Master dropdowns', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    expect((await admin.patch(`/api/employees/locations/${ids.location}`).send({ name: `Hubballi Central ${suffix}` })).status).toBe(200);
    expect((await admin.patch(`/api/store-org/floors/${ids.ff}`).send({ name: 'First Floor (Family)' })).status).toBe(200);
    expect((await admin.patch(`/api/store-org/sections/${ids.sarees}`).send({ name: 'Silk Sarees' })).status).toBe(200);

    const structure = await admin.get('/api/mall/structure');
    expect(structure.status).toBe(200);
    const floor = structure.body.floors.find((f: { id: number }) => f.id === ids.ff);
    expect(floor.name).toBe('First Floor (Family)');
    const section = structure.body.sections.find((s: { id: number }) => s.id === ids.sarees);
    expect(section.name).toBe('Silk Sarees');
    expect(section.locationId).toBe(ids.location);
    // The deactivated Second Floor is not offered.
    expect(structure.body.floors.some((f: { code: string; locationId: number }) => f.code === 'SF' && f.locationId === ids.location)).toBe(false);
  });

  it('assigns an employee to the new section, records history and filters correctly', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee'");
    const dept = await queryOne<{ id: number }>('SELECT id FROM departments WHERE is_active = 1 AND location_id IS NULL ORDER BY id LIMIT 1');
    const created = await admin.post('/api/employees').send({
      fullName: `Lakshmi Hiremath ${suffix}`,
      email: `lakshmi.${suffix}@fsm.test`,
      mobile: `98${suffix}111`,
      roleId: role!.id,
      departmentId: dept!.id,
      locationId: ids.location,
      password: 'Workforce@2026!',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    ids.employee = created.body.id;
    await execute("UPDATE employees SET status = 'active' WHERE id = ?", [ids.employee]);

    const unassigned = await admin.get(`/api/employees?locationId=${ids.location}&unassigned=section&status=active`);
    expect(unassigned.status).toBe(200);
    expect(unassigned.body.items.map((e: { id: number }) => e.id)).toContain(ids.employee);

    const exec = await admin.post('/api/store-org/assignments/execute').send({
      match: { employeeIds: [ids.employee] },
      target: { locationId: ids.location, floorId: ids.gf, sectionId: ids.sarees },
      operationType: 'single',
      reason: 'Joined Silk Sarees counter',
    });
    expect(exec.status, JSON.stringify(exec.body)).toBe(200);
    expect(exec.body.updatedCount).toBe(1);

    const inSection = await admin.get(`/api/employees?sectionId=${ids.sarees}`);
    expect(inSection.body.items.map((e: { id: number }) => e.id)).toContain(ids.employee);
    const stillUnassigned = await admin.get(`/api/employees?locationId=${ids.location}&unassigned=section&status=active`);
    expect(stillUnassigned.body.items.map((e: { id: number }) => e.id)).not.toContain(ids.employee);

    const history = await admin.get(`/api/store-org/assignments/history?employeeId=${ids.employee}`);
    expect(history.status).toBe(200);
    expect(history.body.items.length).toBeGreaterThan(0);
  });

  it('moves employees with their section when the section changes floor', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const res = await admin.patch(`/api/store-org/sections/${ids.sarees}`).send({ floorId: ids.ff });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.employeesMoved).toBe(1);
    const emp = await queryOne<{ floor_id: number; section_id: number }>('SELECT floor_id, section_id FROM employees WHERE id = ?', [ids.employee]);
    expect(Number(emp!.floor_id)).toBe(ids.ff);
    expect(Number(emp!.section_id)).toBe(ids.sarees);
  });

  it('reports dashboard totals and the location → floor → section tree', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const res = await admin.get(`/api/store-org/summary?locationId=${ids.location}`);
    expect(res.status).toBe(200);
    expect(res.body.totals.floors).toBe(2);
    expect(res.body.totals.sections).toBe(4);
    expect(res.body.totals.activeEmployees).toBe(1);
    expect(res.body.totals.withoutFloor).toBe(0);
    expect(res.body.totals.withoutSection).toBe(0);
    const loc = res.body.locations[0];
    expect(loc.floors).toHaveLength(3); // includes the inactive Second Floor
    const ff = loc.floors.find((f: { id: number }) => f.id === ids.ff);
    expect(ff.sections.find((s: { id: number }) => s.id === ids.sarees).employeeCount).toBe(1);

    const designations = await admin.get('/api/store-org/designations');
    expect(designations.status).toBe(200);
    expect(Array.isArray(designations.body.designations)).toBe(true);
  });

  it('blocks deactivating a section or location that still has active employees', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    expect((await admin.patch(`/api/store-org/sections/${ids.sarees}`).send({ isActive: false })).status).toBe(409);
    expect((await admin.patch(`/api/employees/locations/${ids.location}`).send({ isActive: false })).status).toBe(409);
    // A section with nobody in it can be deactivated and reactivated.
    expect((await admin.patch(`/api/store-org/sections/${ids.homeFurnishing}`).send({ isActive: false })).status).toBe(200);
    expect((await admin.patch(`/api/store-org/sections/${ids.homeFurnishing}`).send({ isActive: true })).status).toBe(200);
  });

  it('records who changed master data in the change log', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const res = await admin.get('/api/store-org/change-log?entityType=mall_section&pageSize=100');
    expect(res.status).toBe(200);
    const forSarees = res.body.items.filter((i: { entityId: number }) => i.entityId === ids.sarees);
    expect(forSarees.map((i: { action: string }) => i.action)).toEqual(expect.arrayContaining(['store_org.section.created', 'store_org.section.updated']));
    expect(forSarees[0].actorName).toBe('Renukaradhya M S');
  });

  it('keeps changes after signing out and back in', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    await admin.post('/api/auth/logout').set('Origin', ORIGIN);
    const again = await loginAs('renukaradhya@bsctextiles.in');
    const sections = await again.get(`/api/store-org/sections?locationId=${ids.location}`);
    expect(sections.body.sections.map((s: { name: string }) => s.name)).toEqual(expect.arrayContaining(['Silk Sarees', 'Menswear', "Women's Wear"]));
  });

  it('confines a location-restricted administrator to their own stores', async () => {
    const manager = await queryOne<{ id: number; location_id: number }>("SELECT id, location_id FROM employees WHERE email = 'ramesh.patil@bsctextiles.in'");
    scopedAdminId = manager!.id;
    const perms = await query<{ id: number }>("SELECT id FROM permissions WHERE code IN ('locations.manage', 'org.manage', 'employees.view.all')");
    for (const p of perms) {
      const existing = await queryOne('SELECT 1 AS x FROM user_permissions WHERE employee_id = ? AND permission_id = ?', [scopedAdminId, p.id]);
      if (!existing) {
        await execute("INSERT INTO user_permissions (employee_id, permission_id, effect) VALUES (?, ?, 'grant')", [scopedAdminId, p.id]);
        grantedPermissionIds.push(p.id);
      }
    }
    const scoped = await loginAs('ramesh.patil@bsctextiles.in');

    const visible = await scoped.get('/api/store-org/locations');
    const allowedIds = (visible.body.locations as { id: number }[]).map((l) => l.id);
    expect(allowedIds).not.toContain(ids.location);

    // Direct API calls against another store are refused.
    expect((await scoped.patch(`/api/employees/locations/${ids.location}`).send({ name: 'Hijacked' })).status).toBe(403);
    expect((await scoped.post('/api/store-org/floors').send({ locationId: ids.location, name: 'Rooftop', code: 'RT' })).status).toBe(403);
    expect((await scoped.patch(`/api/store-org/sections/${ids.sarees}`).send({ name: 'Hijacked' })).status).toBe(403);
    expect((await scoped.get(`/api/store-org/summary?locationId=${ids.location}`)).status).toBe(403);

    // Employee Master dropdowns only list sections from permitted stores.
    const structure = await scoped.get('/api/mall/structure');
    expect(structure.status).toBe(200);
    for (const s of structure.body.sections as { locationId: number | null }[]) {
      if (s.locationId !== null) expect(allowedIds).toContain(s.locationId);
    }

    // The change log hides other stores' floors and sections.
    const log = await scoped.get('/api/store-org/change-log?entityType=mall_section&pageSize=100');
    expect(log.status).toBe(200);
    expect(log.body.items.some((i: { entityId: number }) => i.entityId === ids.sarees)).toBe(false);
  });

  it('refuses structure changes from a plain employee', async () => {
    const staff = await loginAs('praveen.k@bsctextiles.in');
    expect((await staff.post('/api/store-org/floors').send({ locationId: ids.location, name: 'Annexe', code: 'AX' })).status).toBe(403);
    expect((await staff.patch(`/api/store-org/sections/${ids.sarees}`).send({ name: 'X' })).status).toBe(403);
    expect((await staff.post('/api/store-org/assignments/execute').send({ match: { employeeIds: [ids.employee] }, target: { sectionId: ids.sarees } })).status).toBe(403);
  });

  it('imports a section file for a store whose only floors are shared (no location of their own)', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const loc = await admin.post('/api/employees/locations').send({ name: `Shared ${suffix}`, code: `S${suffix}`, city: 'Hubballi', state: 'Karnataka' });
    expect(loc.status, JSON.stringify(loc.body)).toBe(201);
    const shared = await execute(
      "INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (NULL, ?, ?, 95, 1)",
      [`Shared Floor ${suffix}`, `SF${suffix}`],
    );
    const res = await admin
      .post('/api/store-org/sections/import-file')
      .field('floorId', 'all')
      .field('locationId', String(loc.body.id))
      .attach('file', Buffer.from(`Section Name\nSHARED IMPORT ${suffix}\n`), { filename: 'sections.csv', contentType: 'text/csv' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.createdCount).toBeGreaterThan(0);
    const row = await queryOne<{ floor_id: number; location_id: number }>('SELECT floor_id, location_id FROM mall_sections WHERE name = ?', [`SHARED IMPORT ${suffix}`]);
    expect(row).toMatchObject({ location_id: loc.body.id });
    expect((await query('SELECT id FROM mall_sections WHERE floor_id = ? AND name = ?', [shared.insertId, `SHARED IMPORT ${suffix}`])).length).toBe(1);
  });
});
