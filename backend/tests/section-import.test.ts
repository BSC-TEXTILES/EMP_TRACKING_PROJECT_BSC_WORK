import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { createApp } from '../src/index.js';
import { APPROVED_BSC_SECTIONS, parseCsv } from '../src/services/SectionImportService.js';

/** Import Sections: preview, duplicate prevention and accurate counts (spec tests 1–9). */

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
const ADMIN = 'renukaradhya@bsctextiles.in';
const sfx = Date.now().toString().slice(-5);
const N = (s: string) => `ZQ${sfx} ${s}`;

async function loginAs(email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

const loc = { BEL: 0, DAV: 0 };
const floors = { belGround: 0, belFirst: 0, davGround: 0 };
let admin: request.Agent;

async function countSections(locationId: number, like = `ZQ${sfx}%`) {
  const r = await queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM mall_sections WHERE location_id = ? AND name LIKE ?', [locationId, like]);
  return Number(r?.n ?? 0);
}

const lines = (...names: string[]) => names.map((name) => ({ name }));

beforeAll(async () => {
  for (const code of ['BEL', 'DAV'] as const) {
    loc[code] = Number((await queryOne<{ id: number }>('SELECT id FROM locations WHERE code = ?', [code]))!.id);
  }
  const mk = async (locationId: number, name: string, code: string) =>
    Number((await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, 90, 1)', [locationId, name, code])).insertId);
  floors.belGround = await mk(loc.BEL, `Imp Ground ${sfx}`, `IG${sfx}`);
  floors.belFirst = await mk(loc.BEL, `Imp First ${sfx}`, `IF${sfx}`);
  floors.davGround = await mk(loc.DAV, `Imp Ground ${sfx}`, `IG${sfx}`);
  admin = await loginAs(ADMIN);
});

afterAll(async () => {
  await closePool();
});

describe('Section import with duplicate prevention', () => {
  it('migration 086 passes the non-destructive guard', async () => {
    const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations/086_section_import_dedup.sql'), 'utf8');
    expect(() => assertNonDestructive('086_section_import_dedup.sql', sql)).not.toThrow();
  });

  it('spec example: 5 entries → 3 unique, 2 duplicates skipped', async () => {
    const rows = lines(N('ARTIMIX SECTION'), N('COTTON SAREES GF'), N('ARTIMIX SECTION'), N('MENS READYMADE'), N('COTTON SAREES GF'));
    const res = await admin.post('/api/store-org/sections/import/preview').send({ locationId: loc.BEL, floor: floors.belGround, rows });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.summary).toMatchObject({ totalEntries: 5, uniqueEntries: 3, duplicatesInUpload: 2, readyToImport: 3, alreadyExisting: 0 });
    expect(await countSections(loc.BEL)).toBe(0); // preview writes nothing
  });

  it('Test 1: five unique sections import exactly five rows', async () => {
    const rows = lines(N('U1'), N('U2'), N('U3'), N('U4'), N('U5'));
    const res = await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: floors.belGround, rows });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.insertedCount).toBe(5);
    expect(await countSections(loc.BEL, `ZQ${sfx} U%`)).toBe(5);
  });

  it('Test 2: the same section three times (any spacing or case) inserts one row', async () => {
    const rows = lines(N('TRIPLE  SECTION'), `  ${N('triple section')}  `, N('Triple Section'));
    const res = await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: floors.belGround, rows });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.insertedCount).toBe(1);
    expect(res.body.summary).toMatchObject({ totalEntries: 3, uniqueEntries: 1, duplicatesInUpload: 2 });
    const saved = await query<{ name: string }>('SELECT name FROM mall_sections WHERE location_id = ? AND LOWER(name) LIKE ?', [loc.BEL, `%triple%section%`]);
    expect(saved).toEqual([{ name: N('TRIPLE SECTION') }]); // display name kept, repeated spaces collapsed
  });

  it('Test 3: importing an existing section adds no row and says so', async () => {
    const before = await countSections(loc.BEL);
    const res = await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: floors.belGround, rows: lines(N('u1'), N('U2 ')) });
    expect(res.status).toBe(200);
    expect(res.body.insertedCount).toBe(0);
    expect(res.body.summary.alreadyExisting).toBe(2);
    expect(res.body.message).toBe('All submitted sections already exist. No duplicate records were added.');
    expect(res.body.rows.every((r: { status: string }) => r.status === 'exists')).toBe(true);
    expect(await countSections(loc.BEL)).toBe(before);
  });

  it('Test 4 + 7 (CSV): the same file imported twice creates nothing the second time', async () => {
    const csv = `Section Name;Code;Floor\n"${N('CSV ONE')}";;Imp Ground ${sfx}\n"${N('CSV, TWO')}";ZQ${sfx}-C2;Imp First ${sfx}\n${N('CSV ONE')};;Imp Ground ${sfx}\n;;\nX;;\n`;
    const parsed = await admin.post('/api/store-org/sections/import/parse-file').attach('file', Buffer.from(csv), { filename: 'sections.csv', contentType: 'text/csv' });
    expect(parsed.status, JSON.stringify(parsed.body)).toBe(200);
    expect(parsed.body.hasHeader).toBe(true);
    expect(parsed.body.mapping).toMatchObject({ name: 0, code: 1, floor: 2 });
    const rows = parsed.body.rows.map((r: string[], i: number) => ({ rowNumber: i + 2, name: r[0], code: r[1], floor: r[2] }));

    const first = await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: 'all', rows, source: 'file', fileName: 'sections.csv' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.summary).toMatchObject({ totalEntries: 4, duplicatesInUpload: 1, invalid: 1 });
    expect(first.body.insertedCount).toBe(2);
    expect(first.body.rows.find((r: { name: string }) => r.name === 'X').reason).toMatch(/too short/i);

    const second = await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: 'all', rows, source: 'file', fileName: 'sections.csv' });
    expect(second.body.insertedCount).toBe(0);
    expect(second.body.summary.alreadyExisting).toBe(2);
    expect(await query('SELECT id FROM mall_sections WHERE name = ?', [N('CSV, TWO')])).toHaveLength(1);
  });

  it('Test 5: a section may exist once per store: BEL and DAV each get their own', async () => {
    const rows = lines(N('SHARED NAME'));
    expect((await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: 'unassigned', rows })).body.insertedCount).toBe(1);
    expect((await admin.post('/api/store-org/sections/import').send({ locationId: loc.DAV, floor: 'unassigned', rows })).body.insertedCount).toBe(1);
    expect((await admin.post('/api/store-org/sections/import').send({ locationId: loc.DAV, floor: 'unassigned', rows })).body.insertedCount).toBe(0);
    const r = await query<{ location_id: number }>('SELECT location_id FROM mall_sections WHERE name = ? ORDER BY location_id', [N('SHARED NAME')]);
    expect(r.map((x) => Number(x.location_id)).sort()).toEqual([loc.BEL, loc.DAV].sort());
  });

  it('Test 6: Floor column maps each row; unknown floors need correction; the same name may live on two floors', async () => {
    const rows = [
      { name: N('FLOOR A'), floor: `Imp Ground ${sfx}` },
      { name: N('FLOOR A'), floor: `IF${sfx}` },
      { name: N('FLOOR B'), floor: 'Unassigned' },
      { name: N('FLOOR C'), floor: 'Nowhere Floor' },
    ];
    const res = await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: 'all', rows });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.insertedCount).toBe(3);
    const c = res.body.rows.find((r: { name: string }) => r.name === N('FLOOR C'));
    expect(c.status).toBe('needs_correction');
    expect(c.reason).toMatch(/Nowhere Floor/);
    const saved = await query<{ name: string; floor_id: number | null }>('SELECT name, floor_id FROM mall_sections WHERE name IN (?, ?) ORDER BY floor_id', [N('FLOOR A'), N('FLOOR B')]);
    expect(saved).toEqual([
      { name: N('FLOOR B'), floor_id: null },
      { name: N('FLOOR A'), floor_id: floors.belGround },
      { name: N('FLOOR A'), floor_id: floors.belFirst },
    ]);
    // An Unassigned import of a name that exists on any floor of the store is "Already Exists".
    const again = await admin.post('/api/store-org/sections/import/preview').send({ locationId: loc.BEL, floor: 'unassigned', rows: lines(N('FLOOR A')) });
    expect(again.body.rows[0].status).toBe('exists');
  });

  it('Test 7 (Excel): xlsx with serial column, invalid name and code, duplicates; .xls is refused clearly', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sections');
    ws.addRow(['Sl No', 'Section', 'Code', 'Department']);
    ws.addRow([1, N('XLSX ONE'), '', '']);
    ws.addRow([2, N('XLSX TWO'), 'BAD CODE!', '']);
    ws.addRow([3, '12345', '', '']);
    ws.addRow([4, N('xlsx one'), '', '']);
    ws.addRow([5, N('XLSX THREE'), '', 'No Such Department']);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await admin.post('/api/store-org/sections/import/parse-file').attach('file', buffer, { filename: 'sections.xlsx' });
    expect(parsed.status, JSON.stringify(parsed.body)).toBe(200);
    expect(parsed.body.mapping).toMatchObject({ name: 1, code: 2, department: 3 });
    const rows = parsed.body.rows.map((r: string[], i: number) => ({ rowNumber: i + 2, name: r[1], code: r[2], department: r[3] }));
    const res = await admin.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: floors.belFirst, rows, source: 'file' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.insertedCount).toBe(1);
    expect(res.body.summary).toMatchObject({ totalEntries: 5, invalid: 2, needsCorrection: 1, duplicatesInUpload: 1 });
    const byRow = Object.fromEntries(res.body.rows.map((r: { rowNumber: number; status: string }) => [r.rowNumber, r.status]));
    expect(byRow).toEqual({ 2: 'imported', 3: 'invalid', 4: 'invalid', 5: 'duplicate', 6: 'needs_correction' });

    const xls = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512)]);
    const old = await admin.post('/api/store-org/sections/import/parse-file').attach('file', xls, { filename: 'old.xls' });
    expect(old.status).toBe(400);
    expect(JSON.stringify(old.body)).toMatch(/\.xlsx/);
  });

  it('Test 8: imported sections show up in the section lists used by dropdowns', async () => {
    const res = await admin.get(`/api/store-org/sections?locationId=${loc.BEL}`);
    expect(res.status).toBe(200);
    const names = (res.body.sections ?? res.body).map((s: { name: string }) => s.name);
    expect(names).toEqual(expect.arrayContaining([N('U1'), N('CSV ONE'), N('XLSX ONE')]));
    const mall = await admin.get('/api/mall/structure');
    expect(JSON.stringify(mall.body)).toContain(N('U1'));
  });

  it('Test 9: counts match the database, also under two simultaneous imports', async () => {
    const before = await countSections(loc.DAV);
    const rows = lines(N('RACE 1'), N('RACE 2'), N('RACE 2'));
    const preview = await admin.post('/api/store-org/sections/import/preview').send({ locationId: loc.DAV, floor: floors.davGround, rows });
    expect(preview.body.summary.readyToImport).toBe(2);
    const second = await loginAs(ADMIN);
    const [a, b] = await Promise.all([
      admin.post('/api/store-org/sections/import').send({ locationId: loc.DAV, floor: floors.davGround, rows }),
      second.post('/api/store-org/sections/import').send({ locationId: loc.DAV, floor: floors.davGround, rows }),
    ]);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(a.body.insertedCount + b.body.insertedCount).toBe(2);
    expect(await countSections(loc.DAV)).toBe(before + 2);

    const history = await admin.get(`/api/store-org/sections/import/history?locationId=${loc.DAV}`);
    expect(history.status).toBe(200);
    const total = history.body.batches.filter((h: { floor: string }) => h.floor === `Imp Ground ${sfx}`).reduce((n: number, h: { insertedCount: number }) => n + h.insertedCount, 0);
    expect(total).toBe(2);
  });

  it('the database itself refuses a duplicate, whatever code path inserts it', async () => {
    await expect(execute(
      'INSERT INTO mall_sections (location_id, floor_id, name, code, is_active) VALUES (?, ?, ?, ?, 1)',
      [loc.BEL, floors.belGround, `  ${N('u3').toLowerCase()}   `, `ZQ${sfx}-RAW`],
    )).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    // Unassigned (NULL floor) is covered too.
    await expect(execute(
      'INSERT INTO mall_sections (location_id, floor_id, name, code, is_active) VALUES (?, NULL, ?, ?, 1)',
      [loc.BEL, N('shared name'), `ZQ${sfx}-RAW2`],
    )).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  });

  it('the approved BSC master list loads its real count and repeated loads add nothing', async () => {
    const master = await admin.get('/api/store-org/sections/import/approved-master');
    const expected = new Set(APPROVED_BSC_SECTIONS.map((s) => s.trim().replace(/\s+/g, ' ').toLowerCase())).size;
    expect(master.body.count).toBe(expected);
    expect(new Set(master.body.sections.map((s: string) => s.toLowerCase())).size).toBe(expected);

    const fresh = await admin.post('/api/employees/locations').send({ name: `Import Test ${sfx}`, code: `IT${sfx}`, city: 'Hubballi', state: 'Karnataka' });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(201);
    const rows = master.body.sections.map((name: string) => ({ name }));
    const first = await admin.post('/api/store-org/sections/import').send({ locationId: fresh.body.id, floor: 'unassigned', rows, source: 'master' });
    expect(first.body.insertedCount).toBe(expected);
    const again = await admin.post('/api/store-org/sections/import').send({ locationId: fresh.body.id, floor: 'unassigned', rows, source: 'master' });
    expect(again.body.insertedCount).toBe(0);
    expect(again.body.summary.alreadyExisting).toBe(expected);
    const n = await queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM mall_sections WHERE location_id = ?', [fresh.body.id]);
    expect(Number(n!.n)).toBe(expected);
  });

  it('editing a section into an existing name on the same floor is refused with a clear message', async () => {
    const u4 = await queryOne<{ id: number }>('SELECT id FROM mall_sections WHERE name = ?', [N('U4')]);
    const res = await admin.patch(`/api/store-org/sections/${u4!.id}`).send({ name: N('u5') });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toMatch(/already exists/);
  });

  it('a store employee without org rights cannot import', async () => {
    const staff = await queryOne<{ email: string }>("SELECT e.email FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'employee' AND e.status = 'active' AND e.email IS NOT NULL LIMIT 1");
    const agent = await loginAs(staff!.email);
    const res = await agent.post('/api/store-org/sections/import').send({ locationId: loc.BEL, floor: 'all', rows: lines(N('NOPE')) });
    expect(res.status).toBe(403);
  });

  it('CSV parser handles quotes, embedded commas and newlines', () => {
    expect(parseCsv('a,"b, c","d ""e"""\n"multi\nline",x\n')).toEqual([['a', 'b, c', 'd "e"'], ['multi\nline', 'x']]);
  });
});
