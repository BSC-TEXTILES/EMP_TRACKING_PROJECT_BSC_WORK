import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/index.js';
import { execute, query } from '../src/db/index.js';
import { today } from '../src/lib/dates.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
let dav: number;
let bel: number;
let saree: Unit;
let kids: Unit;
const who: Record<string, { id: number; agent: Agent }> = {};
const staff: Record<string, number> = {};

const stock = (agent: Agent, kind: string, place: { departmentId: number; sectionId: number | null; locationId?: number }) =>
  agent.post(`/api/department-stock/${kind}`).send({
    stockDate: today(), locationId: dav, ...place,
    openingQuantity: 50, itemsReceived: 5, cartonsReceived: 1, supplierName: 'Test Mills', referenceNo: `HA-${kind}-${Math.random()}`,
    cartonsOpened: 1, quantity: 1, destinationName: 'Outside', damageReason: 'Torn',
  });
const READS = ['dashboard', 'daily', 'transactions', 'reports', 'export/excel', 'export/pdf', 'transfers', 'transfers/summary'];
const employeeIds = async (agent: Agent) => (await agent.get('/api/employees?pageSize=200')).body.items.map((e: { id: number }) => Number(e.id)) as number[];
const monthlyIds = async (agent: Agent) => {
  const res = await agent.get(`/api/mall/attendance/monthly?month=${today().slice(0, 7)}&pageSize=200`);
  expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
  return (res.body.rows ?? res.body.employees ?? res.body.records).map((r: { id?: number; employeeId?: number }) => Number(r.employeeId ?? r.id)) as number[];
};

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  bel = await storeId('BEL');
  saree = await sectionOf(dav, 'Saree');
  kids = await sectionOf(dav, 'Kids');
  const place = (unit: Unit, location = dav) => ({ location, department: unit.department_id, section: unit.id });
  const add = async (key: string, role: string, at: Parameters<typeof addEmployee>[1]) => {
    const person = await addEmployee(role, at);
    who[key] = { id: person.id, agent: await signIn(app, person.email) };
  };
  await add('sectionHead', 'section_supervisor', place(saree));
  await makeHead(who.sectionHead.id, dav, { section: saree.id });
  await add('departmentHead', 'saree_department_head', { location: dav, department: saree.department_id });
  await makeHead(who.departmentHead.id, dav, { department: saree.department_id });
  await add('employee', 'employee', place(saree));
  await add('manager', 'store_manager', { location: dav });
  await add('hr', 'hr_manager', { location: dav });

  const belSaree = await sectionOf(bel, 'Saree');
  const people: [string, Parameters<typeof addEmployee>[1]][] = [
    ['inSection', place(saree)], ['left', place(saree)], ['noSection', { location: dav, department: saree.department_id }],
    ['kids', place(kids)], ['belagavi', place(belSaree, bel)], ['reportsButElsewhere', place(kids)],
  ];
  for (const [key, at] of people) staff[key] = (await addEmployee('employee', at)).id;
  await execute("UPDATE employees SET status = 'inactive' WHERE id = ?", [staff.left]);
  // Nobody in the section reports to its head; somebody in another section does.
  await execute('UPDATE employees SET manager_id = ? WHERE id = ?', [who.sectionHead.id, staff.reportsButElsewhere]);
});

describe('reading department stock', () => {
  it('an ordinary employee can read none of it', async () => {
    for (const path of READS) expect((await who.employee.agent.get(`/api/department-stock/${path}`)).status, path).toBe(403);
  });
  it('heads and the Store Manager can', async () => {
    for (const key of ['sectionHead', 'departmentHead', 'manager']) {
      for (const path of READS) expect((await who[key].agent.get(`/api/department-stock/${path}`)).status, `${key} ${path}`).toBe(200);
    }
  });
});

describe('staff grooming of a head', () => {
  const roster = async (key: string, filter = '') => {
    const res = await who[key].agent.get(`/api/mall/grooming?locationId=${dav}&date=${today()}${filter}`);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    return (res.body.employees as { employeeId: number }[]).map((e) => e.employeeId);
  };
  it('lists the head\'s own people only, whichever team is asked for', async () => {
    const own = await roster('sectionHead');
    expect(own).toEqual(expect.arrayContaining([who.employee.id, staff.inSection]));
    for (const key of ['left', 'noSection', 'kids', 'reportsButElsewhere']) expect(own, key).not.toContain(staff[key]);
    expect(await roster('sectionHead', `&sectionId=${kids.id}`)).toEqual([]);
    if (kids.department_id !== saree.department_id) expect(await roster('sectionHead', `&departmentId=${kids.department_id}`)).toEqual([]);
  });
  it('narrows to one department or section', async () => {
    expect(await roster('departmentHead', `&departmentId=${saree.department_id}`)).toEqual(expect.arrayContaining([staff.inSection, staff.noSection]));
    const section = await roster('departmentHead', `&sectionId=${saree.id}`);
    expect(section).toContain(staff.inSection);
    expect(section).not.toContain(staff.noSection);
  });
  it('refuses a tick for somebody outside the team', async () => {
    const tick = (employeeId: number) => who.sectionHead.agent.put('/api/mall/grooming/item').send({ employeeId, locationId: dav, date: today(), itemKey: 'shoes', status: 'completed' });
    expect((await tick(staff.kids)).status).toBe(403);
    expect((await tick(staff.inSection)).status).toBe(200);
  });
  it('lets only our own pages show the site in a frame', async () => {
    expect((await who.sectionHead.agent.get('/api/health')).headers['x-frame-options']).toBe('SAMEORIGIN');
  });
});

