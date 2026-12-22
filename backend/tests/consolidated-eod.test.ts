import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, queryOne } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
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

describe('Phase 8: Consolidated Store EOD Management Dashboard', () => {
  it('consolidates store summary, department table, missing reports, drill-down, and consolidated PDF', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const opDate = today();

    const dash = await admin.get(`/api/consolidated-eod/dashboard?date=${opDate}`);
    expect(dash.status).toBe(200);
    expect(dash.body.storeSummary.totalDepartments).toBeGreaterThan(0);
    expect(Array.isArray(dash.body.departments)).toBe(true);
    expect(dash.body.missingReports).toBeDefined();
    expect(Array.isArray(dash.body.storeComparison)).toBe(true);

    const firstDept = dash.body.departments[0];
    if (firstDept) {
      const drill = await admin.get(`/api/consolidated-eod/department/${firstDept.departmentId}?date=${opDate}`);
      expect(drill.status).toBe(200);
    }

    const loc = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV' LIMIT 1");
    const pdfRes = await admin.get(`/api/consolidated-eod/pdf?date=${opDate}&locationId=${loc!.id}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
  });
});
