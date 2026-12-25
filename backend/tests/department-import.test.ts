import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';
import { STANDARD_BSC_DEPARTMENTS, departmentNameKey } from '../src/services/DepartmentImportService.js';

/** Import Departments: preview with details, duplicate prevention and accurate counts. */

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
const ADMIN = 'renukaradhya@bsctextiles.in';
const sfx = Date.now().toString().slice(-5);
const N = (s: string) => `ZD${sfx} ${s}`;

const loc = { BEL: 0, DAV: 0 };
let floor2F = 0;
let admin: request.Agent;

async function countDepts(locationId: number | null, like = `ZD${sfx}%`) {
  const r = await queryOne<{ n: number }>(
    'SELECT COUNT(*) AS n FROM departments WHERE COALESCE(location_id, 0) = COALESCE(?, 0) AND name LIKE ?',
    [locationId, like],
  );
  return Number(r?.n ?? 0);
}

beforeAll(async () => {
  for (const code of ['BEL', 'DAV'] as const) {
    loc[code] = Number((await queryOne<{ id: number }>('SELECT id FROM locations WHERE code = ?', [code]))!.id);
  }
  floor2F = Number((await execute(
    'INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, 90, 1)',
    [loc.BEL, `Dept Floor ${sfx}`, `DF${sfx}`],
  )).insertId);
  admin = request.agent(app);
  const res = await admin.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: ADMIN, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
});

afterAll(async () => {
  await closePool();
});

describe('Department import', () => {
  it('standard list has no duplicate names', async () => {
    const res = await admin.get('/api/store-org/departments/import/standard');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(STANDARD_BSC_DEPARTMENTS.length);
    const keys = new Set(STANDARD_BSC_DEPARTMENTS.map((d) => departmentNameKey(d.name)));
    expect(keys.size).toBe(STANDARD_BSC_DEPARTMENTS.length);
  });

  it('preview resolves floor and description, flags duplicates in the list, writes nothing', async () => {
    const rows = [
      { name: N('KIDS WEAR'), floor: `DF${sfx}`, description: 'Kids section' },
      { name: N('kids  wear') },
      { name: N('ACCOUNTS') },
      { name: '' },
      { name: N('GHOST'), floor: '9F' },
    ];
    const res = await admin.post('/api/store-org/departments/import/preview').send({ locationId: loc.BEL, rows });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.summary).toMatchObject({ totalEntries: 5, duplicatesInUpload: 1, invalid: 1, readyToImport: 3 });
    expect(res.body.rows[0]).toMatchObject({ status: 'ready', floorId: floor2F, description: 'Kids section' });
    expect(res.body.rows[4].note).toMatch(/not found/);
    expect(await countDepts(loc.BEL)).toBe(0);
  });

  it('imports unique rows once; dash style and case count as the same name', async () => {
    const rows = [{ name: N('1F – SAREES'), floor: `dept floor ${sfx}`, description: 'Silk' }, { name: N('1f - sarees') }, { name: N('BILLERS') }];
    const first = await admin.post('/api/store-org/departments/import').send({ locationId: loc.BEL, rows, source: 'paste' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.insertedCount).toBe(2);
    const saved = await queryOne<{ floor_id: number; description: string; code: string }>(
      'SELECT floor_id, description, code FROM departments WHERE location_id = ? AND name = ?', [loc.BEL, N('1F – SAREES')],
    );
    expect(saved).toMatchObject({ floor_id: floor2F, description: 'Silk' });
    expect(saved!.code.startsWith('BEL-')).toBe(true);

    const again = await admin.post('/api/store-org/departments/import').send({ locationId: loc.BEL, rows, source: 'paste' });
    expect(again.status).toBe(200);
    expect(again.body.insertedCount).toBe(0);
    expect(again.body.message).toMatch(/already exist/);
    expect(await countDepts(loc.BEL)).toBe(2);
  });

  it('the same name may exist in two stores, with different codes', async () => {
    const rows = [{ name: N('BILLERS') }];
    const res = await admin.post('/api/store-org/departments/import').send({ locationId: loc.DAV, rows });
    expect(res.body.insertedCount).toBe(1);
    expect(res.body.inserted[0].code.startsWith('DAV-')).toBe(true);
  });

  it('a global department blocks a store copy of the same name', async () => {
    const g = await admin.post('/api/store-org/departments/import').send({ locationId: null, rows: [{ name: N('SECURITY') }] });
    expect(g.body.insertedCount, JSON.stringify(g.body)).toBe(1);
    const s = await admin.post('/api/store-org/departments/import/preview').send({ locationId: loc.BEL, rows: [{ name: N('security') }] });
    expect(s.body.rows[0].status).toBe('exists');
    expect(s.body.rows[0].reason).toMatch(/Global/);
  });

  it('a code already in use needs correction and is not inserted', async () => {
    const used = (await queryOne<{ code: string }>('SELECT code FROM departments WHERE location_id = ? AND name = ?', [loc.BEL, N('BILLERS')]))!.code;
    const res = await admin.post('/api/store-org/departments/import').send({ locationId: loc.BEL, rows: [{ name: N('NEW ONE'), code: used }] });
    expect(res.body.insertedCount).toBe(0);
    expect(res.body.rows[0].status).toBe('needs_correction');
  });

  it('reads an Excel file with Department / Floor / Description columns', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Departments');
    ws.addRow(['Department Name', 'Floor', 'Description']);
    ws.addRow([N('HOUSEKEEPING'), '', 'Cleaning']);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const res = await admin.post('/api/store-org/departments/import/parse-file').attach('file', buf, 'depts.xlsx');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.mapping).toEqual({ name: 0, code: -1, floor: 1, description: 2 });
    expect(res.body.rows[0][0]).toBe(N('HOUSEKEEPING'));
  });

  it('two simultaneous imports of the same list insert it only once', async () => {
    const rows = [{ name: N('RACE A') }, { name: N('RACE B') }];
    const [a, b] = await Promise.all([
      admin.post('/api/store-org/departments/import').send({ locationId: loc.BEL, rows }),
      admin.post('/api/store-org/departments/import').send({ locationId: loc.BEL, rows }),
    ]);
    expect(a.body.insertedCount + b.body.insertedCount).toBe(2);
    expect(await countDepts(loc.BEL, `ZD${sfx} RACE%`)).toBe(2);
  });
});
