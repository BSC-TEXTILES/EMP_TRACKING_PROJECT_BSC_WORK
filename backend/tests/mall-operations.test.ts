import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';
import { today } from '../src/lib/dates.js';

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

describe('Mall Operations, Attendance Register, Floor Checklist, Stock, Sales & RBAC', () => {
  it('allows admin to view overview, manage attendance, checklist SOP, stock, sales, and export reports', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const opDate = today();

    // 1. Overview
    const ov = await admin.get('/api/mall/overview');
    expect(ov.status).toBe(200);
    expect(ov.body.operationalDate).toBe(opDate);
    expect(ov.body.isEmployeeOnly).toBe(false);
    expect(ov.body.cards.activeEmployees).toBeGreaterThan(0);

    // 2. Structure (floors, sections, designations, locations)
    const struct = await admin.get('/api/mall/structure');
    expect(struct.status).toBe(200);
    expect(struct.body.floors.length).toBeGreaterThan(0);
    expect(struct.body.locations.length).toBeGreaterThan(0);
    const floorId = struct.body.floors[0].id;
    const locationId = struct.body.locations[0].id;

    // 3. Attendance Register (mark present, save again without duplicate)
    const regBefore = await admin.get(`/api/mall/attendance-register?date=${opDate}`);
    expect(regBefore.status).toBe(200);
    expect(regBefore.body.canEdit).toBe(true);
    const firstEmp = regBefore.body.records[0];
    expect(firstEmp).toBeDefined();

    const saveAtt = await admin.post('/api/mall/attendance-register').send({
      date: opDate,
      entries: [{ employeeId: firstEmp.employeeId, status: 'present' }],
    });
    expect(saveAtt.status).toBe(200);

    const saveAttAgain = await admin.post('/api/mall/attendance-register').send({
      date: opDate,
      entries: [{ employeeId: firstEmp.employeeId, status: 'absent' }],
    });
    expect(saveAttAgain.status).toBe(200);

    // 3b. Monthly P/A matrix reads the same attendance table the register writes to
    const monthly = await admin.get(`/api/mall/attendance/monthly?month=${opDate.slice(0, 7)}`);
    expect(monthly.status, JSON.stringify(monthly.body)).toBe(200);
    const monthlyRow = monthly.body.rows.find((r: { employeeId: number }) => r.employeeId === firstEmp.employeeId);
    expect(monthlyRow).toBeDefined();
    expect(monthlyRow.days[Number(opDate.slice(8, 10))].code).toBe('A');

    // 4. Daily Floor Audit Checklist (Morning & Night SOP + Add Task + Compliance Score)
    const addTask = await admin.post('/api/mall/sop-tasks').send({
      title: 'Verify fire extinguisher pressure gauge',
      description: 'Check green zone on all floor extinguishers',
      department: 'General Operations',
      shift: 'morning',
      sortOrder: 99,
    });
    expect(addTask.status).toBe(201);

    const checklist = await admin.get(`/api/mall/checklist?date=${opDate}&floorId=${floorId}&shift=morning`);
    expect(checklist.status).toBe(200);
    expect(checklist.body.tasks.length).toBeGreaterThan(0);

    const items = checklist.body.tasks.map((t: { sopTaskId: number }, idx: number) =>
      idx === 0
        ? { sopTaskId: t.sopTaskId, status: 'need_action', notes: 'Needs immediate replacement', priority: 'medium', correctiveAction: 'Replace unit', dueDate: opDate, assignedDepartment: 'Maintenance' }
        : idx === 1
          ? { sopTaskId: t.sopTaskId, status: 'na', naReason: 'Not applicable today' }
          : { sopTaskId: t.sopTaskId, status: 'compliant' },
    );
    const submitChecklist = await admin.post('/api/mall/checklist').send({
      auditDate: opDate,
      floorId,
      shift: 'morning',
      locationId,
      items,
      declaration: true,
    });
    expect(submitChecklist.status, JSON.stringify(submitChecklist.body)).toBe(200);
    const applicable = items.length - 1;
    const expectedScore = Math.round(((items.length - 2) / applicable) * 10000) / 100;
    expect(submitChecklist.body.summary.score).toBe(expectedScore);

    const savedReports = await admin.get('/api/mall/checklist/reports');
    expect(savedReports.status).toBe(200);
    expect(savedReports.body.reports.length).toBeGreaterThan(0);

    // 5. Stock Management (create, receive, issue, prevent negative stock)
    const createStock = await admin.post('/api/mall/stock').send({
      locationId,
      floorId,
      sku: 'BSC-SAREE-001',
      name: 'Kanjivaram Silk Saree',
      category: 'Sarees & Ethnic',
      unit: 'pcs',
      openingQty: 10,
      unitPrice: 4500,
      reorderLevel: 3,
    });
    expect(createStock.status).toBe(201);
    const itemId = createStock.body.id;

    const receive = await admin.post(`/api/mall/stock/${itemId}/movement`).send({
      movementType: 'received',
      quantity: 5,
      referenceNo: 'GRN-1001',
    });
    expect(receive.status).toBe(200);
    expect(receive.body.currentQty).toBe(15);

    const overIssue = await admin.post(`/api/mall/stock/${itemId}/movement`).send({
      movementType: 'issued',
      quantity: 99,
    });
    expect(overIssue.status).toBe(400);

    // 6. Sales Management (create sale + duplicate bill check)
    const createSale = await admin.post('/api/mall/sales').send({
      locationId,
      floorId,
      billNumber: 'INV-2026-0001',
      saleDate: opDate,
      customerName: 'Lakshmi Devi',
      paymentMethod: 'upi',
      amount: 5000,
      discountAmount: 500,
      itemsCount: 2,
    });
    expect(createSale.status).toBe(201);
    expect(createSale.body.netAmount).toBe(4500);

    const dupSale = await admin.post('/api/mall/sales').send({
      locationId,
      floorId,
      billNumber: 'INV-2026-0001',
      saleDate: opDate,
      paymentMethod: 'cash',
      amount: 1000,
    });
    expect(dupSale.status).toBe(409);

    // 7. Reports Export (CSV, Excel, PDF)
    const csvRes = await admin.get(`/api/mall/reports/export?reportType=sales&fromDate=${opDate}&toDate=${opDate}&format=csv`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('INV-2026-0001');

    const excelRes = await admin.get(`/api/mall/reports/export?reportType=stock&fromDate=${opDate}&toDate=${opDate}&format=excel`);
    expect(excelRes.status).toBe(200);
    expect(excelRes.headers['content-type']).toContain('spreadsheetml');

    const pdfRes = await admin.get(`/api/mall/reports/export?reportType=checklist&fromDate=${opDate}&toDate=${opDate}&format=pdf`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');

    // 8. Employee Data Import (template + CSV/Excel import + history)
    const tmplRes = await admin.get('/api/mall/employees/import/template');
    expect(tmplRes.status).toBe(200);
    expect(tmplRes.headers['content-type']).toContain('spreadsheetml');

    const csvPayload = [
      'EmployeeCode,FullName,Email,Mobile,Role,Department,Designation,Location,Floor,Section,JoiningDate,EmploymentType,Status',
      `EMP-IMP-901,Kavya Shetty,kavya.imp901@bsctextiles.in,9845012345,employee,Sales & Floor,Sales Executive,,GF,SAREES,${opDate},full_time,active`,
    ].join('\n');
    const impRes = await admin
      .post('/api/mall/employees/import')
      .field('locationId', String(locationId))
      .attach('file', Buffer.from(csvPayload, 'utf8'), 'employees.csv');
    expect(impRes.status, JSON.stringify(impRes.body)).toBe(200);
    expect(impRes.body.importedRows).toBe(1);
    expect(impRes.body.createdCount).toBe(1);

    const importedEmp = await queryOne<{ id: number; full_name: string }>(
      "SELECT id, full_name FROM employees WHERE employee_code = 'EMP-IMP-901'",
    );
    expect(importedEmp?.full_name).toBe('Kavya Shetty');

    const histRes = await admin.get('/api/mall/employees/import/history');
    expect(histRes.status).toBe(200);
    expect(histRes.body.batches.length).toBeGreaterThan(0);
  });

  it('strictly restricts employee-only accounts to self data and blocks admin/stock/sales/reports APIs', async () => {
    const empRow = await queryOne<{ id: number; email: string }>(
      `SELECT e.id, e.email FROM employees e
       JOIN roles r ON r.id = e.role_id
       WHERE r.slug = 'employee' AND e.status = 'active' LIMIT 1`,
    );
    expect(empRow).toBeDefined();
    const emp = await loginAs(empRow!.email);

    const ov = await emp.get('/api/mall/overview');
    expect(ov.status).toBe(200);
    expect(ov.body.isEmployeeOnly).toBe(true);
    expect(ov.body.cards.todaySales).toBe(0);
    expect(ov.body.cards.todayStockValue).toBe(0);

    // Cannot view full employee master
    const empList = await emp.get('/api/employees');
    expect(empList.status).toBe(200);
    expect(empList.body.items.length).toBe(1);
    expect(empList.body.items[0].id).toBe(empRow!.id);

    // Cannot view another employee's profile
    const otherRow = await queryOne<{ id: number }>(
      'SELECT id FROM employees WHERE id <> ? AND status = "active" LIMIT 1',
      [empRow!.id],
    );
    if (otherRow) {
      const otherDetail = await emp.get(`/api/employees/${otherRow.id}`);
      expect(otherDetail.status).toBe(403);
    }

    // Cannot edit attendance register
    const attSave = await emp.post('/api/mall/attendance-register').send({
      date: today(),
      entries: [{ employeeId: empRow!.id, status: 'present' }],
    });
    expect(attSave.status).toBe(403);

    // Cannot access stock, sales, or consolidated reports
    expect((await emp.get('/api/mall/stock')).status).toBe(403);
    expect((await emp.get('/api/mall/sales')).status).toBe(403);
    expect((await emp.get(`/api/mall/reports/preview?reportType=sales&fromDate=${today()}&toDate=${today()}`)).status).toBe(403);

    // Cannot create SOP tasks
    expect((await emp.post('/api/mall/sop-tasks').send({
      title: 'Unauthorized task',
      department: 'General Operations',
      shift: 'morning',
    })).status).toBe(403);
  });
});
