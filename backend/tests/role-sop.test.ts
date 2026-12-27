import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { today } from '../src/lib/dates.js';
import { createApp } from '../src/index.js';
import { addEmployee, signIn, storeId } from './helpers.js';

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

describe('Phase 4: Role-Wise SOP & Daily Checklist Management', () => {
  it('migration 077 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/077_role_wise_sop_management.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('077_role_wise_sop_management.sql', sql)).not.toThrow();
  });

  it('allows admin to configure SOP templates, execute SOPs, and monitor/verify submissions', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const sopDate = today();

    // 1. List seeded templates
    const tplList = await admin.get('/api/role-sop/templates');
    expect(tplList.status).toBe(200);
    expect(tplList.body.templates.length).toBeGreaterThanOrEqual(70);

    // 2. Create a configurable SOP template
    const created = await admin.post('/api/role-sop/templates').send({
      title: `Custom SOP ${Date.now()}`,
      category: 'Floor Operations Manager',
      shift: 'morning',
      timeSlot: '09:30 - 10:00',
      deadlineTime: '10:00:00',
      audience: 'everyone',
    });
    expect(created.status).toBe(201);
    const templateId = created.body.id as number;

    // 3. Dashboard & Execute
    const dash = await admin.get(`/api/role-sop/dashboard?date=${sopDate}`);
    expect(dash.status).toBe(200);
    expect(dash.body.summary).toBeDefined();

    // The Super Admin sees the work of others and gets none.
    expect((await admin.post('/api/role-sop/execute').send({ sopDate, templateId, status: 'completed' })).status).toBe(403);

    const worker = await signIn(app, (await addEmployee('employee', { location: await storeId('DAV') })).email);
    const execRes = await worker.post('/api/role-sop/execute').send({
      sopDate,
      templateId,
      status: 'completed',
      remarks: 'Verified and completed',
    });
    expect(execRes.status).toBe(200);

    // 4. Manager monitor
    const mon = await admin.get(`/api/role-sop/monitor?date=${sopDate}`);
    expect(mon.status).toBe(200);
    expect(mon.body.submissions.length).toBeGreaterThan(0);

    // Cleanup
    await admin.delete(`/api/role-sop/templates/${templateId}`);
  });
});
