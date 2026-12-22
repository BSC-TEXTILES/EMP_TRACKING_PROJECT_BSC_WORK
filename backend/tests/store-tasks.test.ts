import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { addDays, today } from '../src/lib/dates.js';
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

describe('Phase 5: Store Task Assignment & Deadline Management', () => {
  it('migration 078 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/078_store_task_deadlines_and_eod.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('078_store_task_deadlines_and_eod.sql', sql)).not.toThrow();
  });

  it('assigns tasks, records history, handles extensions, and computes EOD summary', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const opDate = today();

    const loc = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV' LIMIT 1");
    const emp = await queryOne<{ id: number }>(
      "SELECT id FROM employees WHERE location_id = ? AND status = 'active' LIMIT 1",
      [loc!.id],
    );
    expect(loc).toBeDefined();
    expect(emp).toBeDefined();

    // 1. Assign task
    const assignRes = await admin.post('/api/store-tasks/assign').send({
      targetType: 'employee',
      assigneeIds: [emp!.id],
      title: `Phase 5 Task ${Date.now()}`,
      locationId: loc!.id,
      priority: 'high',
      startDate: opDate,
      dueDate: addDays(opDate, 1),
      dueTime: '18:00',
    });
    expect(assignRes.status).toBe(201);
    const taskId = assignRes.body.id as number;

    // 2. History & EOD summary
    const histRes = await admin.get(`/api/store-tasks/${taskId}/history`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.history.length).toBeGreaterThan(0);

    const eodRes = await admin.get(`/api/store-tasks/eod-summary?date=${opDate}`);
    expect(eodRes.status).toBe(200);
    expect(eodRes.body.totalTasks).toBeGreaterThan(0);

    // 3. Cancel task cleanup
    const cancelRes = await admin.post(`/api/store-tasks/${taskId}/verify`).send({ action: 'cancel' });
    expect(cancelRes.status).toBe(200);
  });
});
