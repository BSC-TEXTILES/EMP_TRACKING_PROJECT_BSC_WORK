import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { closePool, execute, query, queryOne } from '../src/db/index.js';
import { createApp } from '../src/index.js';

const app = createApp();
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36';

afterAll(async () => {
  await closePool();
});

async function loginAs(email: string, password = process.env.TEST_LOGIN_PASSWORD || 'Workforce@2026') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ identifier: email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

describe('Cinematic BSC QR experience API', () => {
  it('serves the general landing payload with brand, stores, categories and no employee data', async () => {
    const res = await request(app).get('/api/qr/landing/BSC-GENERAL-WEBSITE').set('User-Agent', IPHONE_UA);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.kind).toBe('experience');
    expect(res.body.animationEnabled).toBe(true);
    expect(res.body.socialEnabled).toBe(true);
    expect(res.body.brand.legacy).toContain('1938');
    expect(res.body.categories.length).toBeGreaterThanOrEqual(8);
    expect(res.body.categories.map((c: { slug: string }) => c.slug)).toContain('pure-silk-sarees');
    const codes = (res.body.stores as { code: string }[]).map((s) => s.code).sort();
    expect(codes).toEqual(['BEL', 'DAV', 'SHI']);
    for (const store of res.body.stores as { mapsUrl: string; name: string; city: string }[]) {
      expect(store.mapsUrl).toMatch(/^https:\/\/www\.google\.com\/maps\/search/);
      expect(store.name).toBeTruthy();
      expect(store.city).toBeTruthy();
    }
    expect(res.body).not.toHaveProperty('employees');
    expect(JSON.stringify(res.body)).not.toContain('employee_code');
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  it('opens BEL, DAV and SHI store QR codes with the correct store and directory', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const list = await admin.get('/api/qr?entityType=location');
    expect(list.status).toBe(200);
    const items = list.body.items as { code: string; locationCode: string; destinationType: string }[];
    for (const code of ['BEL', 'DAV', 'SHI']) {
      const qr = items.find((q) => q.locationCode === code);
      expect(qr, `location QR for ${code}`).toBeDefined();
      const landing = await request(app).get(`/api/qr/landing/${qr!.code}`).set('User-Agent', IPHONE_UA);
      expect(landing.status, JSON.stringify(landing.body)).toBe(200);
      expect(landing.body.store?.code).toBe(code);
      expect(landing.body.storeCode).toBe(code);
      expect(landing.body.directory?.location?.code).toBe(code);
      expect(Array.isArray(landing.body.directory?.floors)).toBe(true);
      // The public directory never includes employee or HR records.
      expect(JSON.stringify(landing.body.directory)).not.toContain('employee_code');
    }
  });

  it('rejects unsafe custom destinations, validates storefront links, and hides unset fields', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const before = await admin.get('/api/qr/storefront');
    expect(before.status).toBe(200);
    expect(JSON.stringify(before.body)).not.toContain('password');

    const js = await admin.post('/api/qr').send({ label: 'Bad JS', destinationType: 'custom', customUrl: 'javascript:alert(1)' });
    expect(js.status).toBe(400);
    const data = await admin.post('/api/qr').send({ label: 'Bad Data', destinationType: 'custom', customUrl: 'data:text/html,<script>alert(1)</script>' });
    expect(data.status).toBe(400);
    const priv = await admin.post('/api/qr').send({ label: 'Private', destinationType: 'custom', customUrl: 'https://192.168.1.20/offer' });
    expect(priv.status).toBe(400);
    const creds = await admin.post('/api/qr').send({ label: 'Creds', destinationType: 'custom', customUrl: 'https://user:pass@example.com/' });
    expect(creds.status).toBe(400);

    const badSocial = await admin.put('/api/qr/storefront').send({ social: { instagram: 'https://example.com/not-instagram' } });
    expect(badSocial.status).toBe(400);

    const originalStore = (before.body.stores as { id: number; code: string; tagline: string | null }[]).find((s) => s.code === 'BEL')!;
    try {
      const saved = await admin.put('/api/qr/storefront').send({
        social: { youtube: 'https://www.youtube.com/@bsctextiles-test' },
        stores: [{ locationId: originalStore.id, tagline: `Premium family store ${Date.now()}` }],
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const landing = await request(app).get('/api/qr/landing/BSC-GENERAL-WEBSITE');
      expect(landing.body.social.youtube).toBe('https://www.youtube.com/@bsctextiles-test');
      const bel = (landing.body.stores as { code: string; tagline: string | null }[]).find((s) => s.code === 'BEL');
      expect(bel?.tagline).toContain('Premium family store');
      // Unset optional data stays absent rather than being invented.
      const noPhone = (landing.body.stores as { code: string; phone: string | null }[]).find((s) => s.code === 'DAV');
      if (!noPhone?.phone) expect(noPhone?.phone).toBeNull();
    } finally {
      await admin.put('/api/qr/storefront').send({
        social: { youtube: '' },
        stores: [{ locationId: originalStore.id, tagline: originalStore.tagline }],
      });
    }
  });

  it('creates campaign and custom QRs, updates dynamic destinations without changing the code, and enforces active status', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const runId = Date.now().toString(36);
    const created = await admin.post('/api/qr').send({
      label: `Campaign ${runId}`,
      destinationType: 'campaign',
      campaignName: `Festive ${runId}`,
      storeCode: 'SHI',
      landingPage: 'collections',
      animationEnabled: false,
      socialEnabled: false,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.code).toMatch(/^BSC-C-/);
    expect(created.body.campaignId).toBeTruthy();
    const originalCode = created.body.code as string;

    const first = await request(app).get(`/api/qr/landing/${originalCode}`).set('User-Agent', IPHONE_UA);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.kind).toBe('experience');
    expect(first.body.storeCode).toBe('SHI');
    expect(first.body.store?.code).toBe('SHI');
    expect(first.body.landingPage).toBe('collections');
    expect(first.body.animationEnabled).toBe(false);
    expect(first.body.socialEnabled).toBe(false);
    expect(first.body.campaign?.name).toBe(`Festive ${runId}`);

    // Change the destination without reprinting: same code now opens DAV stores page with animation.
    const changed = await admin.patch(`/api/qr/${created.body.id}/destination`).send({
      destinationType: 'website',
      storeCode: 'DAV',
      landingPage: 'stores',
      animationEnabled: true,
      socialEnabled: true,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.code).toBe(originalCode);
    const second = await request(app).get(`/api/qr/landing/${originalCode}`).set('User-Agent', DESKTOP_UA);
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.storeCode).toBe('DAV');
    expect(second.body.store?.code).toBe('DAV');
    expect(second.body.landingPage).toBe('stores');
    expect(second.body.animationEnabled).toBe(true);
    expect(second.body.socialEnabled).toBe(true);

    // Custom QR returns the validated redirect; it is never sent to a script or private URL.
    const custom = await admin.post('/api/qr').send({
      label: `Lookbook ${runId}`, destinationType: 'custom', customUrl: 'https://example.com/bsc-lookbook', animationEnabled: false,
    });
    expect(custom.status, JSON.stringify(custom.body)).toBe(201);
    const customLanding = await request(app).get(`/api/qr/landing/${custom.body.code}`);
    expect(customLanding.status).toBe(200);
    expect(customLanding.body.kind).toBe('custom');
    expect(customLanding.body.redirectUrl).toBe('https://example.com/bsc-lookbook');

    // Inactive codes stop opening.
    const off = await admin.patch(`/api/qr/${created.body.id}/status`).send({ status: 'inactive' });
    expect(off.status).toBe(200);
    expect((await request(app).get(`/api/qr/landing/${originalCode}`)).status).toBe(404);
    expect((await request(app).get('/api/qr/landing/DOES-NOT-EXIST')).status).toBe(404);
  });

  it('records scans and returns real totals, unique estimates, store/campaign/device/date breakdowns', async () => {
    const admin = await loginAs('renukaradhya@bsctextiles.in');
    const before = await admin.get('/api/qr/analytics?days=30');
    expect(before.status).toBe(200);
    const baseScans = before.body.totals.scans as number;
    const baseUnique = before.body.totals.uniqueVisitors as number;

    const runId = Date.now().toString(36);
    const created = await admin.post('/api/qr').send({
      label: `Analytics ${runId}`, destinationType: 'campaign', campaignName: `Analytics Campaign ${runId}`, storeCode: 'BEL',
    });
    expect(created.status).toBe(201);
    const code = created.body.code as string;
    // Run-specific clients guarantee fresh daily hashes while device detection stays real.
    const mobileUa = `${IPHONE_UA} BSC-QR-${runId}`;
    const desktopUa = `${DESKTOP_UA} BSC-QR-${runId}`;
    // Two mobile visits from the same client count as two scans and one unique visitor.
    expect((await request(app).get(`/api/qr/landing/${code}`).set('User-Agent', mobileUa)).status).toBe(200);
    expect((await request(app).get(`/api/qr/landing/${code}`).set('User-Agent', mobileUa)).status).toBe(200);
    expect((await request(app).get(`/api/qr/landing/${code}`).set('User-Agent', desktopUa)).status).toBe(200);

    const after = await admin.get('/api/qr/analytics?days=30');
    expect(after.status).toBe(200);
    expect(after.body.totals.scans - baseScans).toBe(3);
    expect(after.body.totals.uniqueVisitors - baseUnique).toBe(2);
    expect(after.body.byStore.some((s: { storeCode: string; scans: number }) => s.storeCode === 'BEL' && s.scans > 0)).toBe(true);
    expect(after.body.byCampaign.some((c: { campaign: string; scans: number }) => c.campaign === `Analytics Campaign ${runId}` && c.scans === 3)).toBe(true);
    expect(after.body.byDevice.some((d: { device: string }) => d.device === 'mobile')).toBe(true);
    expect(after.body.byDevice.some((d: { device: string }) => d.device === 'desktop')).toBe(true);
    expect(after.body.byDay.length).toBeGreaterThan(0);
    const top = (after.body.topQr as { id: number; scans: number; uniqueVisitors: number }[]).find((q) => q.id === created.body.id);
    expect(top?.scans).toBe(3);
    expect(top?.uniqueVisitors).toBeGreaterThanOrEqual(2);

    const history = await admin.get('/api/qr/history/all?limit=10');
    expect(history.status).toBe(200);
    const recent = (history.body.items as { code: string; device: string; visitorHash?: string }[]).find((r) => r.code === code);
    expect(recent).toBeDefined();
    expect(recent?.device).toBe('desktop');
    expect(recent).not.toHaveProperty('visitorHash');
    expect(JSON.stringify(history.body)).not.toContain('visitor_hash');
  });

  it('blocks ordinary employees from analytics, creation, destination changes and storefront settings', async () => {
    const emp = await queryOne<{ email: string }>(
      `SELECT e.email FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'employee' AND e.status = 'active' LIMIT 1`,
    );
    const agent = await loginAs(emp!.email);
    expect((await agent.get('/api/qr/analytics')).status).toBe(403);
    expect((await agent.get('/api/qr/storefront')).status).toBe(403);
    expect((await agent.put('/api/qr/storefront').send({ social: { instagram: '' } })).status).toBe(403);
    expect((await agent.post('/api/qr').send({ label: 'Unauthorized', destinationType: 'website' })).status).toBe(403);
    expect((await agent.patch('/api/qr/1/destination').send({ landingPage: 'home' })).status).toBe(403);
    // Public landing does not need a session.
    expect((await request(app).get('/api/qr/landing/BSC-GENERAL-WEBSITE')).status).toBe(200);
  });

  it('answers many customers at once, also while the codes are still being created', async () => {
    const section = (await queryOne<{ unique_code: string }>("SELECT unique_code FROM qr_codes WHERE entity_type = 'section' AND status = 'active' AND unique_code LIKE 'BSC-S-%' ORDER BY id DESC LIMIT 1"))!;
    await execute("DELETE FROM qr_codes WHERE entity_type IN ('floor', 'section')");
    const scan = () => request(app).get(`/api/qr/landing/${section.unique_code}`).set('User-Agent', IPHONE_UA);
    expect((await Promise.all(Array.from({ length: 12 }, scan))).map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(await query("SELECT entity_type, entity_id FROM qr_codes WHERE entity_type IN ('floor', 'section') GROUP BY entity_type, entity_id HAVING COUNT(*) > 1")).toEqual([]);
  });
});