describe('the people a head sees', () => {
  it('a section head sees everyone active in the section, whoever they report to, and nobody else', async () => {
    for (const ids of [await employeeIds(who.sectionHead.agent), await monthlyIds(who.sectionHead.agent)]) {
      expect(ids).toEqual(expect.arrayContaining([who.sectionHead.id, who.employee.id, staff.inSection]));
      for (const key of ['left', 'noSection', 'kids', 'belagavi', 'reportsButElsewhere']) expect(ids, key).not.toContain(staff[key]);
    }
  });
  it('a department head sees the whole department and no other', async () => {
    for (const ids of [await employeeIds(who.departmentHead.agent), await monthlyIds(who.departmentHead.agent)]) {
      expect(ids).toEqual(expect.arrayContaining([staff.inSection, staff.noSection, who.employee.id]));
      for (const key of ['left', 'kids', 'belagavi']) expect(ids, key).not.toContain(staff[key]);
    }
  });
  it('opens their details, but not those of another section', async () => {
    expect((await who.sectionHead.agent.get(`/api/employees/${staff.inSection}`)).status).toBe(200);
    expect((await who.sectionHead.agent.get(`/api/attendance/history?employeeId=${staff.inSection}`)).status).toBe(200);
    for (const id of [staff.kids, staff.belagavi]) {
      expect((await who.sectionHead.agent.get(`/api/employees/${id}`)).status).toBe(403);
      expect((await who.sectionHead.agent.get(`/api/attendance/history?employeeId=${id}`)).status).toBe(403);
    }
  });
  it('salary still follows the reporting line; documents are those of the own team', async () => {
    expect((await who.sectionHead.agent.get(`/api/hr/salaries?employeeId=${staff.inSection}`)).status).toBe(403);
    expect((await who.sectionHead.agent.get(`/api/employee-documents/${staff.inSection}`)).status).toBe(200);
    expect((await who.sectionHead.agent.get(`/api/employee-documents/${staff.reportsButElsewhere}`)).status).toBe(403);
  });
  it('an ordinary employee sees only themselves; a Store Manager keeps the register of the store', async () => {
    expect(await employeeIds(who.employee.agent)).toEqual([who.employee.id]);
    const ids = await monthlyIds(who.manager.agent);
    expect(ids).toEqual(expect.arrayContaining([staff.inSection, staff.kids]));
    expect(ids).not.toContain(staff.belagavi);
  });
});

describe('managing access', () => {
  it('heads and employees cannot open or change it', async () => {
    for (const key of ['sectionHead', 'departmentHead', 'employee']) {
      const { agent } = who[key];
      expect((await agent.get('/api/user-access/employees')).status, key).toBe(403);
      expect((await agent.get(`/api/user-access/employees/${staff.inSection}`)).status, key).toBe(403);
      expect((await agent.put(`/api/user-access/employees/${staff.inSection}`).send({ permissionMode: 'role_default', modules: [] })).status, key).toBe(403);
      expect((await agent.get('/api/user-access/trigger-rules')).status, key).toBe(403);
      expect((await agent.post('/api/store-org/heads').send({ employeeId: staff.inSection, locationId: dav, scopeType: 'section', sectionId: saree.id })).status, key).toBe(403);
    }
  });
  it('the Store Manager and HR keep it', async () => {
    for (const key of ['manager', 'hr']) {
      expect((await who[key].agent.get('/api/user-access/employees')).status, key).toBe(200);
      expect((await who[key].agent.get(`/api/user-access/employees/${staff.inSection}`)).status, key).toBe(200);
    }
  });
});

