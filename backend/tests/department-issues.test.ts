import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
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

describe('Phase 6: Department Issues & Query Management', () => {
  it('migration 079 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/079_department_issues_and_queries.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('079_department_issues_and_queries.sql', sql)).not.toThrow();
  });

  it('supports department issues, escalation flags, queries with replies, and EOD summary', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const opDate = today();

    const loc = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV' LIMIT 1");
    expect(loc).toBeDefined();

    // 1. Raise Critical Issue
    const issRes = await admin.post('/api/department-issues/issues').send({
      title: `Billing POS Down ${Date.now()}`,
      description: 'Counter 2 scanner not responding',
      category: 'Billing',
      locationId: loc!.id,
      priority: 'critical',
      expectedResolutionDate: opDate,
    });
    expect(issRes.status).toBe(201);

    // 2. Raise Query & Reply
    const qRes = await admin.post('/api/department-issues/queries').send({
      locationId: loc!.id,
      targetRole: 'store_manager',
      subject: `Shift Timing Query ${Date.now()}`,
      question: 'Can we extend evening billing shift by 30 mins for festival?',
    });
    expect(qRes.status).toBe(201);

    const replyRes = await admin.post(`/api/department-issues/queries/${qRes.body.id}/reply`).send({
      message: 'Approved for this weekend.',
      status: 'answered',
    });
    expect(replyRes.status).toBe(201);

    // 3. Dashboard & EOD
    const dashRes = await admin.get(`/api/department-issues/dashboard?date=${opDate}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.escalations.critical).toBeGreaterThan(0);
    expect(dashRes.body.eod.unresolvedIssues.length).toBeGreaterThan(0);
  });
});
