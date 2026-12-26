import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, query, queryOne } from '../src/db/index.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { createApp } from '../src/index.js';
import { addEmployee, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
let dav: number;
let bel: number;
let sarees: Unit;
let manager: Agent;
let managerId: number;
const item = (sku: string, more: Record<string, unknown> = {}) => ({
  sku, name: `Item ${sku}`, category: 'Bedsheets', brand: 'Bombay', unit: 'set', openingQty: 10, unitPrice: 250.5, reorderLevel: 2, ...more,
});
const count = async () => {
  const row = await queryOne<Record<string, number>>(`SELECT (SELECT COUNT(*) FROM stock_items) AS items, (SELECT COUNT(*) FROM stock_movements) AS movements,
    (SELECT COUNT(*) FROM audit_logs WHERE action = 'mall.stock.create') AS logs`);
  return { items: Number(row!.items), movements: Number(row!.movements), logs: Number(row!.logs) };
};
const save = (agent: Agent, body: Record<string, unknown>) => agent.post('/api/mall/stock/bulk').send(body);

beforeAll(async () => {
  await syncRbac();
  [dav, bel] = [await storeId('DAV'), await storeId('BEL')];
  sarees = await sectionOf(dav, '');
  const person = await addEmployee('store_manager', { location: dav });
  managerId = person.id;
  manager = await signIn(app, person.email);
});
afterAll(async () => { await closePool(); });

describe('POST /mall/stock/bulk', () => {
  it('saves every row with its place, brand, opening movement and audit log', async () => {
    const before = await count();
    const res = await save(manager, {
      locationId: dav, floorId: sarees.floor_id, departmentId: sarees.department_id, sectionId: sarees.id,
      items: [item('blk-1'), item('BLK-2', { openingQty: 0, brand: '' }), item('BLK-3', { unit: 'kg', openingQty: 1.25, reorderLevel: undefined })],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.created).toBe(3);
    // No opening movement for an item that starts at zero, as with a single item.
    expect(await count()).toEqual({ items: before.items + 3, movements: before.movements + 2, logs: before.logs + 3 });
    const listed = (await manager.get('/api/mall/stock?search=blk-')).body.items;
    expect(listed.find((i: { sku: string }) => i.sku === 'BLK-1')).toMatchObject({
      brand: 'Bombay', unit: 'set', currentQty: 10, unitPrice: 250.5, stockValue: 2505, reorderLevel: 2,
      floorId: sarees.floor_id, departmentId: sarees.department_id, sectionId: sarees.id,
    });
    expect(listed.find((i: { sku: string }) => i.sku === 'BLK-1').sectionName).toBeTruthy();
    expect(listed.find((i: { sku: string }) => i.sku === 'BLK-2').brand).toBeNull();
    expect(listed.find((i: { sku: string }) => i.sku === 'BLK-3').reorderLevel).toBe(5);
    const [movement] = await query<Record<string, unknown>>('SELECT * FROM stock_movements WHERE item_id = ?', [res.body.ids[0]]);
    expect(movement).toMatchObject({ movement_type: 'opening', location_id: dav, notes: 'Initial opening stock', created_by: managerId });
    expect(Number(movement.balance_after)).toBe(10);
    expect((await manager.get('/api/mall/stock/categories')).body.categories).toContain('Bedsheets');
  });

  it('names the row of a duplicate SKU and saves nothing at all', async () => {
    const before = await count();
    const existing = await save(manager, { locationId: dav, items: [item('NEW-1'), item('blk-2'), item('NEW-2')] });
    expect(existing.status).toBe(409);
    expect(existing.body.details).toEqual([{ path: 'items.1.sku', message: 'SKU BLK-2 already exists in this store (Item BLK-2).' }]);
    const inside = await save(manager, { locationId: dav, items: [item('NEW-1'), item('NEW-2'), item(' new-1 ')] });
    expect(inside.status).toBe(409);
    expect(inside.body.details).toEqual([{ path: 'items.2.sku', message: 'SKU NEW-1 is already in row 1.' }]);
    expect(await count()).toEqual(before);
  });

  it('rolls back rows already written when a later row fails in the database', async () => {
    const before = await count();
    // The database treats É and E as the same letter, so this passes our checks and fails on the third insert.
    const res = await save(manager, { locationId: dav, items: [item('ROLL-1'), item('ROLL-E'), item('ROLL-É')] });
    expect(res.status).toBe(409);
    expect(await count()).toEqual(before);
  });

  it('points at the exact row and cell of a bad value, and limits the size', async () => {
    const before = await count();
    const res = await save(manager, { locationId: dav, items: [item('OK-1'), item('OK-2', { unit: 'dozen' }), item('OK-3', { openingQty: -1 }), item('OK-4', { unitPrice: 1.999 }), item('', {})] });
    expect(res.status).toBe(400);
    expect(res.body.details.map((d: { path: string }) => d.path)).toEqual(['items.1.unit', 'items.2.openingQty', 'items.3.unitPrice', 'items.4.sku']);
    expect((await save(manager, { locationId: dav, items: [] })).status).toBe(400);
    expect((await save(manager, { items: [item('OK-1')] })).status).toBe(400);
    expect((await save(manager, { locationId: dav, items: Array.from({ length: 201 }, (_, i) => item(`MANY-${i}`)) })).status).toBe(400);
    expect(await count()).toEqual(before);
    expect((await save(manager, { locationId: dav, items: Array.from({ length: 200 }, (_, i) => item(`MANY-${i}`, { unitPrice: 0.29 + i })) })).status).toBe(201);
  });

  it('refuses other stores, places of another store, and people without stock permission', async () => {
    const before = await count();
    const far = await sectionOf(bel, '');
    expect((await save(manager, { locationId: bel, items: [item('FAR-1')] })).status).toBe(403);
    for (const [key, value] of [['floorId', far.floor_id], ['departmentId', far.department_id], ['sectionId', far.id]] as const) {
      const res = await save(manager, { locationId: dav, [key]: value, items: [item('FAR-1')] });
      expect(res.status, key).toBe(400);
      expect(res.body.details[0].path).toBe(key);
    }
    const elsewhere = await queryOne<Unit>('SELECT s.id, s.floor_id, s.department_id FROM mall_sections s JOIN departments d ON d.id = s.department_id WHERE d.location_id = ? AND s.floor_id <> ? AND s.is_active = 1 LIMIT 1', [dav, sarees.floor_id]);
    expect((await save(manager, { locationId: dav, floorId: sarees.floor_id, sectionId: elsewhere!.id, items: [item('FAR-1')] })).body.details[0].path).toBe('sectionId');
    for (const role of ['employee', 'hr_manager']) {
      const agent = await signIn(app, (await addEmployee(role, { location: dav })).email);
      expect((await save(agent, { locationId: dav, items: [item('FAR-1')] })).status, role).toBe(403);
    }
    expect(await count()).toEqual(before);
    expect((await save(await signIn(app, (await addEmployee('super_admin')).email), { locationId: bel, items: [item('BLK-1')] })).status).toBe(201); // same SKU, other store
  });
});
