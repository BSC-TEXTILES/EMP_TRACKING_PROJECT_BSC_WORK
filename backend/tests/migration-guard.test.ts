import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { STARTING_DATA_FILES, assertNonDestructive, runMigrations, structureOnly } from '../src/db/migrate.js';

describe('migration safety guard', () => {
  it('refuses migrations that wipe data', () => {
    expect(() => assertNonDestructive('x.sql', 'DELETE FROM messages;')).toThrow(/destructive/);
    expect(() => assertNonDestructive('x.sql', 'SET FOREIGN_KEY_CHECKS = 0;\nTRUNCATE tickets;')).toThrow(/destructive/);
    expect(() => assertNonDestructive('x.sql', 'DROP TABLE employees;')).toThrow(/destructive/);
    expect(() => assertNonDestructive('021_clear_all_legacy_data.sql', 'DELETE FROM employees;')).toThrow(/destructive/);
    expect(() => assertNonDestructive('040_clear_all_tasks_data.sql', 'DELETE FROM tasks WHERE id > 0;')).toThrow(/destructive/);
    // Always-true conditions are full deletes in disguise.
    expect(() => assertNonDestructive('x.sql', 'DELETE FROM messages WHERE id > 0;')).toThrow(/destructive/);
    expect(() => assertNonDestructive('x.sql', 'DELETE FROM files WHERE 1 = 1;')).toThrow(/destructive/);
    expect(() => assertNonDestructive('x.sql', 'DELETE FROM notification_recipients WHERE notification_id > 0;')).toThrow(/destructive/);
  });

  it('runs a destructive migration only when that exact file is explicitly allowed', () => {
    const previous = process.env.ALLOW_DESTRUCTIVE_MIGRATION;
    try {
      process.env.ALLOW_DESTRUCTIVE_MIGRATION = '020_clear_old_data.sql';
      expect(() => assertNonDestructive('020_clear_old_data.sql', 'DELETE FROM messages WHERE id > 0;')).not.toThrow();
      expect(() => assertNonDestructive('021_other.sql', 'DELETE FROM messages WHERE id > 0;')).toThrow(/destructive/);
    } finally {
      if (previous === undefined) delete process.env.ALLOW_DESTRUCTIVE_MIGRATION;
      else process.env.ALLOW_DESTRUCTIVE_MIGRATION = previous;
    }
  });

  it('allows additive and targeted changes', () => {
    expect(() => assertNonDestructive('x.sql', "DELETE FROM otp_verifications WHERE created_at < NOW();\nALTER TABLE calls ADD COLUMN x INT;")).not.toThrow();
    expect(() => assertNonDestructive('x.sql', '-- DELETE FROM messages;\nCREATE TABLE IF NOT EXISTS t (id INT);')).not.toThrow();
  });

  it('accepts every additive migration (the opt-in data wipe 020 excepted)', () => {
    const dir = path.resolve(__dirname, '../../database/migrations');
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.sql') && !['020_clear_old_data.sql', '021_clear_all_legacy_data.sql', '026_keep_only_gagan_cb.sql', '040_clear_all_tasks_data.sql'].includes(name))) {
      expect(() => assertNonDestructive(file, fs.readFileSync(path.join(dir, file), 'utf8')), file).not.toThrow();
    }
  });
});

describe('structure without starting data', () => {
  it('leaves out only the statements that add or change rows', () => {
    const sql = "-- INSERT; note\nCREATE TABLE a (x INT DEFAULT 1, y TEXT COMMENT 'one; two');\nINSERT INTO a VALUES (1, 'it''s; fine');\n/* x; */ UPDATE a SET x = 2;\nSET @c := 1;\nALTER TABLE a ADD z DATETIME ON UPDATE CURRENT_TIMESTAMP;";
    expect(structureOnly(sql).split('\n')).toEqual([
      "CREATE TABLE a (x INT DEFAULT 1, y TEXT COMMENT 'one; two');", 'SET @c := 1;', 'ALTER TABLE a ADD z DATETIME ON UPDATE CURRENT_TIMESTAMP;',
    ]);
  });

  it('names a table that the file itself creates', () => {
    const dir = path.resolve(__dirname, '../../database/migrations');
    for (const [file, table] of Object.entries(STARTING_DATA_FILES)) {
      expect(fs.readFileSync(path.join(dir, file), 'utf8'), file).toContain(`CREATE TABLE IF NOT EXISTS ${table} `);
    }
  });
});

/**
 * The live database: file 060 failed there at every start, so 061 and later never ran, while the
 * app built most of those tables itself and people worked with them.
 */
describe('a database where file 060 failed for months', () => {
  const db = { ...config.db, database: `${config.db.database}_late` };
  let c: mysql.Connection;
  const rows = async (sql: string) => (await c.query<mysql.RowDataPacket[]>(sql))[0];
  const contents = async () => {
    const out: Record<string, string> = {};
    for (const { t } of await rows("SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> 'schema_migrations'")) {
      out[t as string] = JSON.stringify(await rows(`SELECT * FROM \`${t}\``));
    }
    return out;
  };

  beforeAll(async () => {
    if (!/test/i.test(db.database)) throw new Error('test databases only');
    c = await mysql.createConnection({ host: db.host, port: db.port, user: db.user, password: db.password, multipleStatements: true });
    await c.query(`DROP DATABASE IF EXISTS \`${db.database}\`; CREATE DATABASE \`${db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; USE \`${db.database}\``);
    await runMigrations(db, false);
  }, 120_000);
  afterAll(async () => {
    await c?.query(`DROP DATABASE IF EXISTS \`${db.database}\``);
    await c?.end();
  });

  it('gives a new installation its starting data', async () => {
    expect((await rows("SELECT id FROM mall_sections WHERE code LIKE '%-SEC-BILL'")).length).toBeGreaterThan(0);
    expect((await rows('SELECT id FROM role_sop_templates')).length).toBeGreaterThan(0);
  });

  it('applies the waiting files, adds what is missing and changes no data', async () => {
    await c.query(`
      DELETE FROM schema_migrations WHERE filename >= '060';
      SET FOREIGN_KEY_CHECKS = 0;
      DROP TABLE employee_master_imports; DROP TABLE monitoring_agent_status;
      DELETE FROM locations WHERE code = 'SHI'; DELETE FROM departments; DELETE FROM mall_sections WHERE code LIKE 'DAV-%';
      DELETE FROM role_permissions; DELETE FROM designations; DELETE FROM role_sop_templates WHERE code LIKE 'SOP-BILL%';
      SET FOREIGN_KEY_CHECKS = 1;
      UPDATE qr_codes SET destination_type = 'website', landing_page = 'offers' WHERE entity_type = 'location';
      UPDATE sop_tasks SET title = 'Changed by the shop' ORDER BY id LIMIT 1;`);
    const before = await contents();
    await runMigrations(db, false);
    const after = await contents();
    for (const [table, value] of Object.entries(before)) expect(after[table], table).toBe(value);
    expect(Object.keys(after).filter((t) => !(t in before)).sort()).toEqual(['employee_master_imports', 'monitoring_agent_status']);

    const files = fs.readdirSync(path.resolve(__dirname, '../../database/migrations')).filter((f) => f.endsWith('.sql') && f >= '060');
    expect((await rows("SELECT filename FROM schema_migrations WHERE filename >= '060' ORDER BY filename")).map((r) => r.filename)).toEqual(files.sort());
    // A second start has nothing left to do.
    await runMigrations(db, false);
    expect(await contents()).toEqual(after);
  }, 120_000);
});
