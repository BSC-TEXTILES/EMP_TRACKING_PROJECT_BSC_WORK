import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { BillingService, resolveDateRange } from '../services/BillingService.js';

export const billingRouter = Router();
billingRouter.use(authenticate);

const lineItemSchema = z.object({
  description: z.string().trim().min(1).max(255),
  quantity: z.coerce.number().positive(),
  unitPrice: z.coerce.number().min(0),
  discountAmount: z.coerce.number().min(0).optional(),
  taxRate: z.coerce.number().min(0).max(100).optional(),
});

const attachmentSchema = z.object({
  fileId: z.coerce.number().int().positive(),
  paymentId: z.coerce.number().int().positive().nullable().optional(),
  attachmentType: z
    .enum([
      'bill_image',
      'scanned_invoice',
      'payment_receipt',
      'upi_screenshot',
      'bank_proof',
      'cheque_image',
      'document',
    ])
    .optional(),
  caption: z.string().max(255).optional(),
});

const paymentMethodEnum = z.enum(['cash', 'upi', 'card', 'bank_transfer', 'cheque', 'other']);

function parseListQuery(q: Record<string, unknown>) {
  // The same period as the totals above the list.
  const period = resolveDateRange(q.preset ? String(q.preset) : undefined);
  return {
    departmentId: q.departmentId ? Number(q.departmentId) : undefined,
    mode: q.mode === 'pending' ? ('pending' as const) : ('all' as const),
    locationId: q.locationId ? Number(q.locationId) : undefined,
    status: q.status ? String(q.status) : undefined,
    search: q.search ? String(q.search) : undefined,
    employeeId: q.employeeId ? Number(q.employeeId) : undefined,
    dateFrom: q.dateFrom ? String(q.dateFrom) : period.dateFrom,
    dateTo: q.dateTo ? String(q.dateTo) : period.dateTo,
    dueFrom: q.dueFrom ? String(q.dueFrom) : undefined,
    dueTo: q.dueTo ? String(q.dueTo) : undefined,
    dueOnly: q.dueOnly ? String(q.dueOnly) : undefined,
    minOutstanding: q.minOutstanding !== undefined && q.minOutstanding !== '' ? Number(q.minOutstanding) : undefined,
    maxOutstanding: q.maxOutstanding !== undefined && q.maxOutstanding !== '' ? Number(q.maxOutstanding) : undefined,
    sortBy: q.sortBy ? String(q.sortBy) : undefined,
    sortDir: q.sortDir ? String(q.sortDir) : undefined,
    page: q.page ? Number(q.page) : 1,
    pageSize: q.pageSize ? Number(q.pageSize) : 25,
  };
}

billingRouter.get(
  '/options',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await BillingService.getOptions(currentUser(req)));
  }),
);

billingRouter.get(
  '/sections',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await BillingService.getSections(currentUser(req), {
        locationId: req.query.locationId ? Number(req.query.locationId) : undefined,
        preset: req.query.preset ? String(req.query.preset) : undefined,
        from: req.query.from ? String(req.query.from) : undefined,
        to: req.query.to ? String(req.query.to) : undefined,
      }),
    );
  }),
);

billingRouter.get(
  '/dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await BillingService.getDashboard(currentUser(req), {
        locationId: req.query.locationId ? Number(req.query.locationId) : undefined,
        departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
        preset: req.query.preset ? String(req.query.preset) : undefined,
        from: req.query.from ? String(req.query.from) : undefined,
        to: req.query.to ? String(req.query.to) : undefined,
      }),
    );
  }),
);

billingRouter.get(
  '/bills',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await BillingService.listBills(currentUser(req), parseListQuery(req.query as Record<string, unknown>)));
  }),
);

billingRouter.get(
  '/bills/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await BillingService.getBillById(currentUser(req), intParam(req.params.id, 'id')));
  }),
);

