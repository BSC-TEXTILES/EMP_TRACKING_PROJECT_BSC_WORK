import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { WhatsAppEodService } from '../services/WhatsAppEodService.js';

export const whatsappEodRouter = Router();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

// Secure token-gated PDF endpoint for WhatsApp Cloud API document fetch
whatsappEodRouter.get(
  '/secure-pdf/:token',
  asyncHandler(async (req, res) => {
    const buf = await WhatsAppEodService.getSecurePdf(String(req.params.token));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="bsc-eod-report.pdf"');
    res.send(buf);
  }),
);

whatsappEodRouter.use(authenticate);

whatsappEodRouter.get(
  '/recipients',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      recipients: await WhatsAppEodService.listRecipients(currentUser(req), {
        locationId: optInt(req.query.locationId),
      }),
    });
  }),
);

whatsappEodRouter.post(
  '/recipients',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive().nullable().optional(),
        roleType: z.enum(['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'senior_management', 'authorized_contact']),
        employeeId: z.coerce.number().int().positive().nullable().optional(),
        recipientName: z.string().trim().min(2).max(120),
        phoneNumber: z.string().trim().min(10).max(24),
      }),
      req.body,
    );
    res.status(201).json(await WhatsAppEodService.addRecipient(currentUser(req), body, clientIp(req)));
  }),
);

whatsappEodRouter.delete(
  '/recipients/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await WhatsAppEodService.removeRecipient(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

whatsappEodRouter.post(
  '/share/consolidated',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        businessDate: isoDate.optional(),
        locationId: z.coerce.number().int().positive(),
        shareMode: z.enum(['pdf_and_summary', 'summary_only']).default('pdf_and_summary'),
        recipientIds: z.array(z.coerce.number().int().positive()).optional(),
        forceResend: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await WhatsAppEodService.shareConsolidated(currentUser(req), body, clientIp(req)));
  }),
);

whatsappEodRouter.post(
  '/share/department',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        eodId: z.coerce.number().int().positive(),
        shareMode: z.enum(['pdf_and_summary', 'summary_only']).default('pdf_and_summary'),
        recipientIds: z.array(z.coerce.number().int().positive()).optional(),
        forceResend: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await WhatsAppEodService.shareDepartment(currentUser(req), body, clientIp(req)));
  }),
);

whatsappEodRouter.get(
  '/deliveries',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      deliveries: await WhatsAppEodService.listDeliveries(currentUser(req), {
        locationId: optInt(req.query.locationId),
        businessDate: typeof req.query.businessDate === 'string' && req.query.businessDate ? req.query.businessDate : undefined,
      }),
    });
  }),
);

whatsappEodRouter.post(
  '/deliveries/:id/retry',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await WhatsAppEodService.retryDelivery(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);
