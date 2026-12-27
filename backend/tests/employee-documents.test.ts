import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/index.js';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { ensureStoreOpsSchema } from '../src/db/ensureStoreOpsSchema.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { FileService } from '../src/services/FileService.js';
import { addEmployee, makeHead, sectionOf, signIn, storeId, type Agent, type Unit } from './helpers.js';

const app = createApp();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const who: Record<string, { id: number; agent: Agent }> = {};
const staff: Record<string, number> = {};
let dav: number;
let saree: Unit;

const add = (key: string, employeeId: number, documentType: string, file = PNG, name = 'card.png', contentType = 'image/png') =>
  who[key].agent.post(`/api/employee-documents/${employeeId}`).field('documentType', documentType).attach('file', file, { filename: name, contentType });
const files = () => fs.readdirSync(FileService.uploadRoot()).length;

beforeAll(async () => {
  await syncRbac();
  dav = await storeId('DAV');
  const bel = await storeId('BEL');
  saree = await sectionOf(dav, 'Saree');
  const kids = await sectionOf(dav, 'Kids');
  const place = (u: Unit, location = dav) => ({ location, department: u.department_id, section: u.id });
  const person = async (key: string, role: string, at: Parameters<typeof addEmployee>[1]) => {
    const p = await addEmployee(role, at);
    who[key] = { id: p.id, agent: await signIn(app, p.email) };
  };
  await person('head', 'section_supervisor', place(saree));
  await makeHead(who.head.id, dav, { section: saree.id });
  await person('kidsHead', 'section_supervisor', place(kids));
  await makeHead(who.kidsHead.id, dav, { section: kids.id });
  await person('manager', 'store_manager', { location: dav });
  await person('hr', 'hr_manager', { location: dav });
  await person('hrOther', 'hr_manager', { location: bel });
  await person('analyst', 'data_analyst', { location: bel });
  await person('one', 'employee', place(saree));
  await person('colleague', 'employee', place(saree));
  staff.one = who.one.id;
}, 120_000);
afterAll(async () => {
  await execute(`UPDATE employees SET status = 'inactive' WHERE id IN (${Object.values(who).map((w) => w.id).join(',')})`);
  await closePool();
});