billingRouter.post(
  '/bills',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        billNumber: z.string().trim().max(64).optional(),
        customerName: z.string().trim().min(1).max(160),
        customerPhone: z.string().trim().max(30).nullable().optional(),
        customerDetails: z.string().trim().max(500).nullable().optional(),
        billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        locationId: z.coerce.number().int().positive(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        employeeId: z.coerce.number().int().positive().nullable().optional(),
        discountAmount: z.coerce.number().min(0).optional(),
        taxRate: z.coerce.number().min(0).max(100).optional(),
        initialPaidAmount: z.coerce.number().min(0).optional(),
        initialPaymentMethod: paymentMethodEnum.optional(),
        initialPaymentReference: z.string().trim().max(120).nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
        lineItems: z.array(lineItemSchema).min(1).max(100),
        attachments: z.array(attachmentSchema).max(20).optional(),
      }),
      req.body,
    );
    res.status(201).json(await BillingService.createBill(currentUser(req), body, clientIp(req)));
  }),
);

billingRouter.put(
  '/bills/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        customerName: z.string().trim().min(1).max(160),
        customerPhone: z.string().trim().max(30).nullable().optional(),
        customerDetails: z.string().trim().max(500).nullable().optional(),
        billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        locationId: z.coerce.number().int().positive(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        employeeId: z.coerce.number().int().positive().nullable().optional(),
        discountAmount: z.coerce.number().min(0).optional(),
        taxRate: z.coerce.number().min(0).max(100).optional(),
        notes: z.string().max(2000).nullable().optional(),
        lineItems: z.array(lineItemSchema).min(1).max(100),
      }),
      req.body,
    );
    res.json(await BillingService.updateBill(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

billingRouter.post(
  '/bills/:id/payments',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        amount: z.coerce.number().positive(),
        paymentDate: z.string().optional(),
        paymentMethod: paymentMethodEnum,
        referenceNumber: z.string().trim().max(120).nullable().optional(),
        remarks: z.string().max(1000).nullable().optional(),
        idempotencyKey: z.string().max(80).nullable().optional(),
        attachments: z.array(attachmentSchema).max(10).optional(),
      }),
      req.body,
    );
    res.status(201).json(await BillingService.recordPayment(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

billingRouter.post(
  '/payments/:paymentId/verify',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        status: z.enum(['verified', 'reversed']),
        note: z.string().max(500).optional(),
      }),
      req.body,
    );
    res.json(
      await BillingService.verifyPayment(
        currentUser(req),
        intParam(req.params.paymentId, 'paymentId'),
        body.status,
        body.note,
        clientIp(req),
      ),
    );
  }),
);

billingRouter.post(
  '/bills/:id/cancel',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(2).max(500) }), req.body);
    res.json(await BillingService.cancelBill(currentUser(req), intParam(req.params.id, 'id'), body.reason, clientIp(req)));
  }),
);

billingRouter.post(
  '/bills/:id/refund',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(2).max(500) }), req.body);
    res.json(await BillingService.refundBill(currentUser(req), intParam(req.params.id, 'id'), body.reason, clientIp(req)));
  }),
);

billingRouter.post(
  '/bills/:id/attachments',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ attachments: z.array(attachmentSchema).min(1).max(20) }), req.body);
    res.status(201).json(
      await BillingService.addAttachments(currentUser(req), intParam(req.params.id, 'id'), body.attachments, clientIp(req)),
    );
  }),
);

billingRouter.delete(
  '/attachments/:attachmentId',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await BillingService.deleteAttachment(currentUser(req), intParam(req.params.attachmentId, 'attachmentId'), clientIp(req)));
  }),
);

billingRouter.get(
  '/reports',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await BillingService.getReports(currentUser(req), {
        locationId: req.query.locationId ? Number(req.query.locationId) : undefined,
        departmentId: req.query.departmentId ? Number(req.query.departmentId) : undefined,
        ...resolveDateRange(
          req.query.preset ? String(req.query.preset) : undefined,
          req.query.dateFrom ? String(req.query.dateFrom) : undefined,
          req.query.dateTo ? String(req.query.dateTo) : undefined,
        ),
      }),
    );
  }),
);

billingRouter.get(
  '/export',
  asyncHandler(async (req: AuthedRequest, res) => {
    const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
    const result = await BillingService.exportBills(
      currentUser(req),
      format,
      parseListQuery(req.query as Record<string, unknown>),
    );
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.buffer);
  }),
);
