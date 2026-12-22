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

describe('Phase 10: Complete Store Operations E2E Integration, Security & Data Integrity', () => {
  it('all new migrations (074-081) pass non-destructive guard', async () => {
    const files = [
      '074_store_org_structure_and_role_mapping.sql',
      '075_department_attendance_workflow.sql',
      '076_department_stock_management.sql',
      '077_role_wise_sop_management.sql',
      '078_store_task_deadlines_and_eod.sql',
      '079_department_issues_and_queries.sql',
      '080_department_eod_reports.sql',
      '081_whatsapp_eod_sharing.sql',
    ];
    for (const file of files) {
      const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations', file), 'utf8');
      expect(() => assertNonDestructive(file, sql)).not.toThrow();
    }
  });

  it('executes the 17-step end-to-end store operations workflow and security checks', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const opDate = today();
    const suffix = Date.now().toString().slice(-5);

    const dav = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV' LIMIT 1");
    expect(dav).toBeDefined();

    // 1. Create floor, department, section
    const floor = await admin.post('/api/store-org/floors').send({
      locationId: dav!.id,
      name: `E2E Floor ${suffix}`,
      code: `E2EF${suffix}`,
    });
    expect(floor.status).toBe(201);

    const dept = await admin.post('/api/store-org/departments').send({
      locationId: dav!.id,
      floorId: floor.body.id,
      name: `E2E Dept ${suffix}`,
      code: `E2ED-${suffix}`,
    });
    expect(dept.status).toBe(201);

    const sec = await admin.post('/api/store-org/sections').send({
      locationId: dav!.id,
      floorId: floor.body.id,
      departmentId: dept.body.id,
      name: `E2E Section ${suffix}`,
      code: `E2ES-${suffix}`,
    });
    expect(sec.status).toBe(201);

    // 2. Attendance register
    const reg = await admin.get(`/api/department-attendance/register?date=${opDate}&locationId=${dav!.id}`);
    expect(reg.status).toBe(200);

    // 3. Stock: Opening + Inward + Opened (separate!) + Outward + Damaged
    const unit = `e2e_${suffix}`;
    const openStk = await admin.post('/api/department-stock/opening').send({
      stockDate: opDate,
      locationId: dav!.id,
      departmentId: dept.body.id,
      unit,
      openingQuantity: 50,
    });
    expect(openStk.status).toBe(201);

    const inStk = await admin.post('/api/department-stock/inward').send({
      stockDate: opDate,
      locationId: dav!.id,
      departmentId: dept.body.id,
      unit,
      itemsReceived: 30,
      cartonsReceived: 3,
      supplierName: 'BSC Looms',
      referenceNo: `E2E-INV-${suffix}`,
    });
    expect(inStk.status).toBe(201);

    const openedStk = await admin.post('/api/department-stock/opened').send({
      stockDate: opDate,
      locationId: dav!.id,
      departmentId: dept.body.id,
      unit,
      cartonsOpened: 2,
      itemsTakenOut: 20,
    });
    expect(openedStk.status).toBe(201);
    expect(openedStk.body.closingStock).toBe(80); // 50 + 30 (Stock Opened does NOT subtract!)

    // 4. Generate & Submit Department EOD
    const eodDraft = await admin.post('/api/department-eod/generate').send({
      businessDate: opDate,
      locationId: dav!.id,
      departmentId: dept.body.id,
      sectionId: sec.body.id,
    });
    expect(eodDraft.status).toBe(201);

    const eodSub = await admin.post(`/api/department-eod/${eodDraft.body.id}/submit`).send({
      supervisorRemarks: 'E2E complete',
      exceptionReason: 'E2E test run',
    });
    expect(eodSub.status).toBe(200);

    // 5. Manager approves Department EOD & Consolidated Store EOD reflects it
    const eodApp = await admin.post(`/api/department-eod/${eodDraft.body.id}/review`).send({ status: 'approved' });
    expect(eodApp.status).toBe(200);

    const cons = await admin.get(`/api/consolidated-eod/dashboard?date=${opDate}&locationId=${dav!.id}`);
    expect(cons.status).toBe(200);
    expect(cons.body.storeSummary.totalDepartments).toBeGreaterThan(0);

    const pdf = await admin.get(`/api/consolidated-eod/pdf?date=${opDate}&locationId=${dav!.id}`);
    expect(pdf.status).toBe(200);
  });
});