describe('employee documents', () => {
  let photo: number;
  let card: number;

  it('a head adds the papers of the own team, and sees who is missing what', async () => {
    let res = await add('head', staff.one, 'id_photo');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    photo = res.body.id;
    res = await add('head', staff.one, 'aadhaar');
    card = res.body.id;
    expect((await add('head', staff.one, 'aadhaar')).status).toBe(201); // the back of the card
    const list = (await who.head.agent.get(`/api/employee-documents?sectionId=${saree.id}`)).body;
    expect(list.canCheck).toBe(false);
    const row = list.employees.find((e: { id: number }) => e.id === staff.one);
    expect(row.documents).toEqual({ id_photo: 'waiting', aadhaar: 'waiting', bank_proof: 'missing' });
    expect(row.missing).toEqual(['bank_proof']);
    const missing = (await who.head.agent.get('/api/employee-documents?missing=aadhaar')).body.employees.map((e: { id: number }) => e.id);
    expect(missing).toContain(who.colleague.id);
    expect(missing).not.toContain(staff.one);
    // Sorting is honoured: names ascending, descending and by employee ID.
    const names = (q: string) => who.head.agent.get(`/api/employee-documents?${q}`).then((r) => r.body.employees.map((e: { fullName: string }) => e.fullName));
    const asc = await names('sortBy=name_asc');
    expect(asc).toEqual([...asc].sort((a, b) => a.localeCompare(b)));
    expect(await names('sortBy=name_desc')).toEqual([...asc].reverse());
    const codes = (await who.head.agent.get('/api/employee-documents?sortBy=code')).body.employees.map((e: { employeeCode: string }) => e.employeeCode);
    expect(codes).toEqual([...codes].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  });

  it('nobody outside the team, HR and the administrators can list, open or add', async () => {
    for (const key of ['kidsHead', 'manager', 'colleague', 'hrOther']) {
      expect((await who[key].agent.get(`/api/employee-documents/${staff.one}`)).status, key).toBe(403);
      expect((await who[key].agent.get(`/api/employee-documents/files/${card}`)).status, key).toBe(403);
      expect((await add(key, staff.one, 'pan')).status, key).toBe(403);
    }
    for (const key of ['manager', 'colleague']) expect((await who[key].agent.get('/api/employee-documents')).status, key).toBe(403);
    for (const key of ['kidsHead', 'hrOther']) {
      const ids = (await who[key].agent.get('/api/employee-documents?pageSize=500')).body.employees.map((e: { id: number }) => e.id);
      expect(ids, key).not.toContain(staff.one);
    }
    // The file is not reachable through the general file address either.
    const row = await queryOne<{ storage_key: string }>('SELECT storage_key FROM employee_documents WHERE id = ?', [card]);
    expect(await queryOne('SELECT id FROM files WHERE storage_key = ?', [row!.storage_key])).toBeFalsy();
    expect((await who.head.agent.get('/api/hr/documents')).status).toBe(404);
  });

  it('the team head, HR, the Data Analyst and the person open the file; the person adds nothing', async () => {
    for (const key of ['head', 'hr', 'analyst', 'one']) {
      const res = await who[key].agent.get(`/api/employee-documents/files/${card}`);
      expect(res.status, key).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
    }
    const mine = (await who.one.agent.get(`/api/employee-documents/${staff.one}`)).body;
    expect(mine).toMatchObject({ canAdd: false, canCheck: false });
    expect(JSON.stringify(mine)).not.toContain('storage');
    expect((await add('one', staff.one, 'bank_proof')).status).toBe(403);
    const opened = await query("SELECT id FROM audit_logs WHERE action = 'employee_document.opened' AND entity_id = ?", [staff.one]);
    expect(opened.length).toBe(3);
  });

  it('wrong files are refused and not kept', async () => {
    const before = files();
    expect((await add('head', staff.one, 'bank_proof', Buffer.from('<script>alert(1)</script>'), 'x.png')).status).toBe(400);
    expect((await add('head', staff.one, 'bank_proof', Buffer.from('hello'), 'x.html', 'text/html')).status).toBe(400);
    expect((await add('head', staff.one, 'password')).status).toBe(400);
    expect((await add('head', staff.one, 'id_photo', Buffer.from('%PDF-1.4 test'), 'x.pdf', 'application/pdf')).status).toBe(400);
    expect((await add('kidsHead', staff.one, 'pan')).status).toBe(403);
    expect(files()).toBe(before);
  });

  it('HR checks or sends back with a reason; a head cannot', async () => {
    const check = (key: string, id: number, body: object) => who[key].agent.patch(`/api/employee-documents/files/${id}`).send(body);
    expect((await check('head', photo, { status: 'verified' })).status).toBe(403);
    expect((await check('hr', photo, { status: 'rejected' })).status).toBe(400);
    expect((await check('hr', photo, { status: 'rejected', note: 'Not clear' })).status).toBe(200);
    let row = (await who.head.agent.get('/api/employee-documents')).body.employees.find((e: { id: number }) => e.id === staff.one);
    expect(row.documents.id_photo).toBe('rejected');
    expect(row.missing).toContain('id_photo');
    expect((await who.head.agent.get(`/api/employee-documents/${staff.one}`)).body.documents.find((d: { id: number }) => d.id === photo).note).toBe('Not clear');
    const again = (await add('head', staff.one, 'id_photo')).body.id;
    expect((await check('analyst', again, { status: 'verified' })).status).toBe(200);
    row = (await who.head.agent.get('/api/employee-documents')).body.employees.find((e: { id: number }) => e.id === staff.one);
    expect(row.documents.id_photo).toBe('checked');
    // What is checked can be taken off only by those who check.
    expect((await who.head.agent.delete(`/api/employee-documents/files/${again}`)).status).toBe(403);
  });

  it('removing takes it off the list; the entry and the file stay', async () => {
    const before = files();
    expect((await who.head.agent.delete(`/api/employee-documents/files/${card}`)).status).toBe(200);
    expect((await who.head.agent.get(`/api/employee-documents/files/${card}`)).status).toBe(404);
    expect(await queryOne('SELECT id, removed_by FROM employee_documents WHERE id = ? AND removed_at IS NOT NULL', [card])).toMatchObject({ removed_by: who.head.id });
    expect(files()).toBe(before);
  });

  it('after a move the old head sees nothing any more', async () => {
    const kids = await sectionOf(dav, 'Kids');
    await execute('UPDATE employees SET department_id = ?, section_id = ? WHERE id = ?', [kids.department_id, kids.id, staff.one]);
    expect((await who.head.agent.get(`/api/employee-documents/${staff.one}`)).status).toBe(403);
    expect((await who.kidsHead.agent.get(`/api/employee-documents/${staff.one}`)).status).toBe(200);
  });

  it('the schema step can run again and keeps everything', async () => {
    const count = () => queryOne('SELECT COUNT(*) AS n, COUNT(storage_key) AS f FROM employee_documents');
    const before = await count();
    await ensureStoreOpsSchema();
    expect(await count()).toEqual(before);
  });
});

describe('bank details', () => {
  const put = (key: string, body: Record<string, unknown>) => who[key].agent.put(`/api/employee-documents/${staff.one}/bank`).send(body);
  const bank = async () => (await who.head.agent.get(`/api/employee-documents/${staff.one}`)).body.bank;
  beforeAll(() => execute('UPDATE employees SET department_id = ?, section_id = ? WHERE id = ?', [saree.department_id, saree.id, staff.one]));

  it('the head may type them, every field is optional, and only numbers that can be right are taken', async () => {
    let res = await put('head', { bankName: 'State Bank of India' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await bank()).toMatchObject({ bankName: 'State Bank of India', accountNumber: null, ifsc: null });
    expect((await put('head', { accountNumber: '12 34' })).status).toBe(400);
    expect((await put('head', { ifsc: 'SBIN123' })).status).toBe(400);
    res = await put('head', { bankName: 'State Bank of India', accountNumber: '1234 5678 9012', ifsc: 'sbin0001234' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await bank()).toMatchObject({ accountNumber: '123456789012', ifsc: 'SBIN0001234' });
    expect((await put('hr', { bankName: 'Canara Bank' })).status).toBe(200);
  });

  it('nobody else may read or change them, and the history holds no account number', async () => {
    for (const key of ['kidsHead', 'manager', 'colleague', 'hrOther', 'one']) expect((await put(key, { bankName: 'X' })).status, key).toBe(403);
    const logs = await query("SELECT * FROM audit_logs WHERE entity_id = ? AND action LIKE '%bank%'", [staff.one]);
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain('123456789012');
  });
});

describe('profile photos of employees', () => {
  const photo = (key: string, id: number, file = PNG) => who[key].agent.post(`/api/me/photo/${id}`).attach('file', file, { filename: 'me.png', contentType: 'image/png' });
  it('the head changes those of the own team, HR those of the store, nobody else', async () => {
    const res = await photo('head', staff.one);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await queryOne<{ photo_url: string }>('SELECT photo_url FROM employees WHERE id = ?', [staff.one]))!.photo_url).toBe(res.body.photoUrl);
    expect((await photo('hr', staff.one)).status).toBe(201);
    for (const key of ['kidsHead', 'manager', 'colleague', 'hrOther']) expect((await photo(key, staff.one)).status, key).toBe(403);
    expect((await photo('head', staff.one, Buffer.from('hello'))).status).toBe(400);
    expect((await who.kidsHead.agent.delete(`/api/me/photo/${staff.one}`)).status).toBe(403);
    expect((await who.head.agent.delete(`/api/me/photo/${staff.one}`)).status).toBe(200);
  });
});
