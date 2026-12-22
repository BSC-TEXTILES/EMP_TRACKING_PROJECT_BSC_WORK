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

describe('Phase 3: Department-Wise Daily Stock Management', () => {
  it('migration 076 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/076_department_stock_management.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('076_department_stock_management.sql', sql)).not.toThrow();
  });

  it('keeps Opening Stock Balance and Stock Opened separate, enforces Closing Stock formula, and rejects invalid entries', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const stockDate = today();

    const loc = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV' LIMIT 1");
    const dept = await queryOne<{ id: number }>('SELECT id FROM departments WHERE location_id = ? LIMIT 1', [loc!.id]);
    expect(loc).toBeDefined();
    expect(dept).toBeDefined();

    const unit = `pcs_${Date.now().toString().slice(-4)}`;

    // 1. Opening Stock Balance = 100
    const openRes = await admin.post('/api/department-stock/opening').send({
      stockDate,
      locationId: loc!.id,
      departmentId: dept!.id,
      unit,
      openingQuantity: 100,
    });
    expect(openRes.status).toBe(201);
    expect(openRes.body.closingStock).toBe(100);

    // 2. Stock Inward = +50 items, 5 cartons
    const refNo = `INV-${Date.now()}`;
    const inRes = await admin.post('/api/department-stock/inward').send({
      stockDate,
      locationId: loc!.id,
      departmentId: dept!.id,
      unit,
      itemsReceived: 50,
      cartonsReceived: 5,
      supplierName: 'Kanchipuram Looms',
      referenceNo: refNo,
    });
    expect(inRes.status).toBe(201);
    expect(inRes.body.closingStock).toBe(150);

    // Reject duplicate inward reference number
    const dupIn = await admin.post('/api/department-stock/inward').send({
      stockDate,
      locationId: loc!.id,
      departmentId: dept!.id,
      unit,
      itemsReceived: 10,
      cartonsReceived: 1,
      supplierName: 'Kanchipuram Looms',
      referenceNo: refNo,
    });
    expect(dupIn.status).toBe(409);

    // 3. Stock Opened = 3 cartons, 30 items taken out -> MUST NOT subtract from closingStock (still 150!)
    const openedRes = await admin.post('/api/department-stock/opened').send({
      stockDate,
      locationId: loc!.id,
      departmentId: dept!.id,
      unit,
      cartonsOpened: 3,
      itemsTakenOut: 30,
      remarks: 'Opened for floor display',
    });
    expect(openedRes.status).toBe(201);
    expect(openedRes.body.cartonsOpened).toBe(3);
    expect(openedRes.body.closingStock).toBe(150);

    // 4. Stock Outward = 20 -> closing = 130
    const outRes = await admin.post('/api/department-stock/outward').send({
      stockDate,
      locationId: loc!.id,
      departmentId: dept!.id,
      unit,
      quantity: 20,
      destinationName: 'Shivamogga Store',
      referenceNo: `TR-${Date.now()}`,
    });
    expect(outRes.status).toBe(201);
    expect(outRes.body.closingStock).toBe(130);

    // 5. Damaged Stock = 5 -> closing = 125
    const dmgRes = await admin.post('/api/department-stock/damaged').send({
      stockDate,
      locationId: loc!.id,
      departmentId: dept!.id,
      unit,
      quantity: 5,
      damageReason: 'Water stain during transit',
    });
    expect(dmgRes.status).toBe(201);
    expect(dmgRes.body.closingStock).toBe(125);

    // 6. Reject outward > available closing stock (125)
    const overOut = await admin.post('/api/department-stock/outward').send({
      stockDate,
      locationId: loc!.id,
      departmentId: dept!.id,
      unit,
      quantity: 200,
      destinationName: 'Belagavi Store',
      referenceNo: `TR-OVER-${Date.now()}`,
    });
    expect(overOut.status).toBe(400);

    // 7. Verify Excel & PDF exports succeed
    const xlsxRes = await admin.get(`/api/department-stock/export/excel?from=${stockDate}&to=${stockDate}`);
    expect(xlsxRes.status).toBe(200);
    const pdfRes = await admin.get(`/api/department-stock/export/pdf?from=${stockDate}&to=${stockDate}`);
    expect(pdfRes.status).toBe(200);
  });
});
