import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db/index.js';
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

describe('Location-Wise Department Management & Bulk Employee Assignment', () => {
  it('migration 082 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/082_bulk_org_assignment_audit.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('082_bulk_org_assignment_audit.sql', sql)).not.toThrow();
  });

  it('supports location-scoped options, duplicate dept prevention, preview, bulk execute, audit history, and rollback', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');

    const locRes = await admin.get('/api/store-org/locations');
    expect(locRes.status).toBe(200);
    const shi = locRes.body.locations.find((l: { code: string }) => l.code === 'SHI');
    const bel = locRes.body.locations.find((l: { code: string }) => l.code === 'BEL');
    expect(shi).toBeDefined();
    expect(bel).toBeDefined();

    // Location-scoped options for SHI should not include BEL-specific departments
    const optRes = await admin.get(`/api/store-org/locations/${shi.id}/options`);
    expect(optRes.status).toBe(200);
    expect(optRes.body.departments.some((d: { code: string }) => d.code === 'BEL-BILL')).toBe(false);

    // Duplicate department creation for same location should return 409
    const dupRes = await admin.post('/api/store-org/departments').send({
      name: 'Billing',
      code: 'SHI-BILL',
      locationId: shi.id,
    });
    expect(dupRes.status).toBe(409);

    // Preview & Execute bulk assignment on SHI employees only
    const shiEmpsRes = await admin.get(`/api/store-org/employees?locationId=${shi.id}&status=active`);
    expect(shiEmpsRes.status).toBe(200);
    if (shiEmpsRes.body.employees.length > 0 && optRes.body.departments.length > 0) {
      const targetDept = optRes.body.departments[0];
      const empId = shiEmpsRes.body.employees[0].id;

      const previewRes = await admin.post('/api/store-org/assignments/preview').send({
        match: { employeeIds: [empId], locationId: shi.id },
        target: { departmentId: targetDept.id },
        operationType: 'bulk',
        reason: 'Automated test bulk assignment',
      });
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.totalMatched).toBe(1);

      const execRes = await admin.post('/api/store-org/assignments/execute').send({
        match: { employeeIds: [empId], locationId: shi.id },
        target: { departmentId: targetDept.id },
        operationType: 'bulk',
        reason: 'Automated test bulk assignment',
      });
      expect(execRes.status).toBe(200);

      if (execRes.body.updatedCount > 0 && execRes.body.bulkBatchId) {
        const histRes = await admin.get(`/api/store-org/assignments/history?bulkBatchId=${execRes.body.bulkBatchId}`);
        expect(histRes.status).toBe(200);
        expect(histRes.body.items.length).toBeGreaterThan(0);

        const rbRes = await admin.post('/api/store-org/assignments/rollback').send({
          bulkBatchId: execRes.body.bulkBatchId,
          reason: 'Automated test rollback',
        });
        expect(rbRes.status).toBe(200);
        expect(rbRes.body.rolledBackCount).toBe(execRes.body.updatedCount);
      }
    }
  });
});
