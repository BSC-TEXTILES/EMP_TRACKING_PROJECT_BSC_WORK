import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, execute, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';

/**
 * Production returned 500 on /sections/import/preview and /history when
 * migration 086 had not (fully) applied. The import feature must rebuild what it
 * needs itself instead of failing.
 */

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const PASSWORD = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026';
const sfx = Date.now().toString().slice(-5);

async function has(sql: string, params: unknown[]) {
  return Number((await queryOne<{ n: number }>(sql, params))?.n ?? 0) > 0;
}
const colExists = (c: string) => has("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND COLUMN_NAME = ?", [c]);
const idxExists = (i: string) => has("SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mall_sections' AND INDEX_NAME = ?", [i]);
const tableExists = () => has("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'section_import_batches'", []);

let locationId = 0;

beforeAll(async () => {
  // Simulate a server where migration 086 never applied.
  if (await idxExists('uq_mall_section_scope_name')) await execute('ALTER TABLE mall_sections DROP INDEX uq_mall_section_scope_name');
  for (const c of ['name_key', 'floor_key', 'loc_key', 'dup_tag']) {
    if (await colExists(c)) await execute(`ALTER TABLE mall_sections DROP COLUMN ${c}`);
  }
  await execute('DROP TABLE IF EXISTS section_import_batches');
  // An existing duplicate pair, as a live database may already hold.
  locationId = Number((await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'DAV'"))!.id);
  await execute("INSERT INTO mall_sections (location_id, floor_id, name, code, is_active) VALUES (?, NULL, ?, ?, 1), (?, NULL, ?, ?, 1)",
    [locationId, `HEAL${sfx} OLD`, `HL${sfx}A`, locationId, `heal${sfx} old`, `HL${sfx}B`]);
});

afterAll(async () => {
  await closePool();
});

describe('Section import rebuilds a missing 086 schema', () => {
  it('preview, import and history work and the schema comes back', async () => {
    const agent = request.agent(app);
    expect((await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: 'renukaradhya@bsctextiles.in', password: PASSWORD })).status).toBe(200);

    const rows = [{ name: `HEAL${sfx} NEW` }, { name: `HEAL${sfx} OLD` }];
    const preview = await agent.post('/api/store-org/sections/import/preview').send({ locationId, floor: 'unassigned', rows });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.summary).toMatchObject({ readyToImport: 1, alreadyExisting: 1 });

    const history = await agent.get(`/api/store-org/sections/import/history?locationId=${locationId}`);
    expect(history.status, JSON.stringify(history.body)).toBe(200);

    const imp = await agent.post('/api/store-org/sections/import').send({ locationId, floor: 'unassigned', rows });
    expect(imp.status, JSON.stringify(imp.body)).toBe(200);
    expect(imp.body.insertedCount).toBe(1);

    expect(await tableExists()).toBe(true);
    expect(await idxExists('uq_mall_section_scope_name')).toBe(true);
    // The older duplicate was kept (tagged), not deleted.
    expect(await has('SELECT COUNT(*) AS n FROM mall_sections WHERE code IN (?, ?)', [`HL${sfx}A`, `HL${sfx}B`])).toBe(true);
    const both = await queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM mall_sections WHERE code IN (?, ?)', [`HL${sfx}A`, `HL${sfx}B`]);
    expect(Number(both!.n)).toBe(2);
    // And from now on the database refuses duplicates again.
    await expect(execute('INSERT INTO mall_sections (location_id, floor_id, name, code, is_active) VALUES (?, NULL, ?, ?, 1)', [locationId, `Heal${sfx}  New`, `HL${sfx}C`]))
      .rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  });
});
