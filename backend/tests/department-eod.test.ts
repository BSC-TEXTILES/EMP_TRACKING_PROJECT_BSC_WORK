import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { today } from '../src/lib/dates.js';
import { createApp } from '../src/index.js';
import { clearEodReports } from './helpers.js';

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

describe('Phase 7: Automated Department-Wise EOD Report', () => {
  it('migration 080 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/080_department_eod_reports.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('080_department_eod_reports.sql', sql)).not.toThrow();
  });

  it('auto-collects operational data, locks on submit, supports revision, and exports PDF', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const businessDate = today();

    const loc = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV' LIMIT 1");
    const dept = await queryOne<{ id: number }>('SELECT id FROM departments WHERE location_id = ? LIMIT 1', [loc!.id]);
    expect(loc).toBeDefined();
    expect(dept).toBeDefined();
    await clearEodReports(dept!.id, businessDate);

    // 1. Generate draft
    const genRes = await admin.post('/api/department-eod/generate').send({
      businessDate,
      locationId: loc!.id,
      departmentId: dept!.id,
    });
    expect(genRes.status).toBe(201);
    const eodId = genRes.body.id as number;
    expect(genRes.body.data.attendance).toBeDefined();
    expect(genRes.body.data.stock).toBeDefined();
    expect(genRes.body.data.sop).toBeDefined();
    expect(genRes.body.data.tasks).toBeDefined();

    // 2. Submit with exception reason if warnings exist
    const subRes = await admin.post(`/api/department-eod/${eodId}/submit`).send({
      supervisorRemarks: 'All floor operations reviewed.',
      exceptionReason: 'Automated test submission',
    });
    expect(subRes.status).toBe(200);

    // 3. Locked report cannot regenerate draft
    const lockedRes = await admin.post('/api/department-eod/generate').send({
      businessDate,
      locationId: loc!.id,
      departmentId: dept!.id,
    });
    expect(lockedRes.status).toBe(409);

    // 4. Approve & export PDF
    const revRes = await admin.post(`/api/department-eod/${eodId}/review`).send({ status: 'approved', note: 'Verified' });
    expect(revRes.status).toBe(200);

    const pdfRes = await admin.get(`/api/department-eod/${eodId}/pdf`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
  });
});
