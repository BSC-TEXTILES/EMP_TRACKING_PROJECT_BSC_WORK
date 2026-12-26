import type request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';
import { addEmployee, signIn, storeId, type Agent } from './helpers.js';

/** Employee import: values that are not in the masters are matched or created, and removed employees come back. */

const app = createApp();
const sfx = Date.now().toString().slice(-6);
const code = (n: string) => `M${sfx}-${n}`;
const B = '/api/employee-master/import';
let admin: Agent;
let shi = 0;
let dav = 0;

interface Unmatched { field: string; key: string; value: string; locationId: number | null; floorId: number | null; rows: number; chosenId: number | null; suggestedId: number | null }
const row = (n: string, extra: Record<string, string> = {}) => ({ employeeCode: code(n), fullName: `Import ${n}`, ...extra });
const ok = (res: request.Response) => { expect(res.status, JSON.stringify(res.body)).toBe(200); return res.body; };
const find = (list: Unmatched[], field: string, value: string) => list.find((u) => u.field === field && u.value === value)!;

beforeAll(async () => {
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  shi = await storeId('SHI');
  dav = await storeId('DAV');
});
afterAll(async () => { await closePool(); });

describe('matching values of the file', () => {
  it('reads "Shivamogga (S1)" as the Shivamogga store', async () => {
    const name = (await queryOne<{ name: string }>('SELECT name FROM locations WHERE id = ?', [shi]))!.name;
    const res = ok(await admin.post(`${B}/preview`).send({ rows: [row('01', { location: `${name} (S1)` })] }));
    expect(res.rows[0].resolved.locationId).toBe(shi);
    expect(res.unmatched).toEqual([]);
    for (const city of ['Davangere (D3)', 'DAVANAGERE']) {
      expect(ok(await admin.post(`${B}/preview`).send({ rows: [row('01', { location: city })] })).rows[0].resolved.locationId, city).toBe(dav);
    }
  });

  it('lists each unmatched value once, uses the choice, and never applies a suggestion by itself', async () => {
    const floor = await queryOne<{ id: number; name: string }>('SELECT id, name FROM mall_floors WHERE location_id = ? AND is_active = 1 LIMIT 1', [shi]);
    const rows = [row('02', { location: 'SHI', floor: `Zone ${sfx}` }), row('03', { location: 'SHI', floor: `Zone ${sfx}` })];
    const first = ok(await admin.post(`${B}/preview`).send({ rows }));
    const u = find(first.unmatched, 'floor', `Zone ${sfx}`);
    expect(u).toMatchObject({ rows: 2, locationId: shi, chosenId: null });
    expect(first.rows[0].resolved.floorId).toBeNull();

    const matches = { floor: { [u.key]: floor!.id } };
    const second = ok(await admin.post(`${B}/preview`).send({ rows, matches }));
    expect(second.rows.map((r: { resolved: { floorId: number } }) => r.resolved.floorId)).toEqual([floor!.id, floor!.id]);
    expect(find(second.unmatched, 'floor', u.value).chosenId).toBe(floor!.id);
    ok(await admin.post(B).send({ rows, matches }));
    expect(Number((await queryOne<{ floor_id: number }>('SELECT floor_id FROM employees WHERE employee_code = ?', [code('02')]))!.floor_id)).toBe(floor!.id);
  });

  it('ignores a choice from another store', async () => {
    const other = await queryOne<{ id: number }>('SELECT id FROM mall_floors WHERE location_id = ? LIMIT 1', [dav]);
    const res = ok(await admin.post(`${B}/preview`).send({ rows: [row('04', { location: 'SHI', floor: 'Nowhere' })], matches: { floor: { [`${shi}|nowhere`]: other!.id } } }));
    expect(res.rows[0].resolved.floorId).toBeNull();
  });

  it('creates a floor, department, designation and section, which then match by themselves', async () => {
    const values = { location: 'SHI', floor: `Attic ${sfx}`, department: `Dept ${sfx}`, designation: `Role ${sfx}`, section: `Sect ${sfx}` };
    const rows = [row('05', values)];
    const preview = ok(await admin.post(`${B}/preview`).send({ rows }));
    expect(preview.canCreate).toBe(true);
    const item = (field: 'floor' | 'department' | 'designation' | 'section') => { const u = find(preview.unmatched, field, values[field]); return { field, key: u.key, name: u.value, locationId: u.locationId, floorId: u.floorId }; };
    const made = ok(await admin.post(`${B}/create-values`).send({ items: [item('floor'), item('department'), item('designation'), item('section')] }));
    expect(made.created.map((c: { field: string }) => c.field)).toEqual(['floor', 'department', 'designation']);
    expect(made.failed[0].reason).toMatch(/floor/i); // the new section had no floor yet
    const floorId = made.created[0].id;
    expect(ok(await admin.post(`${B}/create-values`).send({ items: [{ ...item('section'), floorId }] })).created).toHaveLength(1);
    const after = ok(await admin.post(`${B}/preview`).send({ rows }));
    expect(after.unmatched).toEqual([]);
    expect(after.rows[0].resolved).toMatchObject({ locationId: shi, floorId });
    // Pressing it twice makes no second record.
    expect(ok(await admin.post(`${B}/create-values`).send({ items: [item('department')] })).failed).toHaveLength(1);
  });

  it('needs the structure permission to create, and the employee permission to import', async () => {
    const hr = await signIn(app, (await addEmployee('hr_executive', { location: shi })).email);
    const staff = await signIn(app, (await addEmployee('employee', { location: shi })).email);
    const items = [{ field: 'department', key: 'x', name: `No ${sfx}`, locationId: shi }];
    expect((await hr.post(`${B}/create-values`).send({ items })).status).toBe(403);
    expect((await staff.post(`${B}/create-values`).send({ items })).status).toBe(403);
    expect((await staff.post(`${B}/preview`).send({ rows: [row('09')] })).status).toBe(403);
  });
});

describe('employees who were removed earlier', () => {
  it('are left out by default and brought back only when asked, as ordinary employees', async () => {
    const old = await addEmployee('store_manager', { location: dav });
    await execute('UPDATE employees SET employee_code = ? WHERE id = ?', [code('10'), old.id]);
    ok(await admin.post('/api/employee-master/import/preview').send({ rows: [row('10')] }));
    const del = await admin.delete(`/api/employees/${old.id}`).send({ reason: 'test' });
    expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);

    const rows = [row('10', { location: 'SHI', phone: `8${sfx}123`, email: `back.${sfx}@example.com`, bloodGroup: 'A +ve' })];
    const left = ok(await admin.post(`${B}/preview`).send({ rows, mode: 'fill' }));
    expect(left.summary).toMatchObject({ removedSkipped: 1, readyToImport: 0 });

    const done = ok(await admin.post(B).send({ rows, mode: 'fill', restoreRemoved: true }));
    expect(done.summary).toMatchObject({ restores: 1, errors: 0 });
    const e = await queryOne<Record<string, unknown>>(
      'SELECT e.status, e.email, e.mobile, e.location_id, e.blood_group, e.must_change_password, r.slug FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.id = ?', [old.id]);
    expect(e).toMatchObject({ status: 'active', email: `back.${sfx}@example.com`, mobile: `8${sfx}123`, blood_group: 'A+', slug: 'employee' });
    expect(Number(e!.location_id)).toBe(shi);
    expect(Number(e!.must_change_password)).toBe(1);

    const again = ok(await admin.post(B).send({ rows, mode: 'skip', restoreRemoved: true }));
    expect(again.summary).toMatchObject({ restores: 0, alreadyExisting: 1 });
  });
});
