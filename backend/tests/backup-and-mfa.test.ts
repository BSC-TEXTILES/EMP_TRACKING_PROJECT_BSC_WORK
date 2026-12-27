import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { closePool, execute, query } from '../src/db/index.js';
import { syncRbac } from '../src/lib/rbacSync.js';
import { hotp, totpStep } from '../src/lib/totp.js';
import { createApp } from '../src/index.js';
import { addEmployee, PASSWORD, signIn, storeId, type Agent } from './helpers.js';

const app = createApp();
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bsc-backup-'));
process.env.BACKUP_DIR = folder;
let admin: Agent;
let hr: Agent;
let personal: Awaited<ReturnType<typeof addEmployee>>;

beforeAll(async () => {
  await syncRbac();
  admin = await signIn(app, 'renukaradhya@bsctextiles.in');
  personal = await addEmployee('hr_manager', { location: await storeId('DAV') });
  hr = await signIn(app, personal.email);
});
afterAll(async () => {
  await closePool();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('backups', () => {
  it('are for the Super Admin only, and the download asks for the password', async () => {
    expect((await hr.get('/api/admin/backups')).status).toBe(403);
    expect((await hr.post('/api/admin/backups')).status).toBe(403);
    const made = await admin.post('/api/admin/backups');
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const url = `/api/admin/backups/${made.body.name}/download`;
    expect((await hr.post(url).send({ password: PASSWORD })).status).toBe(403);
    expect((await admin.post(url).send({ password: 'wrong' })).status).toBe(400);
    expect((await admin.post('/api/admin/backups/..%2F..%2F.env/download').send({ password: PASSWORD })).status).toBe(404);
    expect((await admin.post(url).send({ password: PASSWORD })).status).toBe(200);
  });

  it('can be put back into an empty database, with every row and every letter', async () => {
    const tricky = `O'Brien \\ "x"\n;-- ಕನ್ನಡ 🙂 \u0000 end`;
    await execute("INSERT INTO employee_preferences (employee_id, preferences) VALUES (?, JSON_OBJECT('note', ?))", [personal.id, tricky]);
    await execute('UPDATE employees SET exit_reason = ? WHERE id = ?', [tricky, personal.id]);
    const { body } = await admin.post('/api/admin/backups');
    const sql = gunzipSync(fs.readFileSync(path.join(folder, body.name))).toString('utf8');
    expect(sql).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE)\b/im);
    expect(sql.trimEnd().endsWith('-- Complete')).toBe(true);
    expect(sql).not.toMatch(/INSERT INTO `employee_sessions`/);

    const copy = `${config.db.database}_restore`;
    const conn = await mysql.createConnection({ host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password, multipleStatements: true, charset: 'utf8mb4' });
    try {
      await conn.query(`DROP DATABASE IF EXISTS \`${copy}\``);
      await conn.query(`CREATE DATABASE \`${copy}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await conn.query(`USE \`${copy}\``);
      await conn.query(sql);
      const tables = await query<{ name: string }>("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
      expect(body.tables).toBe(tables.length);
      const changing = new Set(['employee_sessions', 'otp_verifications', 'mfa_challenge_attempts', 'audit_logs']);
      for (const { name } of tables.filter((t) => !changing.has(t.name))) {
        const sum = `SELECT COUNT(*) AS n FROM \`${name}\``;
        const [[there]] = await conn.query<RowDataPacket[]>(sum);
        expect([name, Number(there.n)]).toEqual([name, Number((await query<{ n: number }>(sum))[0].n)]);
      }
      const all = 'SELECT * FROM employees ORDER BY id';
      const [back] = await conn.query<RowDataPacket[]>({ sql: all, dateStrings: true } as never);
      const now = await query<Record<string, unknown>>(all);
      const plain = (rows: Record<string, unknown>[]) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v)]).filter(([k]) => !['last_active_at', 'last_seen_at', 'updated_at'].includes(String(k)))));
      expect(plain(back as Record<string, unknown>[])).toEqual(plain(now));
      const [[prefs]] = await conn.query<RowDataPacket[]>("SELECT JSON_UNQUOTE(JSON_EXTRACT(preferences, '$.note')) AS note FROM employee_preferences WHERE employee_id = ?", [personal.id]);
      expect(prefs.note).toBe(tricky);
    } finally {
      await conn.query(`DROP DATABASE IF EXISTS \`${copy}\``);
      await conn.end();
    }
  }, 60_000);

  it('keeps the last fourteen', async () => {
    for (let i = 10; i < 30; i += 1) fs.writeFileSync(path.join(folder, `bsc-backup-2024-01-${i}-030000.sql.gz`), 'old');
    fs.writeFileSync(path.join(folder, 'somebody-elses-file.txt'), 'stays');
    const { BackupService } = await import('../src/services/BackupService.js');
    await BackupService.nightly();
    expect((await admin.get('/api/admin/backups')).body.backups).toHaveLength(14);
    expect(fs.existsSync(path.join(folder, 'somebody-elses-file.txt'))).toBe(true);
    expect(fs.readdirSync(folder).some((f) => f.endsWith('.partial'))).toBe(false);
    expect(await BackupService.isDue()).toBe(false);
  });
});

describe('code from the phone', () => {
  it('is set up with the password, then asked at sign-in', async () => {
    const wrong = await hr.post('/api/mfa/totp/setup').send({ password: 'wrong' });
    // 401 would sign the person out of the app.
    expect(wrong.status).toBe(400);
    const setup = await hr.post('/api/mfa/totp/setup').send({ password: PASSWORD });
    expect(setup.body.qr).toMatch(/^data:image\/png;base64,/);
    expect((await hr.post('/api/mfa/totp/confirm').send({ code: '000000' })).status).toBe(400);
    const done = await hr.post('/api/mfa/totp/confirm').send({ code: hotp(setup.body.secret, totpStep()) });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.recoveryCodes).toHaveLength(10);

    const login = await request(app).post('/api/auth/login').set('Origin', 'http://localhost:5173').send({ identifier: personal.email, password: PASSWORD });
    expect(login.body.user).toBeUndefined();
    expect(login.body).toMatchObject({ requiresOtp: true, preferred: 'totp' });
    const off = await hr.post('/api/mfa/disable').send({ method: 'totp', password: PASSWORD, code: done.body.recoveryCodes[0], codeMethod: 'recovery' });
    expect(off.body.enabled).toBe(false);
  });
});
