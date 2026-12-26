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

describe('User Access location hierarchy, trigger rules and QR management', () => {
  it('adds Manage permission, keeps View dependency and applies immediately', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const emp = await queryOne<{ id: number; email: string }>(
      `SELECT e.id, e.email FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'employee' AND e.status = 'active' LIMIT 1`,
    );
    expect(emp).toBeDefined();
    const agent = await loginAs(emp!.email);
    const profile = await admin.get(`/api/user-access/employees/${emp!.id}`);
    expect(profile.status).toBe(200);
    expect(profile.body.catalog.some((c: { key: string }) => c.key === 'qr_management')).toBe(true);
    const catalog = profile.body.catalog as { key: string }[];
    const stockOnly = catalog.map((c) => ({
      moduleKey: c.key, view: c.key === 'stock_management', create: false, edit: false, delete: false, export: false, approve: false,
      manage: c.key === 'stock_management',
    }));
    const save = await admin.put(`/api/user-access/employees/${emp!.id}`).send({
      permissionMode: 'custom', fullProjectAccess: false, idCardMode: 'none', modules: stockOnly,
      allLocations: false, locationIds: profile.body.storeAccess.locationIds, floorIds: [], sectionIds: [],
    });
    expect(save.status).toBe(200);
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.permissions).toContain('stock.view');
    expect(me.body.user.permissions).toContain('stock.manage');

    // Removing View must remove dependent permissions.
    const withoutView = stockOnly.map((m) => ({ ...m, view: false }));
    await admin.put(`/api/user-access/employees/${emp!.id}`).send({
      permissionMode: 'custom', fullProjectAccess: false, idCardMode: 'none', modules: withoutView,
      allLocations: false, locationIds: [], floorIds: [], sectionIds: [],
    });
    const meAfter = await agent.get('/api/auth/me');
    expect(meAfter.body.user.permissions).not.toContain('stock.view');
    expect(meAfter.body.user.permissions).not.toContain('stock.manage');

    // Back to role defaults so this test leaves no lasting override.
    await admin.put(`/api/user-access/employees/${emp!.id}`).send({
      permissionMode: 'role_default', fullProjectAccess: false, idCardMode: 'none', modules: catalog.map((c) => ({
        moduleKey: c.key, view: false, create: false, edit: false, delete: false, export: false, approve: false, manage: false,
      })),
    });
  });

  it('creates, validates, updates and executes backend trigger rules with execution history', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const emp = await queryOne<{ id: number; full_name: string; email: string; role_slug: string }>(
      `SELECT e.id, e.full_name, e.email, r.slug AS role_slug FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'employee' AND e.status = 'active' LIMIT 1`,
    );
    const runId = Date.now().toString(36);
    const payload = {
      name: `Audit permission save ${runId}`,
      eventType: 'permission.saved',
      userId: emp!.id,
      actions: ['refresh_permissions', 'audit'],
      recipients: ['user:self'],
      conditions: {},
      isEnabled: true,
    };
    const created = await admin.post('/api/user-access/trigger-rules').send(payload);
    expect(created.status).toBe(201);
    const ruleId = created.body.id as number;

    // Duplicate rule names are rejected.
    const duplicate = await admin.post('/api/user-access/trigger-rules').send(payload);
    expect(duplicate.status).toBe(409);

    const invalid = await admin.post('/api/user-access/trigger-rules').send({ ...payload, name: `Invalid ${runId}`, actions: [] });
    expect(invalid.status).toBe(400);

    const profile = await admin.get(`/api/user-access/employees/${emp!.id}`);
    const catalog = profile.body.catalog as { key: string }[];
    const saved = await admin.put(`/api/user-access/employees/${emp!.id}`).send({
      permissionMode: 'role_default', fullProjectAccess: false, idCardMode: 'none', modules: catalog.map((c) => ({
        moduleKey: c.key, view: false, create: false, edit: false, delete: false, export: false, approve: false, manage: false,
      })),
    });
    expect(saved.status).toBe(200);

    const triggers = await admin.get('/api/user-access/trigger-rules');
    expect(triggers.status).toBe(200);
    const executed = (triggers.body.runs as { ruleId: number; status: string }[]).some((run) => run.ruleId === ruleId && run.status === 'executed');
    expect(executed).toBe(true);

    const updated = await admin.put(`/api/user-access/trigger-rules/${ruleId}`).send({ ...payload, name: `Disabled rule ${runId}`, isEnabled: false });
    expect(updated.status).toBe(200);
    expect(updated.body.isEnabled).toBe(false);
    const removed = await admin.delete(`/api/user-access/trigger-rules/${ruleId}`);
    expect(removed.status).toBe(200);
  });

  it('generates QR codes for new floors and sections, serves a public directory without employee data, and revokes old codes', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const runId = Date.now().toString(36);
    const locations = await admin.get('/api/employees/locations');
    const dav = (locations.body.locations as { id: number; code: string }[]).find((l) => l.code === 'DAV') ?? locations.body.locations[0];
    expect(dav).toBeDefined();

    const floor = await admin.post('/api/mall/floors').send({ locationId: dav.id, name: `Test Floor ${runId}`, code: `TF${runId}`.slice(0, 20), sortOrder: 9 });
    expect(floor.status, JSON.stringify(floor.body)).toBe(201);
    const section = await admin.post('/api/mall/sections').send({ floorId: floor.body.id, name: `Test Section ${runId}`, code: `TS${runId}`.slice(0, 20) });
    expect(section.status, JSON.stringify(section.body)).toBe(201);

    const list = await admin.get('/api/qr');
    expect(list.status).toBe(200);
    const floorQr = (list.body.items as { id: number; entityType: string; entityId: number; code: string; scanUrl: string }[])
      .find((q) => q.entityType === 'floor' && q.entityId === floor.body.id);
    const sectionQr = (list.body.items as { id: number; entityType: string; entityId: number; code: string; scanUrl: string }[])
      .find((q) => q.entityType === 'section' && q.entityId === section.body.id);
    expect(floorQr).toBeDefined();
    expect(sectionQr).toBeDefined();

    // Public scan works without login and contains only the approved structure.
    const scan = await request(app).get(`/api/qr/public/${sectionQr!.code}`);
    expect(scan.status).toBe(200);
    expect(scan.body.location.id).toBe(dav.id);
    expect(scan.body.floors).toHaveLength(1);
    expect(scan.body.floors[0].sections.some((s: { id: number }) => s.id === section.body.id)).toBe(true);
    expect(JSON.stringify(scan.body)).not.toContain(empMarker());
    expect(scan.body).not.toHaveProperty('employees');

    const png = await admin.get(`/api/qr/${floorQr!.id}/image?format=png`);
    expect(png.status).toBe(200);
    expect(String(png.headers['content-type'])).toContain('image/png');
    const svg = await admin.get(`/api/qr/${floorQr!.id}/image?format=svg`);
    expect(svg.status).toBe(200);
    expect(String(svg.headers['content-type'])).toContain('image/svg+xml');
    const pdf = await admin.get(`/api/qr/${floorQr!.id}/image?format=pdf&download=1`);
    expect(pdf.status).toBe(200);
    expect(String(pdf.headers['content-type'])).toContain('application/pdf');

    const regenerated = await admin.post(`/api/qr/${floorQr!.id}/regenerate`);
    expect(regenerated.status).toBe(200);
    expect(regenerated.body.code).not.toBe(floorQr!.code);
    expect((await request(app).get(`/api/qr/public/${floorQr!.code}`)).status).toBe(404);
    expect((await request(app).get(`/api/qr/public/${regenerated.body.code}`)).status).toBe(200);

    const revoked = await admin.patch(`/api/qr/${sectionQr!.id}/status`).send({ status: 'revoked' });
    expect(revoked.status).toBe(200);
    expect((await request(app).get(`/api/qr/public/${sectionQr!.code}`)).status).toBe(404);

    const history = await admin.get('/api/qr/history/all');
    expect(history.status).toBe(200);
    expect((history.body.items as { qrId: number }[]).some((row) => row.qrId === sectionQr!.id)).toBe(true);
  });

  it('enforces assigned floor and section scope in User Access and profile access', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const runId = Date.now().toString(36);
    const locations = await admin.get('/api/employees/locations');
    const dav = (locations.body.locations as { id: number; code: string }[]).find((l) => l.code === 'DAV') ?? locations.body.locations[0];
    const floor = await admin.post('/api/mall/floors').send({ locationId: dav.id, name: `Scope Floor ${runId}`, code: `SF${runId}`.slice(0, 20), sortOrder: 8 });
    expect(floor.status).toBe(201);
    const section = await admin.post('/api/mall/sections').send({ floorId: floor.body.id, name: `Scope Section ${runId}`, code: `SS${runId}`.slice(0, 20) });
    expect(section.status).toBe(201);

    const manager = await queryOne<{ id: number; email: string }>(
      `SELECT e.id, e.email FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.status = 'active' AND r.level >= 50 AND r.level < 80 AND r.slug <> 'super_admin' ORDER BY e.id LIMIT 1`,
    );
    expect(manager).toBeDefined();
    const target = await queryOne<{ id: number; email: string; location_id: number | null; floor_id: number | null; section_id: number | null }>(
      `SELECT e.id, e.email, e.location_id, e.floor_id, e.section_id FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.status = 'active' AND e.id NOT IN (?, ?) ORDER BY r.level ASC, e.id ASC LIMIT 1`,
      [manager!.id, 1],
    );
    expect(target).toBeDefined();
    const outsider = await queryOne<{ id: number }>(
      `SELECT id FROM employees WHERE status = 'active' AND id NOT IN (?, ?) ORDER BY id DESC LIMIT 1`,
      [manager!.id, target!.id],
    );
    expect(outsider).toBeDefined();

    await execute('DELETE FROM employee_floor_access WHERE employee_id = ?', [manager!.id]);
    await execute('DELETE FROM employee_section_access WHERE employee_id = ?', [manager!.id]);
    await execute('INSERT INTO employee_floor_access (employee_id, floor_id) VALUES (?, ?)', [manager!.id, floor.body.id]);
    await execute('INSERT INTO employee_section_access (employee_id, section_id) VALUES (?, ?)', [manager!.id, section.body.id]);
    await execute('UPDATE employees SET location_id = ?, floor_id = ?, section_id = ? WHERE id = ?', [dav.id, floor.body.id, section.body.id, target!.id]);
    try {
      const agent = await loginAs(manager!.email);
      const list = await agent.get('/api/user-access/employees?pageSize=100');
      expect(list.status).toBe(200);
      const ids = (list.body.employees as { id: number }[]).map((row) => row.id);
      expect(ids).toContain(target!.id);
      expect(ids).not.toContain(outsider!.id);
      expect((await agent.get(`/api/user-access/employees/${target!.id}`)).status).toBe(200);
      expect((await agent.get(`/api/user-access/employees/${outsider!.id}`)).status).toBe(403);
    } finally {
      await execute('DELETE FROM employee_floor_access WHERE employee_id = ?', [manager!.id]);
      await execute('DELETE FROM employee_section_access WHERE employee_id = ?', [manager!.id]);
      await execute('UPDATE employees SET location_id = ?, floor_id = ?, section_id = ? WHERE id = ?', [target!.location_id, target!.floor_id, target!.section_id, target!.id]);
    }
  });

  it('blocks ordinary employees from QR and trigger-rule management', async () => {
    const emp = await queryOne<{ email: string }>(
      `SELECT e.email FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'employee' AND e.status = 'active' LIMIT 1`,
    );
    const agent = await loginAs(emp!.email);
    expect((await agent.get('/api/qr')).status).toBe(403);
    expect((await agent.get('/api/user-access/trigger-rules')).status).toBe(403);
  });
});

function empMarker(): string {
  return 'employee_code';
}
