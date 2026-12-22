import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, queryOne } from '../src/db/index.js';
import { assertNonDestructive } from '../src/db/migrate.js';
import { today } from '../src/lib/dates.js';
import { createApp } from '../src/index.js';

const app = createApp();
afterAll(async () => {
  await closePool();
});

const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';

async function loginAs(email: string, password = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

describe('Phase 9: WhatsApp Business EOD Report Sharing', () => {
  it('migration 081 passes non-destructive guard', async () => {
    const sqlPath = path.resolve(process.cwd(), '../database/migrations/081_whatsapp_eod_sharing.sql');
    const sql = await fs.readFile(sqlPath, 'utf8');
    expect(() => assertNonDestructive('081_whatsapp_eod_sharing.sql', sql)).not.toThrow();
  });

  it('manages recipients, formats BSC EOD message, prevents duplicate sends, and tracks retries', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const opDate = today();

    const loc = await queryOne<{ id: number }>("SELECT id FROM locations WHERE code = 'SHI' LIMIT 1");
    expect(loc).toBeDefined();

    // 1. Add recipient
    const phone = `+9198450${Date.now().toString().slice(-5)}`;
    const recRes = await admin.post('/api/whatsapp-eod/recipients').send({
      locationId: loc!.id,
      roleType: 'store_manager',
      recipientName: 'Shivamogga Manager',
      phoneNumber: phone,
    });
    expect(recRes.status).toBe(201);
    const recipientId = recRes.body.id as number;

    // 2. Share consolidated EOD (logs failure cleanly if Cloud API token not configured in test env)
    const shareRes = await admin.post('/api/whatsapp-eod/share/consolidated').send({
      businessDate: opDate,
      locationId: loc!.id,
      shareMode: 'pdf_and_summary',
      recipientIds: [recipientId],
    });
    expect(shareRes.status).toBe(200);
    expect(shareRes.body.messagePreview).toContain('BSC TEXTILES PRIVATE LIMITED');
    expect(shareRes.body.messagePreview).toContain('DAILY STORE EOD REPORT');
    expect(shareRes.body.messagePreview).toContain('Store: SHIVAMOGGA');

    const deliveryId = shareRes.body.results[0].deliveryId as number;

    // 3. Duplicate send prevented without forceResend
    const dupRes = await admin.post('/api/whatsapp-eod/share/consolidated').send({
      businessDate: opDate,
      locationId: loc!.id,
      shareMode: 'pdf_and_summary',
      recipientIds: [recipientId],
    });
    expect(dupRes.status).toBe(409);

    // 4. Retry increments retry_count
    const retryRes = await admin.post(`/api/whatsapp-eod/deliveries/${deliveryId}/retry`).send({});
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.retryCount).toBe(1);

    // Cleanup
    await admin.delete(`/api/whatsapp-eod/recipients/${recipientId}`);
  });
});
