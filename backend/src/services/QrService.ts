import crypto from 'node:crypto';
import QRCode from 'qrcode';
import PDFDocument from 'pdfkit';
import { execute, query, queryOne } from '../db/index.js';
import { ensureQrSchema } from '../db/ensureMallSchema.js';
import { config } from '../config.js';
import { ApiError } from '../lib/http.js';
import { recordAudit } from '../lib/audit.js';
import { retryDeadlock } from '../lib/deadlockRetry.js';
import type { AuthUser } from './AuthService.js';

type QrEntity = 'location' | 'floor' | 'section' | 'general' | 'campaign';
type QrStatus = 'active' | 'inactive' | 'revoked';
type DestinationType = 'store_directory' | 'website' | 'campaign' | 'custom';

export const LANDING_PAGES = ['home', 'collections', 'stores', 'about', 'follow'] as const;
export const PRODUCT_CATEGORIES = [
  { slug: 'womens-wear', name: "Women's Wear", description: 'Everyday elegance and festive wear for every generation.' },
  { slug: 'mens-wear', name: "Men's Wear", description: 'Classic shirts, trousers and occasion wear for men.' },
  { slug: 'kids-wear', name: 'Kids’ Wear', description: 'Comfortable, colourful clothing for children.' },
  { slug: 'wedding-collections', name: 'Wedding Collections', description: 'Curated trousseau and wedding shopping for the whole family.' },
  { slug: 'pure-silk-sarees', name: 'Pure Silk Sarees', description: 'Traditional silk sarees selected for weddings and festivals.' },
  { slug: 'custom-made-menswear', name: 'Custom-Made Menswear', description: 'Personal tailoring and made-to-measure menswear.' },
  { slug: 'bridal-collections', name: 'Bridal Collections', description: 'Bridal sarees, lehengas and coordinated family outfits.' },
  { slug: 'luxury-fabrics', name: 'Luxury Fabrics', description: 'Premium fabrics for tailoring and special occasions.' },
  { slug: 'home-furnishing', name: 'Home Furnishing', description: 'Bed linen, furnishings and home textiles.' },
  { slug: 'accessories', name: "Accessories & More", description: 'Matching accessories and family store essentials.' },
] as const;

interface QrRow {
  id: number;
  unique_code: string;
  entity_type: QrEntity;
  entity_id: number;
  location_id: number | null;
  floor_id: number | null;
  section_id: number | null;
  label: string;
  destination_type: DestinationType;
  landing_page: string;
  custom_url: string | null;
  campaign_id: number | null;
  store_code: string | null;
  animation_enabled: number;
  social_enabled: number;
  status: QrStatus;
  version: number;
  scan_count?: number;
  last_scanned_at?: string | null;
  location_name?: string | null;
  location_code?: string | null;
  floor_name?: string | null;
  section_name?: string | null;
  campaign_name?: string | null;
}

const PUBLIC_BASE = (config.appUrl || '').replace(/\/+$/, '');

function codeFor(entity: QrEntity, id: number, nonce?: string): string {
  const prefix = entity === 'location' ? 'L' : entity === 'floor' ? 'F' : entity === 'section' ? 'S' : entity === 'campaign' ? 'C' : 'G';
  const digest = crypto.createHash('sha256').update(`${entity}:${id}:${nonce ?? 'v1'}`).digest('hex').slice(0, 12).toUpperCase();
  return `BSC-${prefix}-${digest}`;
}

