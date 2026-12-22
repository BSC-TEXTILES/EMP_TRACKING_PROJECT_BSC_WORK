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

describe('Phase 2: Department-Wise Attendance Management', () => {
  it('migration 075 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/075_department_attendance_workflow.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('075_department_attendance_workflow.sql', sql)).not.toThrow();
  });

  it('supports register, bulk mark, submit, correction workflow, history, and management summary', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const opDate = today();

    const reg = await admin.get(`/api/department-attendance/register?date=${opDate}`);
    expect(reg.status).toBe(200);
    expect(reg.body.summary).toBeDefined();
    expect(reg.body.records.length).toBeGreaterThan(0);

    const firstEmp = reg.body.records[0];

    // Individual mark (Half Day with remark)
    const markRes = await admin.post('/api/department-attendance/mark').send({
      date: opDate,
      entries: [{ employeeId: firstEmp.employeeId, status: 'half_day', notes: 'Morning shift only' }],
    });
    expect(markRes.status).toBe(200);

    // Verify persisted in existing `attendance` table
    const attRow = await queryOne<{ status: string; notes: string | null }>(
      'SELECT status, notes FROM attendance WHERE employee_id = ? AND work_date = ?',
      [firstEmp.employeeId, opDate],
    );
    expect(attRow?.status).toBe('half_day');
    expect(attRow?.notes).toBe('Morning shift only');

    // Submit daily register
    const subRes = await admin.post('/api/department-attendance/submit').send({
      date: opDate,
      notes: 'Phase 2 test submission',
    });
    expect(subRes.status).toBe(201);

    // Request and approve correction
    const corrReq = await admin.post('/api/department-attendance/corrections').send({
      employeeId: firstEmp.employeeId,
      workDate: opDate,
      requestedStatus: 'present',
      reason: 'Worked full shift after approval',
    });
    expect(corrReq.status).toBe(201);

    const corrRev = await admin.post(`/api/department-attendance/corrections/${corrReq.body.id}/review`).send({
      approve: true,
      note: 'Verified with floor supervisor',
    });
    expect(corrRev.status).toBe(200);

    // History & Management summary
    const histRes = await admin.get(`/api/department-attendance/history?from=${opDate}&to=${opDate}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.records.length).toBeGreaterThan(0);

    const mgmtRes = await admin.get(`/api/department-attendance/management-summary?date=${opDate}`);
    expect(mgmtRes.status).toBe(200);
    expect(mgmtRes.body.overall.total).toBeGreaterThan(0);
    expect(Array.isArray(mgmtRes.body.departments)).toBe(true);
  });
});
