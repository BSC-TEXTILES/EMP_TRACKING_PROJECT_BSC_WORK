import ExcelJS from 'exceljs';
import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { createApp } from '../src/index.js';
import { normalizeBloodGroup, normalizeDate, normalizeEmploymentStatus, normalizePan, normalizePhone, normalizeUan } from '../src/services/EmployeeMasterService.js';

/** Employee Records: 11 fields, Unfilled Data, import, export and location limits (spec tests 1–11). */

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
const ADMIN = 'renukaradhya@bsctextiles.in';
const DAV_MANAGER = 'ramesh.patil@bsctextiles.in';
const sfx = Date.now().toString().slice(-5);
const ID = (n: string) => `T${sfx}-${n}`;
let phoneSeq = 0;
const phone = () => `9${sfx}${String(++phoneSeq).padStart(4, '0')}`;

const m = { bel: 0, dav: 0, belCode: 'BEL', floor: 0, section: 0, dept: 0, desig: 0, davFloor: 0, davSection: 0 };
let admin: request.Agent;

async function login(email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

async function xlsx(rows: (string | number | null)[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Staff');
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Upload → map → preview → import, as the UI does. */
async function importFile(agent: request.Agent, buf: Buffer, opts: { mode?: 'skip' | 'fill'; defaultLocationId?: number } = {}) {
  const parsed = await agent.post('/api/employee-master/import/parse-file').attach('file', buf, 'staff.xlsx');
  expect(parsed.status, JSON.stringify(parsed.body)).toBe(200);
  const map = parsed.body.mapping as Record<string, number>;
  const rows = (parsed.body.rows as { rowNumber: number; cells: string[] }[]).map((r) => {
    const out: Record<string, unknown> = { rowNumber: r.rowNumber };
    for (const [k, i] of Object.entries(map)) out[k] = i >= 0 ? r.cells[i] : '';
    return out;
  });
  const body = { rows, mode: opts.mode ?? 'skip', defaultLocationId: opts.defaultLocationId ?? null, fileName: 'staff.xlsx' };
  const preview = await agent.post('/api/employee-master/import/preview').send(body);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  const done = await agent.post('/api/employee-master/import').send(body);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return { parsed: parsed.body, preview: preview.body, result: done.body };
}

const HEADER = ['Emp ID', 'Emp Name', 'Phone No', 'Blood Group', 'Section', 'Location', 'Division', 'Designation', 'Floor', 'Department', 'Shift'];

beforeAll(async () => {
  m.bel = Number((await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'BEL'"))!.id);
  m.dav = Number((await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV'"))!.id);
  m.floor = Number((await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, 95, 1)', [m.bel, `EM Floor ${sfx}`, `EF${sfx}`])).insertId);
  m.section = Number((await execute('INSERT INTO mall_sections (location_id, floor_id, name, code, is_active) VALUES (?, ?, ?, ?, 1)', [m.bel, m.floor, `EM Sarees ${sfx}`, `EMS${sfx}`])).insertId);
  m.dept = Number((await execute('INSERT INTO departments (name, code, location_id, is_active) VALUES (?, ?, ?, 1)', [`EM Sales ${sfx}`, `EMD${sfx}`, m.bel])).insertId);
  m.desig = Number((await execute('INSERT INTO designations (title, code, level, is_active) VALUES (?, ?, 1, 1)', [`EM Sales Executive ${sfx}`, `EMX${sfx}`])).insertId);
  m.davFloor = Number((await execute('INSERT INTO mall_floors (location_id, name, code, sort_order, is_active) VALUES (?, ?, ?, 95, 1)', [m.dav, `EM Floor ${sfx}`, `EF${sfx}`])).insertId);
  m.davSection = Number((await execute('INSERT INTO mall_sections (location_id, floor_id, name, code, is_active) VALUES (?, ?, ?, ?, 1)', [m.dav, m.davFloor, `EM Sarees ${sfx}`, `EMV${sfx}`])).insertId);
  admin = await login(ADMIN);
});

afterAll(async () => {
  await closePool();
});

describe('Employee Records', () => {
  it('migration 087 passes the non-destructive guard', async () => {
    const sql = await fs.readFile(path.resolve(process.cwd(), '../database/migrations/087_employee_master_fields.sql'), 'utf8');
    expect(() => assertNonDestructive('087_employee_master_fields.sql', sql)).not.toThrow();
  });

  it('normalizes phone numbers and blood groups without inventing values', () => {
    expect(normalizePhone('+91 98450 11001')).toBe('9845011001');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizeBloodGroup('a +ve')).toBe('A+');
    expect(normalizeBloodGroup('AB Negative')).toBe('AB-');
    expect(normalizeBloodGroup('C+')).toBeNull();
  });

  let manualId = 0;
  it('1: adds an employee manually; duplicate Emp ID and bad phone are refused', async () => {
    const body = {
      employeeCode: ID('M1'), fullName: 'Manual One', phone: phone(), bloodGroup: 'B+', locationId: m.bel, floorId: m.floor,
      sectionId: m.section, departmentId: m.dept, designationId: m.desig, division: 'Retail', shift: 'men2',
    };
    const res = await admin.post('/api/employee-master/records').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ complete: true, shift: 'MEN2', bloodGroup: 'B+', locationCode: 'BEL' });
    manualId = res.body.id;

    expect((await admin.post('/api/employee-master/records').send({ ...body, phone: phone() })).status).toBe(409);
    expect((await admin.post('/api/employee-master/records').send({ ...body, employeeCode: ID('M2'), phone: '12345' })).status).toBe(400);
    const dupPhone = await admin.post('/api/employee-master/records').send({ ...body, employeeCode: ID('M3') });
    expect(dupPhone.status).toBe(409);
    expect(JSON.stringify(dupPhone.body)).toMatch(/already used/);
  });

  it('2: edits all 11 fields and records who changed what', async () => {
    const res = await admin.patch(`/api/employee-master/records/${manualId}`).send({
      employeeCode: ID('M1X'), fullName: 'Manual One Edited', phone: phone(), bloodGroup: 'O-', division: 'Wholesale', shift: 'FEM2',
      locationId: m.bel, floorId: m.floor, sectionId: m.section, departmentId: m.dept, designationId: m.desig,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ employeeCode: ID('M1X'), fullName: 'Manual One Edited', bloodGroup: 'O-', division: 'Wholesale', shift: 'FEM2' });
    const detail = await admin.get(`/api/employee-master/records/${manualId}`);
    const fields = detail.body.history.filter((h: { source: string }) => h.source === 'manual').map((h: { field: string }) => h.field);
    expect(fields).toEqual(expect.arrayContaining(['employeeCode', 'fullName', 'phone', 'bloodGroup', 'division', 'shift']));
    expect(detail.body.history[0].changedByName).toBeTruthy();
    // A partial edit keeps every other field.
    const partial = await admin.patch(`/api/employee-master/records/${manualId}`).send({ division: 'Retail' });
    expect(partial.body).toMatchObject({ division: 'Retail', bloodGroup: 'O-', sectionId: m.section, complete: true });
  });

  it('3: imports a file with complete employee rows', async () => {
    const buf = await xlsx([
      HEADER,
      [ID('C1'), 'Complete One', phone(), 'A+', `EM Sarees ${sfx}`, 'BEL', 'Retail', `EM Sales Executive ${sfx}`, `EF${sfx}`, `EM Sales ${sfx}`, 'MEN2'],
      [ID('C2'), 'Complete Two', `+91 ${phone()}`, 'b positive', `em sarees ${sfx}`, 'bel', 'Retail', `EM Sales Executive ${sfx}`, `EM Floor ${sfx}`, `EM Sales ${sfx}`, 'FEM2'],
    ]);
    const { parsed, result } = await importFile(admin, buf);
    expect(parsed.mapping).toMatchObject({ employeeCode: 0, fullName: 1, phone: 2, bloodGroup: 3, shift: 10 });
    expect(result.summary).toMatchObject({ newRecords: 2, newComplete: 2, newIncomplete: 0, errors: 0 });
    const row = await queryOne<{ blood_group: string; floor_id: number }>('SELECT blood_group, floor_id FROM employees WHERE employee_code = ?', [ID('C2')]);
    expect(row).toMatchObject({ blood_group: 'B+', floor_id: m.floor });
  });

  it('4 + 5: rows with missing fields are imported with NULLs and listed in Unfilled Data', async () => {
    const buf = await xlsx([
      ['  EMP ID ', 'emp name', 'PHONE NO', 'blood group', 'Section', 'Location', 'Division', 'Designation', 'Floor', 'Department', 'Shift'],
      [ID('I1'), 'Incomplete B', phone(), '', `EM Sarees ${sfx}`, 'BEL', '', `EM Sales Executive ${sfx}`, `EF${sfx}`, `EM Sales ${sfx}`, ''],
      [ID('I2'), 'Incomplete C', '', 'B+', '', 'BEL', 'Retail', '', '', `EM Sales ${sfx}`, 'EVENING'],
      [ID('I3'), 'Unknown Section', 'n/a', 'X', 'NO SUCH SECTION', 'BEL', 'Retail', '', '', '', ''],
      ['', 'No ID Person', phone(), 'O+', '', 'BEL', '', '', '', '', ''],
    ]);
    const { result } = await importFile(admin, buf);
    expect(result.summary).toMatchObject({ totalRows: 4, newRecords: 3, newIncomplete: 3, errors: 1 });
    const err = result.rows.find((r: { status: string }) => r.status === 'error');
    expect(err.reason).toMatch(/Emp ID is missing/);

    const i2 = await queryOne<Record<string, unknown>>('SELECT mobile, section_id, designation_id, floor_id, shift_code FROM employees WHERE employee_code = ?', [ID('I2')]);
    expect(i2).toMatchObject({ mobile: null, section_id: null, designation_id: null, floor_id: null, shift_code: 'EVENING' });
    const i3 = await queryOne<{ blood_group: string | null; section_id: number | null; import_hints_json: string }>('SELECT blood_group, section_id, import_hints_json FROM employees WHERE employee_code = ?', [ID('I3')]);
    expect(i3).toMatchObject({ blood_group: null, section_id: null });
    expect(JSON.parse(i3!.import_hints_json)).toMatchObject({ section: 'NO SUCH SECTION', bloodGroup: 'X' });

    const unfilled = await admin.get('/api/employee-master/records').query({ completeness: 'incomplete', search: `T${sfx}-I`, pageSize: 50 });
    expect(unfilled.status).toBe(200);
    const byCode = Object.fromEntries(unfilled.body.items.map((r: { employeeCode: string }) => [r.employeeCode, r]));
    expect(Object.keys(byCode).sort()).toEqual([ID('I1'), ID('I2'), ID('I3')].sort());
    expect(byCode[ID('I1')].missingFields.sort()).toEqual(['bloodGroup', 'division', 'shift'].sort());
    expect(byCode[ID('I2')].missingFields.sort()).toEqual(['designation', 'floor', 'phone', 'section'].sort());
    expect(byCode[ID('I3')].importHints.section).toBe('NO SUCH SECTION');
  });

  it('6: completing the missing fields makes the record Complete and removes it from Unfilled Data', async () => {
    const rec = await admin.get('/api/employee-master/records').query({ search: ID('I1') });
    const id = rec.body.items[0].id;
    const res = await admin.patch(`/api/employee-master/records/${id}`).send({ bloodGroup: 'AB+', division: 'Retail', shift: 'MEN2' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ complete: true, missingFields: [] });
    const unfilled = await admin.get('/api/employee-master/records').query({ completeness: 'incomplete', search: ID('I1') });
    expect(unfilled.body.total).toBe(0);
    const history = (await admin.get(`/api/employee-master/records/${id}`)).body.history;
    expect(history.filter((h: { source: string }) => h.source === 'manual').map((h: { field: string }) => h.field).sort()).toEqual(['bloodGroup', 'division', 'shift']);
  });

  it('7: duplicate Emp IDs – in the file, and already in the system (skip, or fill without overwriting)', async () => {
    const dupFile = await xlsx([
      HEADER,
      [ID('D1'), 'Dup One', phone(), 'A+', '', 'BEL', '', '', '', '', ''],
      [ID('D1').toLowerCase(), 'Dup One Again', phone(), 'B+', '', 'BEL', '', '', '', '', ''],
      [ID('C1'), 'Complete One Changed', phone(), 'O+', '', 'BEL', '', '', '', '', ''],
    ]);
    const { result } = await importFile(admin, dupFile);
    expect(result.summary).toMatchObject({ newRecords: 1, duplicatesInFile: 1, alreadyExisting: 1 });
    const c1 = await queryOne<{ full_name: string; blood_group: string }>('SELECT full_name, blood_group FROM employees WHERE employee_code = ?', [ID('C1')]);
    expect(c1).toMatchObject({ full_name: 'Complete One', blood_group: 'A+' }); // unchanged

    // Fill mode completes I2's missing fields only; its existing values stay.
    const fill = await xlsx([HEADER, [ID('I2'), 'Other Name', phone(), 'O-', `EM Sarees ${sfx}`, 'BEL', 'Other Division', `EM Sales Executive ${sfx}`, `EF${sfx}`, `EM Sales ${sfx}`, 'MEN2']]);
    const filled = await importFile(admin, fill, { mode: 'fill' });
    expect(filled.result.summary).toMatchObject({ updates: 1, newRecords: 0 });
    const i2 = await queryOne<Record<string, unknown>>('SELECT full_name, blood_group, division, shift_code, section_id, designation_id, floor_id, mobile FROM employees WHERE employee_code = ?', [ID('I2')]);
    expect(i2).toMatchObject({ full_name: 'Incomplete C', blood_group: 'B+', division: 'Retail', shift_code: 'EVENING', section_id: m.section, designation_id: m.desig, floor_id: m.floor });
    expect(i2!.mobile).toBeTruthy();
  });

  it('8: search and filters work together', async () => {
    const q = (params: Record<string, string | number>) => admin.get('/api/employee-master/records').query({ pageSize: 100, ...params });
    const c1 = await queryOne<{ mobile: string }>('SELECT mobile FROM employees WHERE employee_code = ?', [ID('C1')]);
    expect((await q({ search: c1!.mobile })).body.items.map((r: { employeeCode: string }) => r.employeeCode)).toEqual([ID('C1')]);
    const both = await q({ search: `T${sfx}`, bloodGroup: 'A+', sectionId: m.section, locationId: m.bel });
    expect(both.body.items.map((r: { employeeCode: string }) => r.employeeCode)).toEqual([ID('C1')]);
    const noPhone = await q({ search: `T${sfx}`, missingField: 'phone' });
    expect(noPhone.body.items.map((r: { employeeCode: string }) => r.employeeCode)).toEqual([ID('I3')]);
    const sectionMissing = await q({ search: `T${sfx}`, sectionId: 'missing', completeness: 'incomplete' });
    expect(sectionMissing.body.items.every((r: { sectionId: number | null }) => r.sectionId === null)).toBe(true);
    expect((await q({ search: `T${sfx}`, division: 'Wholesale' })).body.total).toBe(0);
    const sorted = await q({ search: `T${sfx}-C`, sortBy: 'fullName', sortDir: 'desc' });
    expect(sorted.body.items.map((r: { fullName: string }) => r.fullName)).toEqual(['Complete Two', 'Complete One']);
  });

  it('dashboard summary counts match the records', async () => {
    const s = await admin.get('/api/employee-master/summary');
    expect(s.status).toBe(200);
    expect(s.body.total).toBe(s.body.complete + s.body.incomplete);
    const bel = s.body.byLocation.find((g: { id: number }) => g.id === m.bel);
    const list = await admin.get('/api/employee-master/records').query({ locationId: m.bel, pageSize: 1 });
    expect(bel.total).toBe(list.body.total);
  });

  it('9: a DAV manager sees and exports only DAV employees', async () => {
    const davEmp = await admin.post('/api/employee-master/records').send({ employeeCode: ID('V1'), fullName: 'Dav Person', locationId: m.dav, sectionId: m.davSection });
    expect(davEmp.status, JSON.stringify(davEmp.body)).toBe(201);
    const mgr = await login(DAV_MANAGER);
    const list = await mgr.get('/api/employee-master/records').query({ search: `T${sfx}`, pageSize: 100 });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.items.every((r: { locationCode: string }) => r.locationCode === 'DAV')).toBe(true);
    expect(list.body.items.map((r: { employeeCode: string }) => r.employeeCode)).toContain(ID('V1'));
    expect((await mgr.get(`/api/employee-master/records/${manualId}`)).status).toBe(404);
    const exp = await mgr.get('/api/employee-master/export').query({ format: 'csv', search: `T${sfx}` });
    expect(exp.status).toBe(200);
    expect(exp.text).toContain(ID('V1'));
    expect(exp.text).not.toContain(ID('C1'));
    const edit = await mgr.patch(`/api/employee-master/records/${manualId}`).send({ division: 'X' });
    expect([403, 404]).toContain(edit.status);
  });

  it('10: exports Excel and CSV with real values and blank (not invented) missing values', async () => {
    const csv = await admin.get('/api/employee-master/export').query({ format: 'csv', completeness: 'incomplete', search: `T${sfx}` });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-disposition']).toMatch(/bsc-employees-incomplete\.csv/);
    const lines = csv.text.replace(/^\ufeff/, '').split('\r\n');
    expect(lines[0]).toBe('Emp ID,Emp Name,DOJ,Gender,DOB,Email ID,Phone No,Blood Group,Employment Status,PAN No,UAN No,Section,Location,Division,Designation,Floor,Department,Shift,Record Status,Missing Fields');
    const i3 = lines.find((l) => l.startsWith(ID('I3')))!;
    expect(i3).toContain(',Incomplete,');
    expect(i3).not.toMatch(/0000000000|Missing,|N\/A/);

    const x = await admin.get('/api/employee-master/export').query({ format: 'xlsx', groupBy: 'location', search: `T${sfx}` }).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(x.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(expect.arrayContaining(['BEL', 'DAV']));
    expect(wb.getWorksheet('BEL')!.getRow(1).getCell(1).value).toBe('Emp ID');
  });

  it('import report can be downloaded', async () => {
    const hist = await admin.get('/api/employee-master/imports');
    expect(hist.status).toBe(200);
    const id = hist.body.imports[0].id;
    const rep = await admin.get(`/api/employee-master/imports/${id}/report`).query({ format: 'csv' });
    expect(rep.status).toBe(200);
    expect(rep.text).toContain('Excel Row,Emp ID');
  });

  it('12: reads dates day first, and never guesses', () => {
    for (const d of ['31-12-2021', '31/12/21', '2021-12-31', '31 Dec 2021', '31-Dec-21', '44561', '2021-12-31 00:00:00']) expect(normalizeDate(d), d).toBe('2021-12-31');
    expect(normalizeDate('05/06/98')).toBe('1998-06-05');
    for (const d of ['12/31/2021', '31-02-2021', 'soon', '2021', '']) expect(normalizeDate(d), d).toBeNull();
    expect(normalizePan(' abcde1234f ')).toBe('ABCDE1234F');
    expect(normalizePan('ABC1234')).toBeNull();
    expect(normalizeUan('1001 2345 6789')).toBe('100123456789');
    expect(normalizeUan('1.00123E+11')).toBeNull();
    expect(normalizeEmploymentStatus('Resigned')).toBe('inactive');
    expect(normalizeEmploymentStatus('Purple')).toBeNull();
  });

  const FULL = ['Emp ID', 'Emp Name', 'DOJ', 'Gender', 'DOB', 'Email ID', 'Phone No', 'Blood Group', 'Employment Status', 'PAN No', 'UAN No', 'Section', 'Location', 'Division', 'Designation', 'Floor', 'Department', 'Shift'];
  const saved = (code: string) => queryOne<Record<string, unknown>>('SELECT email, joining_date, gender, date_of_birth, pan_number, uan_number, status, deactivated_at FROM employees WHERE employee_code = ?', [code]);
  const mail = (n: string) => `real.${n}.${sfx}@example.com`;

  it('13: imports the full 18-column sheet', async () => {
    const org = [`EM Sarees ${sfx}`, 'BEL', 'Retail', `EM Sales Executive ${sfx}`, `EF${sfx}`, `EM Sales ${sfx}`, 'MEN2'];
    const buf = await xlsx([
      FULL,
      [ID('F1'), 'Full One', new Date(Date.UTC(2021, 11, 31)) as unknown as string, 'M', '05/06/1998', mail('one').toUpperCase(), phone(), 'A+', 'Active', 'abcde1234f', 100123456789, ...org],
      [ID('F2'), 'Full Two', '01-04-2020', 'Female', '', '', phone(), 'B+', 'Resigned', '', '', ...org],
      [ID('F3'), 'Full Three', '13/13/2020', 'x', '01-01-2090', mail('one'), phone(), 'B+', '', 'BAD', '12', ...org],
      [ID('F4'), 'Full Four', '', '', '', '', phone(), 'B+', 'Purple', '', '', ...org],
    ]);
    const { parsed, result } = await importFile(admin, buf);
    expect(Object.values(parsed.mapping)).toEqual(FULL.map((_, i) => i));
    expect(result.summary).toMatchObject({ newRecords: 3, newComplete: 3, errors: 1 });
    expect(await saved(ID('F1'))).toMatchObject({ email: mail('one'), joining_date: '2021-12-31', gender: 'male', date_of_birth: '1998-06-05', pan_number: 'ABCDE1234F', uan_number: '100123456789', status: 'active', deactivated_at: null });
    const f2 = await saved(ID('F2'));
    expect(f2).toMatchObject({ gender: 'female', joining_date: '2020-04-01', status: 'inactive' });
    expect(f2!.deactivated_at).toBeTruthy();
    expect(await saved(ID('F3'))).toMatchObject({ joining_date: null, gender: null, date_of_birth: null, pan_number: null, uan_number: null, status: 'active' });
    expect((await saved(ID('F3')))!.email).toMatch(/@bsctextiles\.in$/);
    expect(result.rows[2].warnings).toHaveLength(6);
    expect(result.rows[3].reason).toMatch(/Purple/);
  });

  it('14: fill mode adds the new details to existing employees without overwriting', async () => {
    const line = (code: string, email: string, status = '') => [code, 'Any', '01-01-2019', 'F', '02-02-1990', email, '', '', status, 'ZZZZZ9999Z', '999999999999', '', '', '', '', '', '', ''];
    const buf = await xlsx([FULL, line(ID('C1'), mail('c1'), 'Resigned'), line(ID('F1'), mail('other'))]);
    const { result } = await importFile(admin, buf, { mode: 'fill' });
    expect(result.summary).toMatchObject({ updates: 1, alreadyExisting: 1 });
    expect(await saved(ID('C1'))).toMatchObject({ email: mail('c1'), joining_date: '2019-01-01', gender: 'female', date_of_birth: '1990-02-02', pan_number: 'ZZZZZ9999Z', status: 'active' });
    expect(result.rows[0].warnings.join()).toMatch(/does not change/);
    expect(await saved(ID('F1'))).toMatchObject({ email: mail('one'), joining_date: '2021-12-31', pan_number: 'ABCDE1234F' });
  });

  it('15: an import cannot redirect the e-mail of a privileged account', async () => {
    const generated = `${ID('C2').toLowerCase().replace(/[^a-z0-9]/g, '')}@bsctextiles.in`;
    await execute("UPDATE employees SET role_id = (SELECT id FROM roles WHERE slug = 'super_admin') WHERE employee_code = ?", [ID('C2')]);
    const buf = await xlsx([['Emp ID', 'Emp Name', 'Email ID'], [ID('C2'), 'Any', mail('c2')]]);
    const { result } = await importFile(admin, buf, { mode: 'fill' });
    expect(result.summary).toMatchObject({ updates: 0, alreadyExisting: 1 });
    expect((await saved(ID('C2')))!.email).toBe(generated);
  });

  it('16: PAN and UAN are hidden from users who cannot manage records', async () => {
    const res = await admin.post('/api/employee-master/records').send({ employeeCode: ID('V2'), fullName: 'Dav Pan', locationId: m.dav, panNumber: 'PQRST1234K', uanNumber: '123412341234', joiningDate: '2022-01-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ panNumber: 'PQRST1234K', joiningDate: '2022-01-01' });
    const mgr = await login(DAV_MANAGER);
    const detail = await mgr.get(`/api/employee-master/records/${res.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.record.joiningDate).toBe('2022-01-01');
    const exp = await mgr.get('/api/employee-master/export').query({ format: 'csv', search: ID('V2') });
    expect(exp.text).toContain(ID('V2'));
    for (const text of [JSON.stringify(detail.body), exp.text]) expect(text).not.toMatch(/PQRST1234K|123412341234/);
    expect((await admin.patch(`/api/employee-master/records/${res.body.id}`).send({ panNumber: 'NOPE' })).status).toBe(400);
  });

  it('11: data persists across a new login', async () => {
    const again = await login(ADMIN);
    const res = await again.get(`/api/employee-master/records/${manualId}`);
    expect(res.status).toBe(200);
    expect(res.body.record).toMatchObject({ employeeCode: ID('M1X'), division: 'Retail', complete: true });
  });
});
