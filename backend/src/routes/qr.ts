import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, requireAny } from '../middleware/auth.js';
import { rateLimit } from '../middleware/security.js';
import { QrService } from '../services/QrService.js';
import type { AuthedRequest } from '../middleware/auth.js';

function publicBase(req: AuthedRequest): string {
  const configured = process.env.PUBLIC_APP_URL || process.env.APP_URL || process.env.APP_ORIGIN;
  if (configured) return configured.split(',')[0];
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0];
  return `${proto}://${req.get('host')}`;
}

const destinationSchema = z.object({
  label: z.string().trim().min(2).max(160).optional(),
  destinationType: z.enum(['store_directory', 'website', 'campaign', 'custom']).optional(),
  storeCode: z.string().trim().max(24).nullable().optional(),
  landingPage: z.string().trim().max(64).optional(),
  customUrl: z.string().trim().max(500).nullable().optional(),
  animationEnabled: z.boolean().optional(),
  socialEnabled: z.boolean().optional(),
  campaignId: z.coerce.number().int().positive().nullable().optional(),
});

const createSchema = z.object({
  label: z.string().trim().min(2).max(160),
  destinationType: z.enum(['store_directory', 'website', 'campaign', 'custom']),
  storeCode: z.string().trim().max(24).nullable().optional(),
  campaignName: z.string().trim().max(160).nullable().optional(),
  landingPage: z.string().trim().max(64).optional(),
  customUrl: z.string().trim().max(500).nullable().optional(),
  animationEnabled: z.boolean().optional(),
  socialEnabled: z.boolean().optional(),
});

/** Public scanner routes: no authentication and no employee or HR data. */
export const qrPublicRouter = Router();
qrPublicRouter.get(
  '/public/:code',
  rateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'qr-public' }),
  asyncHandler(async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await QrService.publicScan(String(req.params.code), clientIp(req), req.get('user-agent')));
  }),
);

qrPublicRouter.get(
  '/landing/:code',
  rateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'qr-landing' }),
  asyncHandler(async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await QrService.landing(
      String(req.params.code),
      clientIp(req),
      req.get('user-agent'),
      req.get('referer'),
    ));
  }),
);

export const qrRouter = Router();
qrRouter.use(authenticate);
qrRouter.use(requireAny('roles.manage', 'locations.manage', 'org.manage'));

qrRouter.get(
  '/',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await QrService.list(currentUser(req), {
      entityType: req.query.entityType ? String(req.query.entityType) : undefined,
      locationId: req.query.locationId ? Number(req.query.locationId) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      destinationType: req.query.destinationType ? String(req.query.destinationType) : undefined,
    }));
  }),
);

qrRouter.post('/sync', asyncHandler(async (req: AuthedRequest, res) => {
  const created = await QrService.syncCodes(currentUser(req));
  res.json({ ok: true, created });
}));

qrRouter.post(
  '/',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(createSchema, req.body);
    res.status(201).json(await QrService.create(currentUser(req), body, clientIp(req)));
  }),
);

qrRouter.get(
  '/analytics',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await QrService.analytics(currentUser(req), Number(req.query.days ?? 30)));
  }),
);

qrRouter.get(
  '/storefront',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await QrService.storefront(currentUser(req)));
  }),
);

qrRouter.put(
  '/storefront',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        social: z.object({
          instagram: z.string().max(500).optional(),
          facebook: z.string().max(500).optional(),
          youtube: z.string().max(500).optional(),
        }).optional(),
        brand: z.object({
          tagline: z.string().max(200).optional(),
          legacy: z.string().max(200).optional(),
          about: z.string().max(2000).optional(),
        }).optional(),
        stores: z.array(z.object({
          locationId: z.coerce.number().int().positive(),
          address: z.string().max(255).nullable().optional(),
          phone: z.string().max(32).nullable().optional(),
          email: z.string().max(160).nullable().optional(),
          hours: z.string().max(255).nullable().optional(),
          mapsUrl: z.string().max(500).nullable().optional(),
          tagline: z.string().max(200).nullable().optional(),
          description: z.string().max(2000).nullable().optional(),
          heroImageUrl: z.string().max(500).nullable().optional(),
        })).max(20).optional(),
      }),
      req.body,
    );
    res.json(await QrService.updateStorefront(currentUser(req), body, clientIp(req)));
  }),
);

qrRouter.post(
  '/:id/regenerate',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await QrService.regenerate(currentUser(req), intParam(req.params.id, 'id'), clientIp(req)));
  }),
);

qrRouter.patch(
  '/:id/destination',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(destinationSchema, req.body);
    res.json(await QrService.updateDestination(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

qrRouter.patch(
  '/:id/status',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ status: z.enum(['active', 'inactive', 'revoked']) }), req.body);
    res.json(await QrService.setStatus(currentUser(req), intParam(req.params.id, 'id'), body.status, clientIp(req)));
  }),
);

qrRouter.get(
  '/:id/image',
  asyncHandler(async (req: AuthedRequest, res) => {
    const format = String(req.query.format ?? 'png').toLowerCase();
    if (!['png', 'svg', 'pdf'].includes(format)) {
      res.status(400).json({ error: 'Use png, svg or pdf format.' });
      return;
    }
    const image = await QrService.image(currentUser(req), intParam(req.params.id, 'id'), format, publicBase(req));
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${image.filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(image.body);
  }),
);

qrRouter.get(
  '/history/all',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({ items: await QrService.scanHistory(currentUser(req), Number(req.query.limit ?? 100)) });
  }),
);