function randomCode(prefix = 'C'): string {
  return `BSC-${prefix}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

function map(row: QrRow) {
  return {
    id: Number(row.id),
    code: row.unique_code,
    entityType: row.entity_type,
    entityId: Number(row.entity_id),
    locationId: row.location_id ? Number(row.location_id) : null,
    floorId: row.floor_id ? Number(row.floor_id) : null,
    sectionId: row.section_id ? Number(row.section_id) : null,
    label: row.label,
    destinationType: row.destination_type ?? 'store_directory',
    landingPage: row.landing_page ?? 'home',
    customUrl: row.custom_url ?? null,
    campaignId: row.campaign_id ? Number(row.campaign_id) : null,
    campaignName: row.campaign_name ?? null,
    storeCode: row.store_code ?? row.location_code ?? null,
    animationEnabled: row.animation_enabled === undefined ? true : Boolean(row.animation_enabled),
    socialEnabled: row.social_enabled === undefined ? true : Boolean(row.social_enabled),
    locationName: row.location_name ?? null,
    locationCode: row.location_code ?? null,
    floorName: row.floor_name ?? null,
    sectionName: row.section_name ?? null,
    status: row.status,
    version: Number(row.version ?? 1),
    scanCount: Number(row.scan_count ?? 0),
    lastScannedAt: row.last_scanned_at ?? null,
    scanUrl: `${PUBLIC_BASE}/qr/${row.unique_code}`,
  };
}

function scanBaseUrl(reqBase?: string): string {
  return (reqBase || PUBLIC_BASE).replace(/\/+$/, '');
}

function slugify(value: string): string {
  const slug = value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  if (!slug) throw ApiError.badRequest('Enter a valid campaign name.');
  return slug;
}

/** Rejects script URLs, credentials, private networks and localhost in production. */
export function validateDestinationUrl(raw: string): string {
  const value = raw.trim();
  if (!value || value.length > 500) throw ApiError.badRequest('Enter a destination URL.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw ApiError.badRequest('Destination URL is not valid.');
  }
  const localAllowed = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(localAllowed && url.protocol === 'http:')) {
    throw ApiError.badRequest('Destination URL must use HTTPS.');
  }
  if (url.username || url.password) throw ApiError.badRequest('Destination URL must not contain credentials.');
  const host = url.hostname.toLowerCase();
  if (!localAllowed) {
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw ApiError.badRequest('Destination URL must be a public website.');
    if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host === '0.0.0.0' || host === '[::1]') {
      throw ApiError.badRequest('Destination URL must be a public website.');
    }
    if (/^\[?[0-9a-f:]+\]?$/i.test(host) && host.includes(':')) throw ApiError.badRequest('Destination URL must use a public domain name.');
  }
  return url.toString();
}

function validateSocialUrl(kind: string, raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  const url = validateDestinationUrl(value);
  const host = new URL(url).hostname.toLowerCase();
  const allowed: Record<string, string[]> = {
    instagram: ['instagram.com'],
    facebook: ['facebook.com', 'fb.com'],
    youtube: ['youtube.com', 'youtu.be'],
  };
  if (!(allowed[kind] ?? []).some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw ApiError.badRequest(`Enter an official ${kind} URL.`);
  }
  return url;
}

function deviceCategory(ua: string): 'mobile' | 'tablet' | 'desktop' | 'other' {
  if (/ipad|tablet|playbook|silk/i.test(ua)) return 'tablet';
  if (/mobi|iphone|ipod|android.*mobile|windows phone/i.test(ua)) return 'mobile';
  if (/android/i.test(ua)) return 'tablet';
  if (/windows|macintosh|linux|x11/i.test(ua)) return 'desktop';
  return 'other';
}

function visitorHash(ip: string | undefined, ua: string | undefined): string {
  const day = new Date().toISOString().slice(0, 10);
  const salt = process.env.QR_ANALYTICS_SALT || process.env.JWT_SECRET || 'bsc-qr-analytics';
  return crypto.createHash('sha256').update(`${salt}|${day}|${ip ?? ''}|${ua ?? ''}`).digest('hex');
}

function parseJson(value: unknown, fallback: unknown): unknown {
  if (typeof value !== 'string' || !value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

export class QrService {
  private static assertManager(actor: AuthUser): void {
    const allowed = actor.permissions.includes('*')
      || actor.permissions.includes('roles.manage')
      || actor.permissions.includes('locations.manage')
      || actor.permissions.includes('org.manage');
    if (!allowed) throw ApiError.forbidden('You cannot manage QR codes.');
  }

  /** Creates missing QR rows for every active location, floor, section and the general website. */
  static async syncCodes(actor?: AuthUser): Promise<number> {
    await ensureQrSchema();
    let created = 0;
    const general = await execute(
      `INSERT IGNORE INTO qr_codes
         (unique_code, entity_type, entity_id, label, destination_type, landing_page, animation_enabled, social_enabled, generated_by)
       VALUES ('BSC-GENERAL-WEBSITE', 'general', 0, 'BSC Textiles — General Website', 'website', 'home', 1, 1, ?)`,
      [actor?.id ?? null],
    );
    created += general.affectedRows;

    const [locations, floors, sections] = await Promise.all([
      query<{ id: number; name: string; code: string }>('SELECT id, name, code FROM locations WHERE is_active = 1 AND code <> \'ALL\''),
      query<{ id: number; location_id: number | null; name: string }>('SELECT id, location_id, name FROM mall_floors WHERE is_active = 1'),
      query<{ id: number; floor_id: number | null; name: string }>('SELECT id, floor_id, name FROM mall_sections WHERE is_active = 1'),
    ]);
    // Only what is missing is written: an INSERT for every unit locks the table against other requests.
    const existing = new Set((await query<{ entity_type: string; entity_id: number }>(
      "SELECT entity_type, entity_id FROM qr_codes WHERE entity_type IN ('location','floor','section')",
    )).map((q) => `${q.entity_type}:${q.entity_id}`));
    const add = (sql: string, params: unknown[]) => retryDeadlock(() => execute(sql, params));
    for (const l of locations) {
      // Do not recreate a QR row that was regenerated (its code is intentionally different).
      if (existing.has(`location:${l.id}`)) continue;
      const res = await add(
        `INSERT IGNORE INTO qr_codes (unique_code, entity_type, entity_id, location_id, label, generated_by)
         SELECT ?, 'location', ?, ?, ?, ? FROM DUAL
         WHERE NOT EXISTS (SELECT 1 FROM qr_codes WHERE entity_type = 'location' AND entity_id = ?)`,
        [codeFor('location', l.id), l.id, l.id, `${l.name} (${l.code})`, actor?.id ?? null, l.id],
      );
      created += res.affectedRows;
    }
    const floorById = new Map(floors.map((f) => [Number(f.id), f]));
    for (const f of floors) {
      if (existing.has(`floor:${f.id}`)) continue;
      const loc = locations.find((l) => Number(l.id) === Number(f.location_id));
      const res = await add(
        `INSERT IGNORE INTO qr_codes (unique_code, entity_type, entity_id, location_id, floor_id, label, generated_by)
         SELECT ?, 'floor', ?, ?, ?, ?, ? FROM DUAL
         WHERE NOT EXISTS (SELECT 1 FROM qr_codes WHERE entity_type = 'floor' AND entity_id = ?)`,
        [codeFor('floor', f.id), f.id, f.location_id, f.id, `${loc?.code ?? 'STORE'} · ${f.name}`, actor?.id ?? null, f.id],
      );
      created += res.affectedRows;
    }
    for (const s of sections) {
      if (existing.has(`section:${s.id}`)) continue;
      const floor = s.floor_id ? floorById.get(Number(s.floor_id)) : undefined;
      const loc = floor ? locations.find((l) => Number(l.id) === Number(floor.location_id)) : undefined;
      const res = await add(
        `INSERT IGNORE INTO qr_codes (unique_code, entity_type, entity_id, location_id, floor_id, section_id, label, generated_by)
         SELECT ?, 'section', ?, ?, ?, ?, ?, ? FROM DUAL
         WHERE NOT EXISTS (SELECT 1 FROM qr_codes WHERE entity_type = 'section' AND entity_id = ?)`,
        [codeFor('section', s.id), s.id, loc?.id ?? null, s.floor_id, s.id, `${loc?.code ?? 'STORE'} · ${floor?.name ?? 'Floor'} · ${s.name}`, actor?.id ?? null, s.id],
      );
      created += res.affectedRows;
    }
    return created;
  }

  private static selectSql(): string {
    return `SELECT q.*, l.name AS location_name, l.code AS location_code, f.name AS floor_name, s.name AS section_name,
                   c.name AS campaign_name,
                   (SELECT COUNT(*) FROM qr_scan_history h WHERE h.qr_id = q.id) AS scan_count,
                   (SELECT MAX(h.scanned_at) FROM qr_scan_history h WHERE h.qr_id = q.id) AS last_scanned_at
            FROM qr_codes q
            LEFT JOIN locations l ON l.id = q.location_id
            LEFT JOIN mall_floors f ON f.id = q.floor_id
            LEFT JOIN mall_sections s ON s.id = q.section_id
            LEFT JOIN qr_campaigns c ON c.id = q.campaign_id`;
  }

  static async list(actor: AuthUser, filters: { entityType?: string; locationId?: number; status?: string; destinationType?: string } = {}) {
    this.assertManager(actor);
    await ensureQrSchema();
    await this.syncCodes(actor);
    const where: string[] = ['1 = 1'];
    const params: unknown[] = [];
    if (filters.entityType && ['location', 'floor', 'section', 'general', 'campaign'].includes(filters.entityType)) {
      where.push('q.entity_type = ?');
      params.push(filters.entityType);
    }
    if (filters.locationId) {
      where.push('q.location_id = ?');
      params.push(filters.locationId);
    }
    if (filters.status && ['active', 'inactive', 'revoked'].includes(filters.status)) {
      where.push('q.status = ?');
      params.push(filters.status);
    }
    if (filters.destinationType && ['store_directory', 'website', 'campaign', 'custom'].includes(filters.destinationType)) {
      where.push('q.destination_type = ?');
      params.push(filters.destinationType);
    }
    const rows = await query<QrRow>(`${this.selectSql()} WHERE ${where.join(' AND ')} ORDER BY FIELD(q.entity_type, 'general','location','floor','section','campaign'), l.name, f.sort_order, s.name, q.id`, params);
    const [locations, floors, sections, campaigns] = await Promise.all([
      query<{ id: number; code: string; name: string }>('SELECT id, code, name FROM locations WHERE is_active = 1 ORDER BY name'),
      query<{ id: number; location_id: number | null; name: string }>('SELECT id, location_id, name FROM mall_floors WHERE is_active = 1 ORDER BY sort_order, name'),
      query<{ id: number; floor_id: number | null; name: string }>('SELECT id, floor_id, name FROM mall_sections WHERE is_active = 1 ORDER BY name'),
      query<Record<string, unknown>>(
        `SELECT c.*, (SELECT COUNT(*) FROM qr_scan_history h JOIN qr_codes q ON q.id = h.qr_id WHERE q.campaign_id = c.id) AS scan_count
         FROM qr_campaigns c ORDER BY c.created_at DESC`,
      ),
    ]);
    return {
      items: rows.map(map),
      locations,
      floors: floors.map((f) => ({ id: Number(f.id), locationId: f.location_id ? Number(f.location_id) : null, name: f.name })),
      sections: sections.map((s) => ({ id: Number(s.id), floorId: s.floor_id ? Number(s.floor_id) : null, name: s.name })),
      campaigns: campaigns.map((c) => ({
        id: Number(c.id), name: String(c.name), slug: String(c.slug), storeCode: c.store_code ? String(c.store_code) : null,
        landingPage: String(c.landing_page), status: String(c.status), scanCount: Number(c.scan_count ?? 0),
      })),
      landingPages: [...LANDING_PAGES],
    };
  }

  static async create(actor: AuthUser, input: {
    label: string;
    destinationType: DestinationType;
    storeCode?: string | null;
    campaignName?: string | null;
    landingPage?: string;
    customUrl?: string | null;
    animationEnabled?: boolean;
    socialEnabled?: boolean;
  }, ip?: string) {
    this.assertManager(actor);
    const label = input.label?.trim();
    if (!label || label.length < 2) throw ApiError.badRequest('Enter a QR label.');
    const destinationType = input.destinationType;
    if (!['store_directory', 'website', 'campaign', 'custom'].includes(destinationType)) throw ApiError.badRequest('Select a valid destination type.');
    const landingPage = input.landingPage && (LANDING_PAGES as readonly string[]).includes(input.landingPage) ? input.landingPage : 'home';
    const storeCode = input.storeCode?.trim().toUpperCase() || null;
    let locationId: number | null = null;
    if (storeCode) {
      const loc = await queryOne<{ id: number; code: string }>('SELECT id, code FROM locations WHERE code = ? AND is_active = 1', [storeCode]);
      if (!loc) throw ApiError.badRequest('Select a valid store.');
      locationId = Number(loc.id);
    }
    const customUrl = input.customUrl?.trim() ? validateDestinationUrl(input.customUrl) : null;
    if (destinationType === 'custom' && !customUrl) throw ApiError.badRequest('A secure destination URL is required for a custom QR code.');

    let campaignId: number | null = null;
    if (destinationType === 'campaign') {
      const name = input.campaignName?.trim() || label;
      const slug = slugify(name);
      const existing = await queryOne<{ id: number }>('SELECT id FROM qr_campaigns WHERE slug = ?', [slug]);
      if (existing) throw new ApiError(409, 'A campaign with this name already exists.', 'duplicate_campaign');
      const campaign = await execute(
        `INSERT INTO qr_campaigns (name, slug, store_code, landing_page, social_enabled, animation_enabled, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [name, slug, storeCode, landingPage, input.socialEnabled === false ? 0 : 1, input.animationEnabled === false ? 0 : 1, actor.id],
      );
      campaignId = campaign.insertId;
    }

    const prefix = destinationType === 'campaign' ? 'C' : destinationType === 'custom' ? 'X' : storeCode ?? 'W';
    const uniqueCode = randomCode(prefix);
    const entityType: QrEntity = destinationType === 'campaign' && campaignId ? 'campaign' : 'general';
    const entityId = entityType === 'campaign' ? campaignId! : 0;
    const res = await execute(
      `INSERT INTO qr_codes
         (unique_code, entity_type, entity_id, location_id, label, destination_type, landing_page, custom_url, campaign_id, store_code, animation_enabled, social_enabled, generated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uniqueCode, entityType, entityId, locationId, label, destinationType, landingPage, customUrl, campaignId, storeCode,
        input.animationEnabled === false ? 0 : 1, input.socialEnabled === false ? 0 : 1, actor.id],
    );
    await recordAudit({ actorId: actor.id, action: 'qr.created', entityType: 'qr_code', entityId: res.insertId, after: { label, destinationType, storeCode, landingPage, campaignId }, ip });
    return map((await queryOne<QrRow>(`${this.selectSql()} WHERE q.id = ?`, [res.insertId]))!);
  }

  static async updateDestination(actor: AuthUser, id: number, input: {
    label?: string;
    destinationType?: DestinationType;
    storeCode?: string | null;
    landingPage?: string;
    customUrl?: string | null;
    animationEnabled?: boolean;
    socialEnabled?: boolean;
    campaignId?: number | null;
  }, ip?: string) {
    this.assertManager(actor);
    const before = await queryOne<QrRow>('SELECT * FROM qr_codes WHERE id = ?', [id]);
    if (!before) throw ApiError.notFound('QR code not found.');
    const destinationType = input.destinationType ?? before.destination_type ?? 'store_directory';
    if (!['store_directory', 'website', 'campaign', 'custom'].includes(destinationType)) throw ApiError.badRequest('Select a valid destination type.');
    const landingPage = input.landingPage ?? before.landing_page ?? 'home';
    if (!(LANDING_PAGES as readonly string[]).includes(landingPage)) throw ApiError.badRequest('Select a valid landing page.');
    const storeCode = input.storeCode === undefined ? before.store_code : (input.storeCode?.trim().toUpperCase() || null);
    let locationId = before.location_id;
    if (storeCode) {
      const loc = await queryOne<{ id: number }>('SELECT id FROM locations WHERE code = ? AND is_active = 1', [storeCode]);
      if (!loc) throw ApiError.badRequest('Select a valid store.');
      locationId = Number(loc.id);
    } else if (input.storeCode === null || input.storeCode === '') {
      locationId = before.entity_type === 'location' ? before.location_id : null;
    }
    const customUrl = input.customUrl === undefined ? before.custom_url : (input.customUrl?.trim() ? validateDestinationUrl(input.customUrl) : null);
    if (destinationType === 'custom' && !customUrl) throw ApiError.badRequest('A secure destination URL is required for a custom QR code.');
    const campaignId = input.campaignId === undefined ? before.campaign_id : input.campaignId;
    if (destinationType === 'campaign' && !campaignId) throw ApiError.badRequest('Select a campaign for this QR code.');
    if (destinationType === 'campaign' && campaignId) {
      const campaign = await queryOne<{ id: number }>('SELECT id FROM qr_campaigns WHERE id = ?', [campaignId]);
      if (!campaign) throw ApiError.badRequest('Campaign not found.');
    }
    const label = input.label?.trim() || before.label;
    await execute(
      `UPDATE qr_codes SET label = ?, destination_type = ?, landing_page = ?, custom_url = ?, campaign_id = ?, store_code = ?, location_id = ?,
              animation_enabled = ?, social_enabled = ?, generated_by = ? WHERE id = ?`,
      [label, destinationType, landingPage, customUrl, campaignId, storeCode, locationId,
        input.animationEnabled === undefined ? before.animation_enabled : (input.animationEnabled ? 1 : 0),
        input.socialEnabled === undefined ? before.social_enabled : (input.socialEnabled ? 1 : 0), actor.id, id],
    );
    await recordAudit({
      actorId: actor.id, action: 'qr.destination_updated', entityType: 'qr_code', entityId: id,
      before: { destinationType: before.destination_type, landingPage: before.landing_page, customUrl: before.custom_url, storeCode: before.store_code },
      after: { destinationType, landingPage, customUrl, storeCode }, ip,
    });
    return map((await queryOne<QrRow>(`${this.selectSql()} WHERE q.id = ?`, [id]))!);
  }

  static async regenerate(actor: AuthUser, id: number, ip?: string) {
    this.assertManager(actor);
    const row = await queryOne<QrRow>('SELECT * FROM qr_codes WHERE id = ?', [id]);
    if (!row) throw ApiError.notFound('QR code not found.');
    const nextCode = codeFor(row.entity_type, Number(row.entity_id), `regen-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
    await execute("UPDATE qr_codes SET unique_code = ?, status = 'active', version = version + 1, generated_by = ?, generated_at = NOW(3) WHERE id = ?", [nextCode, actor.id, id]);
    await recordAudit({ actorId: actor.id, action: 'qr.regenerated', entityType: 'qr_code', entityId: id, before: { code: row.unique_code }, after: { code: nextCode }, ip });
    return map((await queryOne<QrRow>(`${this.selectSql()} WHERE q.id = ?`, [id]))!);
  }

  static async setStatus(actor: AuthUser, id: number, status: QrStatus, ip?: string) {
    this.assertManager(actor);
    const row = await queryOne<QrRow>('SELECT * FROM qr_codes WHERE id = ?', [id]);
    if (!row) throw ApiError.notFound('QR code not found.');
    await execute('UPDATE qr_codes SET status = ? WHERE id = ?', [status, id]);
    await recordAudit({ actorId: actor.id, action: `qr.${status}`, entityType: 'qr_code', entityId: id, before: { status: row.status }, after: { status }, ip });
    return map((await queryOne<QrRow>(`${this.selectSql()} WHERE q.id = ?`, [id]))!);
  }

  static async image(actor: AuthUser, id: number, format: string, baseUrl?: string): Promise<{ body: Buffer; contentType: string; filename: string }> {
    this.assertManager(actor);
    const row = await queryOne<QrRow>('SELECT * FROM qr_codes WHERE id = ?', [id]);
    if (!row) throw ApiError.notFound('QR code not found.');
    const url = `${scanBaseUrl(baseUrl)}/qr/${row.unique_code}`;
    const clean = row.unique_code.replace(/[^A-Z0-9-]/gi, '');
    if (format === 'svg') {
      const svg = await QRCode.toString(url, { type: 'svg', margin: 2, width: 512, errorCorrectionLevel: 'M' });
      return { body: Buffer.from(svg, 'utf8'), contentType: 'image/svg+xml', filename: `${clean}.svg` };
    }
    const png = await QRCode.toBuffer(url, { type: 'png', margin: 2, width: 512, errorCorrectionLevel: 'M' });
    if (format === 'pdf') {
      const pdf = await new Promise<Buffer>((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: 48 });
        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        doc.fontSize(18).text('BSC Textiles', { align: 'center' });
        doc.moveDown(0.5).fontSize(14).text(row.label, { align: 'center' });
        doc.moveDown(0.3).fontSize(9).fillColor('#555').text('Scan to open the BSC store experience', { align: 'center' });
        doc.image(png, (doc.page.width - 320) / 2, doc.y + 20, { width: 320 });
        doc.end();
      });
      return { body: pdf, contentType: 'application/pdf', filename: `${clean}.pdf` };
    }
    return { body: png, contentType: 'image/png', filename: `${clean}.png` };
  }

  // --------------------------- Public store content ---------------------------

  static async socialLinks(): Promise<Record<string, string>> {
    const rows = await query<{ setting_key: string; setting_value: string | null }>(
      "SELECT setting_key, setting_value FROM storefront_settings WHERE setting_key IN ('social.instagram','social.facebook','social.youtube')",
    ).catch(() => []);
    const result: Record<string, string> = {};
    for (const row of rows) {
      const key = row.setting_key.replace('social.', '');
      if (row.setting_value) result[key] = row.setting_value;
    }
    return result;
  }

  static async brandContent(): Promise<{ tagline: string; legacy: string; about: string }> {
    const rows = await query<{ setting_key: string; setting_value: string | null }>(
      "SELECT setting_key, setting_value FROM storefront_settings WHERE setting_key IN ('brand.tagline','brand.legacy','brand.about')",
    ).catch(() => []);
    const mapValue = new Map(rows.map((r) => [r.setting_key, r.setting_value ?? '']));
    return {
      tagline: mapValue.get('brand.tagline') || 'Complete Family Store',
      legacy: mapValue.get('brand.legacy') || '88 Years of Legacy Since 1938',
      about: mapValue.get('brand.about') || 'BSC Textiles has served families since 1938. Today it serves customers across Karnataka.',
    };
  }

  private static storeSelect(): string {
    return `SELECT l.id, l.code, l.name, l.city, l.state, l.address, l.latitude, l.longitude,
                   sp.tagline, sp.description, sp.phone, sp.email, sp.hours, sp.maps_url, sp.hero_image_url
            FROM locations l LEFT JOIN store_public_profiles sp ON sp.location_id = l.id`;
  }

  private static mapStore(row: Record<string, unknown>) {
    const address = row.address ? String(row.address) : null;
    const city = row.city ? String(row.city) : null;
    const query = encodeURIComponent([row.name, address, city, 'BSC Textiles'].filter(Boolean).join(', '));
    return {
      id: Number(row.id),
      code: String(row.code),
      name: String(row.name),
      city,
      state: row.state ? String(row.state) : null,
      address,
      tagline: row.tagline ? String(row.tagline) : null,
      description: row.description ? String(row.description) : null,
      phone: row.phone ? String(row.phone) : null,
      email: row.email ? String(row.email) : null,
      hours: row.hours ? String(row.hours) : null,
      mapsUrl: row.maps_url ? String(row.maps_url) : `https://www.google.com/maps/search/?api=1&query=${query}`,
      heroImageUrl: row.hero_image_url ? String(row.hero_image_url) : null,
      latitude: row.latitude !== null && row.latitude !== undefined ? Number(row.latitude) : null,
      longitude: row.longitude !== null && row.longitude !== undefined ? Number(row.longitude) : null,
    };
  }

  static async publicStores(): Promise<ReturnType<typeof QrService.mapStore>[]> {
    const rows = await query<Record<string, unknown>>(
      `${this.storeSelect()} WHERE l.is_active = 1 AND l.code IN ('BEL','DAV','SHI') ORDER BY FIELD(l.code, 'BEL','DAV','SHI')`,
    );
    return rows.map((r) => this.mapStore(r));
  }

  static async storefront(actor: AuthUser) {
    this.assertManager(actor);
    const [stores, social, brand] = await Promise.all([this.publicStores(), this.socialLinks(), this.brandContent()]);
    const codes = await query<{ id: number; code: string; name: string }>("SELECT id, code, name FROM locations WHERE is_active = 1 AND code IN ('BEL','DAV','SHI') ORDER BY FIELD(code,'BEL','DAV','SHI')");
    return { stores, social: { instagram: social.instagram ?? '', facebook: social.facebook ?? '', youtube: social.youtube ?? '' }, brand, locations: codes };
  }

  static async updateStorefront(actor: AuthUser, input: {
    social?: { instagram?: string; facebook?: string; youtube?: string };
    brand?: { tagline?: string; legacy?: string; about?: string };
    stores?: { locationId: number; address?: string | null; phone?: string | null; email?: string | null; hours?: string | null; mapsUrl?: string | null; tagline?: string | null; description?: string | null; heroImageUrl?: string | null }[];
  }, ip?: string) {
    this.assertManager(actor);
    const socialEntries: [string, string][] = [];
    if (input.social) {
      for (const kind of ['instagram', 'facebook', 'youtube'] as const) {
        if (input.social[kind] !== undefined) socialEntries.push([`social.${kind}`, validateSocialUrl(kind, input.social[kind] ?? '')]);
      }
    }
    const brandEntries: [string, string][] = [];
    if (input.brand) {
      for (const key of ['tagline', 'legacy', 'about'] as const) {
        if (input.brand[key] !== undefined) {
          const value = String(input.brand[key] ?? '').trim().slice(0, key === 'about' ? 2000 : 200);
          brandEntries.push([`brand.${key}`, value]);
        }
      }
    }
    for (const [key, value] of [...socialEntries, ...brandEntries]) {
      await execute(
        'INSERT INTO storefront_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)',
        [key, value, actor.id],
      );
    }
    for (const store of input.stores ?? []) {
      const loc = await queryOne<{ id: number }>("SELECT id FROM locations WHERE id = ? AND code IN ('BEL','DAV','SHI')", [store.locationId]);
      if (!loc) throw ApiError.badRequest('Store not found.');
      const email = store.email?.trim() || null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw ApiError.badRequest('Enter a valid store email address.');
      const phone = store.phone?.trim() || null;
      if (phone && !/^[0-9+\-\s()]{6,24}$/.test(phone)) throw ApiError.badRequest('Enter a valid store phone number.');
      const mapsUrl = store.mapsUrl?.trim() ? validateDestinationUrl(store.mapsUrl) : null;
      const hero = store.heroImageUrl?.trim() ? validateDestinationUrl(store.heroImageUrl) : null;
      if (store.address !== undefined) await execute('UPDATE locations SET address = ? WHERE id = ?', [store.address?.trim() || null, store.locationId]);
      await execute(
        `INSERT INTO store_public_profiles (location_id, tagline, description, phone, email, hours, maps_url, hero_image_url, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE tagline = VALUES(tagline), description = VALUES(description), phone = VALUES(phone), email = VALUES(email),
           hours = VALUES(hours), maps_url = VALUES(maps_url), hero_image_url = VALUES(hero_image_url), updated_by = VALUES(updated_by)`,
        [store.locationId, store.tagline?.trim().slice(0, 200) || null, store.description?.trim().slice(0, 2000) || null, phone, email,
          store.hours?.trim().slice(0, 255) || null, mapsUrl, hero, actor.id],
      );
    }
    await recordAudit({ actorId: actor.id, action: 'storefront.updated', entityType: 'storefront', entityId: null, after: { social: input.social, stores: input.stores?.map((s) => s.locationId), brand: input.brand }, ip });
    return this.storefront(actor);
  }

  /** Builds the approved directory for a location/floor/section QR without recording a scan. */
  private static async directoryForRow(row: QrRow) {
    let locationId: number | null = row.location_id ? Number(row.location_id) : null;
    let floorFilter: number | null = row.floor_id ? Number(row.floor_id) : null;
    let sectionFilter: number | null = row.section_id ? Number(row.section_id) : null;

    if (row.entity_type === 'location') {
      locationId = Number(row.entity_id);
      floorFilter = null;
      sectionFilter = null;
    } else if (row.entity_type === 'floor') {
      floorFilter = Number(row.entity_id);
      sectionFilter = null;
      const floor = await queryOne<{ location_id: number | null }>('SELECT location_id FROM mall_floors WHERE id = ?', [floorFilter]);
      locationId = floor?.location_id ? Number(floor.location_id) : locationId;
    } else if (row.entity_type === 'section') {
      sectionFilter = Number(row.entity_id);
      const section = await queryOne<{ floor_id: number | null }>('SELECT floor_id FROM mall_sections WHERE id = ?', [sectionFilter]);
      floorFilter = section?.floor_id ? Number(section.floor_id) : floorFilter;
      if (floorFilter) {
        const floor = await queryOne<{ location_id: number | null }>('SELECT location_id FROM mall_floors WHERE id = ?', [floorFilter]);
        locationId = floor?.location_id ? Number(floor.location_id) : locationId;
      }
    }
    if (row.store_code && !locationId) {
      const loc = await queryOne<{ id: number }>('SELECT id FROM locations WHERE code = ? AND is_active = 1', [row.store_code]);
      locationId = loc ? Number(loc.id) : null;
    }

    const location = locationId
      ? await queryOne<Record<string, unknown>>(
          `${this.storeSelect()} WHERE l.id = ? AND l.is_active = 1`, [locationId])
      : null;
    if (!location) return null;
    const mappedLocation = this.mapStore(location);
    const floors = await query<{ id: number; name: string; code: string; sort_order: number }>(
      `SELECT id, name, code, sort_order FROM mall_floors WHERE location_id = ? AND is_active = 1 ${floorFilter ? 'AND id = ?' : ''} ORDER BY sort_order, name`,
      floorFilter ? [locationId, floorFilter] : [locationId],
    );
    const visibleFloorIds = floors.map((f) => Number(f.id));
    const sectionWhere: string[] = [];
    const sectionParams: unknown[] = [...visibleFloorIds];
    if (sectionFilter) {
      sectionWhere.push('AND id = ?');
      sectionParams.push(sectionFilter);
    }
    const allSections = visibleFloorIds.length === 0
      ? []
      : await query<{ id: number; floor_id: number | null; name: string; code: string }>(
          `SELECT id, floor_id, name, code FROM mall_sections WHERE is_active = 1 AND floor_id IN (${visibleFloorIds.map(() => '?').join(',')}) ${sectionWhere.join(' ')} ORDER BY name`,
          sectionParams,
        );
    const directory = floors.map((f) => ({
      id: Number(f.id),
      name: f.name,
      code: f.code,
      sections: allSections.filter((s) => Number(s.floor_id) === Number(f.id)).map((s) => ({ id: Number(s.id), name: s.name, code: s.code })),
    }));
    return { location: mappedLocation, floors: directory, scope: { locationId: Number(locationId), floorId: floorFilter, sectionId: sectionFilter } };
  }

  private static async recordScan(row: QrRow, ip?: string, userAgent?: string, referrer?: string): Promise<void> {
    await execute(
      'INSERT INTO qr_scan_history (qr_id, ip, visitor_hash, device_category, referrer, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      [row.id, ip?.slice(0, 60) ?? null, visitorHash(ip, userAgent), deviceCategory(userAgent ?? ''), referrer?.slice(0, 255) ?? null, userAgent?.slice(0, 250) ?? null],
    );
  }

  /** A customer's scan only reads. Codes are created here only when the scanned one is not stored yet. */
  private static async scannedRow(code: string): Promise<QrRow | null> {
    await ensureQrSchema();
    const find = () => queryOne<QrRow>(`${this.selectSql()} WHERE q.unique_code = ?`, [code]);
    const row = await find();
    if (row) return row;
    await this.syncCodes();
    return find();
  }

  /**
   * Public directory endpoint retained for compatibility. Returns only approved
   * location/floor/section structure; never employee or HR data.
   */
  static async publicScan(code: string, ip?: string, userAgent?: string) {
    const row = await this.scannedRow(code);
    if (!row) throw ApiError.notFound('This QR code does not exist.');
    if (row.status !== 'active') throw ApiError.notFound('This QR code is no longer active.');
    await this.recordScan(row, ip, userAgent, undefined);
    const resolved = await this.directoryForRow(row);
    if (!resolved) throw ApiError.notFound('The location for this QR code is not available.');
    const rowMap = map(row);
    return {
      qr: { code: row.unique_code, entityType: row.entity_type, label: row.label, status: row.status },
      location: { id: resolved.location.id, code: resolved.location.code, name: resolved.location.name, city: resolved.location.city, address: resolved.location.address },
      floors: resolved.floors,
      title: rowMap.destinationType === 'store_directory' && row.entity_type !== 'location'
        ? row.label
        : `${resolved.location.name} – Store Directory`,
      scope: resolved.scope,
    };
  }

  /** Landing configuration for the cinematic public experience. */
  static async landing(code: string, ip?: string, userAgent?: string, referrer?: string) {
    const row = await this.scannedRow(code);
    if (!row) throw ApiError.notFound('This QR code does not exist.');
    if (row.status !== 'active') throw ApiError.notFound('This QR code is no longer active.');
    await this.recordScan(row, ip, userAgent, referrer);

    const qr = map(row);
    if (qr.destinationType === 'custom' && qr.customUrl) {
      return { kind: 'custom' as const, qr, redirectUrl: validateDestinationUrl(qr.customUrl) };
    }

    const [stores, social, brand, directory, campaigns] = await Promise.all([
      this.publicStores(),
      this.socialLinks(),
      this.brandContent(),
      this.directoryForRow(row).catch(() => null),
      query<Record<string, unknown>>("SELECT id, name, slug, description, store_code, landing_page, status, ends_at FROM qr_campaigns WHERE status = 'active' ORDER BY created_at DESC LIMIT 12").catch(() => []),
    ]);

    let campaign: { id: number; name: string; slug: string; description: string | null; storeCode: string | null; landingPage: string; status: string } | null = null;
    if (row.campaign_id) {
      const c = await queryOne<Record<string, unknown>>('SELECT id, name, slug, description, store_code, landing_page, status, social_enabled, animation_enabled FROM qr_campaigns WHERE id = ?', [row.campaign_id]);
      if (c) {
        campaign = {
          id: Number(c.id), name: String(c.name), slug: String(c.slug), description: c.description ? String(c.description) : null,
          storeCode: c.store_code ? String(c.store_code) : null, landingPage: String(c.landing_page), status: String(c.status),
        };
      }
    }

    const storeCode = qr.storeCode ?? campaign?.storeCode ?? null;
    const selectedStore = storeCode ? stores.find((s) => s.code === storeCode) ?? null : null;
    const landingPage = qr.landingPage || campaign?.landingPage || 'home';
    return {
      kind: 'experience' as const,
      qr,
      brand,
      social,
      socialEnabled: qr.socialEnabled,
      animationEnabled: qr.animationEnabled,
      landingPage,
      storeCode,
      store: selectedStore,
      stores,
      directory,
      campaign,
      campaigns: campaigns.map((c) => ({
        id: Number(c.id), name: String(c.name), slug: String(c.slug), description: c.description ? String(c.description) : null,
        storeCode: c.store_code ? String(c.store_code) : null, landingPage: String(c.landing_page), status: String(c.status),
      })),
      categories: PRODUCT_CATEGORIES,
      activeCampaigns: campaigns.length > 0,
    };
  }

  static async analytics(actor: AuthUser, days = 30) {
    this.assertManager(actor);
    const range = Math.min(365, Math.max(1, Number.isFinite(days) ? Math.floor(days) : 30));
    const since = `DATE_SUB(NOW(3), INTERVAL ${range} DAY)`;
    const [totals, unique, byStore, byCampaign, byDevice, byDay, topQr, recent] = await Promise.all([
      queryOne<{ total: number }>(`SELECT COUNT(*) AS total FROM qr_scan_history WHERE scanned_at >= ${since}`),
      queryOne<{ unique_visitors: number }>(`SELECT COUNT(DISTINCT visitor_hash) AS unique_visitors FROM qr_scan_history WHERE scanned_at >= ${since} AND visitor_hash IS NOT NULL`),
      query<Record<string, unknown>>(
        `SELECT COALESCE(q.store_code, l.code, 'OTHER') AS store_code, COUNT(*) AS scans, COUNT(DISTINCT h.visitor_hash) AS unique_visitors
         FROM qr_scan_history h JOIN qr_codes q ON q.id = h.qr_id LEFT JOIN locations l ON l.id = q.location_id
         WHERE h.scanned_at >= ${since} GROUP BY COALESCE(q.store_code, l.code, 'OTHER') ORDER BY scans DESC`,
      ),
      query<Record<string, unknown>>(
        `SELECT COALESCE(c.name, 'Direct / Store QR') AS campaign, COUNT(*) AS scans, COUNT(DISTINCT h.visitor_hash) AS unique_visitors
         FROM qr_scan_history h JOIN qr_codes q ON q.id = h.qr_id LEFT JOIN qr_campaigns c ON c.id = q.campaign_id
         WHERE h.scanned_at >= ${since} GROUP BY COALESCE(c.name, 'Direct / Store QR') ORDER BY scans DESC`,
      ),
      query<Record<string, unknown>>(
        `SELECT device_category, COUNT(*) AS scans FROM qr_scan_history WHERE scanned_at >= ${since} GROUP BY device_category ORDER BY scans DESC`,
      ),
      query<Record<string, unknown>>(
        `SELECT DATE(scanned_at) AS day, COUNT(*) AS scans, COUNT(DISTINCT visitor_hash) AS unique_visitors
         FROM qr_scan_history WHERE scanned_at >= ${since} GROUP BY DATE(scanned_at) ORDER BY day ASC`,
      ),
      query<Record<string, unknown>>(
        `SELECT q.id, q.unique_code, q.label, q.destination_type, q.store_code, COALESCE(l.code, '—') AS location_code,
                COUNT(h.id) AS scans, COUNT(DISTINCT h.visitor_hash) AS unique_visitors, MAX(h.scanned_at) AS last_scan
         FROM qr_codes q LEFT JOIN qr_scan_history h ON h.qr_id = q.id AND h.scanned_at >= ${since}
         LEFT JOIN locations l ON l.id = q.location_id
         GROUP BY q.id ORDER BY scans DESC, q.id ASC LIMIT 25`,
      ),
      query<Record<string, unknown>>(
        `SELECT h.scanned_at, h.device_category, h.referrer, q.unique_code, q.label
         FROM qr_scan_history h JOIN qr_codes q ON q.id = h.qr_id
         WHERE h.scanned_at >= ${since} ORDER BY h.scanned_at DESC LIMIT 50`,
      ),
    ]);
    return {
      rangeDays: range,
      totals: { scans: Number(totals?.total ?? 0), uniqueVisitors: Number(unique?.unique_visitors ?? 0) },
      byStore: byStore.map((r) => ({ storeCode: String(r.store_code), scans: Number(r.scans), uniqueVisitors: Number(r.unique_visitors) })),
      byCampaign: byCampaign.map((r) => ({ campaign: String(r.campaign), scans: Number(r.scans), uniqueVisitors: Number(r.unique_visitors) })),
      byDevice: byDevice.map((r) => ({ device: String(r.device_category), scans: Number(r.scans) })),
      byDay: byDay.map((r) => ({ day: String(r.day).slice(0, 10), scans: Number(r.scans), uniqueVisitors: Number(r.unique_visitors) })),
      topQr: topQr.map((r) => ({
        id: Number(r.id), code: String(r.unique_code), label: String(r.label), destinationType: String(r.destination_type),
        storeCode: r.store_code ? String(r.store_code) : r.location_code ? String(r.location_code) : null,
        scans: Number(r.scans), uniqueVisitors: Number(r.unique_visitors), lastScan: r.last_scan ? String(r.last_scan) : null,
      })),
      recent: recent.map((r) => ({
        scannedAt: String(r.scanned_at), device: String(r.device_category), referrer: r.referrer ? String(r.referrer) : null,
        code: String(r.unique_code), label: String(r.label),
      })),
    };
  }

  static async scanHistory(actor: AuthUser, limit = 100) {
    this.assertManager(actor);
    const rows = await query<Record<string, unknown>>(
      `SELECT h.id, h.scanned_at, h.ip, h.device_category, h.referrer, q.id AS qr_id, q.unique_code, q.label, q.entity_type
       FROM qr_scan_history h JOIN qr_codes q ON q.id = h.qr_id
       ORDER BY h.scanned_at DESC LIMIT ?`,
      [Math.min(500, Math.max(1, limit))],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      scannedAt: String(r.scanned_at),
      ip: r.ip ? String(r.ip) : null,
      device: r.device_category ? String(r.device_category) : 'other',
      referrer: r.referrer ? String(r.referrer) : null,
      qrId: Number(r.qr_id),
      code: String(r.unique_code),
      label: String(r.label),
      entityType: String(r.entity_type),
    }));
  }
}

void parseJson;