describe('recording stock', () => {
  it('a section head must use a section of their own', async () => {
    const { agent } = who.sectionHead;
    expect((await stock(agent, 'opening', { departmentId: saree.department_id, sectionId: saree.id })).status).toBe(201);
    for (const kind of ['opening', 'inward', 'opened', 'outward', 'damaged']) {
      const none = await stock(agent, kind, { departmentId: saree.department_id, sectionId: null });
      expect(none.status, kind).toBe(400);
      expect(none.body.error).toContain('Choose your section');
      expect((await stock(agent, kind, { departmentId: saree.department_id, sectionId: kids.id })).status, kind).toBe(403);
      expect((await stock(agent, kind, { departmentId: kids.department_id, sectionId: kids.id })).status, kind).toBe(403);
    }
    expect(await query('SELECT id FROM department_stock_transactions WHERE created_by = ? AND section_id IS NULL', [who.sectionHead.id])).toHaveLength(0);
  });
  it('a department head and a Store Manager may still record for the whole department; an employee may not', async () => {
    const whole = { departmentId: saree.department_id, sectionId: null };
    expect((await stock(who.departmentHead.agent, 'inward', whole)).status).toBe(201);
    expect((await stock(who.manager.agent, 'inward', whole)).status).toBe(201);
    expect((await stock(who.employee.agent, 'inward', { ...whole, sectionId: saree.id })).status).toBe(403);
    expect((await stock(who.manager.agent, 'inward', { departmentId: saree.department_id, sectionId: kids.id })).status, 'section of another department').toBe(400);
  });
  it('a section head sees their own section only, not the department figure or other sections', async () => {
    expect((await stock(who.manager.agent, 'inward', { departmentId: kids.department_id, sectionId: kids.id })).status).toBe(201);
    const { records } = (await who.sectionHead.agent.get(`/api/department-stock/daily?date=${today()}`)).body;
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((r: { sectionId: number }) => r.sectionId === saree.id)).toBe(true);
  });
  it('heads can neither verify nor correct', async () => {
    const [row] = await query<{ id: number }>('SELECT id FROM department_stock_daily WHERE section_id = ? AND stock_date = ?', [saree.id, today()]);
    for (const key of ['sectionHead', 'departmentHead', 'employee']) {
      expect((await who[key].agent.post(`/api/department-stock/daily/${row.id}/verify`).send({ status: 'verified' })).status, key).toBe(403);
      expect((await who[key].agent.post('/api/department-stock/correction').send({ dailyId: row.id, field: 'inward', newValue: 1, reason: 'Counted again' })).status, key).toBe(403);
    }
    expect((await who.manager.agent.post(`/api/department-stock/daily/${row.id}/verify`).send({ status: 'verified' })).status).toBe(200);
  });
  it('store audit stays with managers', async () => {
    expect((await who.sectionHead.agent.get('/api/mall/checklist')).status).toBe(403);
    expect((await who.manager.agent.get('/api/mall/checklist')).status).toBe(200);
  });
});

describe('store-wide pages', () => {
  const addItem = (agent: Agent, unit: Unit, sku: string) =>
    agent.post('/api/mall/stock/bulk').send({ locationId: dav, departmentId: unit.department_id, sectionId: unit.id, items: [{ sku, name: 'Thing', category: 'Test', unit: 'pcs', reorderLevel: 1, openingQty: 5, unitPrice: 10 }] });
  const skus = async (agent: Agent) => (await agent.get('/api/mall/stock')).body.items.map((i: { sku: string }) => i.sku) as string[];

  it('a head sees and changes only the stock items of their own unit', async () => {
    const key = Date.now().toString().slice(-6);
    const made = await addItem(who.manager.agent, kids, `HK-${key}`);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await addItem(who.sectionHead.agent, saree, `HS-${key}`)).status).toBe(201);
    expect((await addItem(who.sectionHead.agent, kids, `HX-${key}`)).status).toBe(403);
    for (const name of ['sectionHead', 'departmentHead']) {
      expect(await skus(who[name].agent), name).toContain(`HS-${key}`);
      expect(await skus(who[name].agent), name).not.toContain(`HK-${key}`);
    }
    expect(await skus(who.manager.agent)).toEqual(expect.arrayContaining([`HS-${key}`, `HK-${key}`]));
    const [kidsItem] = await query<{ id: number }>('SELECT id FROM stock_items WHERE sku = ?', [`HK-${key}`]);
    const movement = { movementType: 'received', quantity: 1 };
    expect((await who.sectionHead.agent.post(`/api/mall/stock/${kidsItem.id}/movement`).send(movement)).status).toBe(403);
  });
  it('store sales and whole-store reports stay with the Store Manager', async () => {
    const report = (type: string) => `/api/mall/reports/preview?reportType=${type}&fromDate=${today()}&toDate=${today()}`;
    expect((await who.sectionHead.agent.get('/api/mall/sales')).status).toBe(403);
    expect((await who.manager.agent.get('/api/mall/sales')).status).toBe(200);
    for (const type of ['stock', 'sales', 'stock_vs_sales']) {
      expect((await who.sectionHead.agent.get(report(type))).status, type).toBe(403);
      expect((await who.manager.agent.get(report(type))).status, type).toBe(200);
    }
    expect((await who.sectionHead.agent.get(report('attendance'))).status).toBe(200);
  });
});
