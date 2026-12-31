import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { DepartmentStockService } from '../services/DepartmentStockService.js';
import { StockTransferService, TRANSFER_STATUSES } from '../services/StockTransferService.js';

export const departmentStockRouter = Router();
departmentStockRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

departmentStockRouter.get(
  '/dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await DepartmentStockService.getDashboard(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        sectionId: optInt(req.query.sectionId),
      }),
    );
  }),
);

departmentStockRouter.get(
  '/daily',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      records: await DepartmentStockService.listDaily(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        sectionId: optInt(req.query.sectionId),
        verificationStatus: typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : undefined,
      }),
    });
  }),
);

departmentStockRouter.post(
  '/opening',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        stockDate: isoDate,
        locationId: z.coerce.number().int().positive(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        unit: z.string().trim().min(1).max(24).optional(),
        openingQuantity: z.coerce.number().min(0),
        prevClosingBalance: z.coerce.number().min(0).optional(),
        remarks: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentStockService.recordOpening(currentUser(req), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/inward',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        stockDate: isoDate,
        locationId: z.coerce.number().int().positive(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        unit: z.string().trim().min(1).max(24).optional(),
        itemsReceived: z.coerce.number().min(0),
        cartonsReceived: z.coerce.number().int().min(0),
        supplierName: z.string().trim().min(2).max(160),
        referenceNo: z.string().trim().min(2).max(80),
        receivedByEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        evidenceUrl: z.string().max(500).nullable().optional(),
        remarks: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentStockService.recordInward(currentUser(req), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/opened',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        stockDate: isoDate,
        locationId: z.coerce.number().int().positive(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        unit: z.string().trim().min(1).max(24).optional(),
        cartonsOpened: z.coerce.number().int().min(0).optional(),
        itemsTakenOut: z.coerce.number().min(0).optional(),
        referenceNo: z.string().trim().min(2, 'Enter the invoice number.').max(80).nullable().optional(),
        responsibleEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        remarks: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentStockService.recordOpened(currentUser(req), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/outward',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        stockDate: isoDate,
        locationId: z.coerce.number().int().positive(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        unit: z.string().trim().min(1).max(24).optional(),
        quantity: z.coerce.number().positive(),
        destinationDepartmentId: z.coerce.number().int().positive().nullable().optional(),
        destinationName: z.string().max(160).nullable().optional(),
        referenceNo: z.string().trim().min(2).max(80),
        authorizedEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        remarks: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentStockService.recordOutward(currentUser(req), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/damaged',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        stockDate: isoDate,
        locationId: z.coerce.number().int().positive(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        unit: z.string().trim().min(1).max(24).optional(),
        quantity: z.coerce.number().positive(),
        damageReason: z.string().trim().min(2).max(255),
        evidenceUrl: z.string().max(500).nullable().optional(),
        reportedByEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        remarks: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentStockService.recordDamaged(currentUser(req), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/correction',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        dailyId: z.coerce.number().int().positive(),
        field: z.enum(['opening', 'inward', 'outward', 'damaged', 'cartons_opened']),
        newValue: z.coerce.number().min(0),
        reason: z.string().trim().min(3).max(255),
      }),
      req.body,
    );
    res.json(await DepartmentStockService.recordCorrection(currentUser(req), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/daily/:id/verify',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        status: z.enum(['verified', 'rejected']),
        note: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.json(await DepartmentStockService.verifyDaily(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

departmentStockRouter.get(
  '/transactions',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      transactions: await DepartmentStockService.listTransactions(currentUser(req), {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        sectionId: optInt(req.query.sectionId),
        txType: typeof req.query.txType === 'string' && req.query.txType ? req.query.txType : undefined,
      }),
    });
  }),
);

departmentStockRouter.get(
  '/reports',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await DepartmentStockService.getReports(currentUser(req), {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
      }),
    );
  }),
);

departmentStockRouter.get(
  '/export/excel',
  asyncHandler(async (req: AuthedRequest, res) => {
    const buf = await DepartmentStockService.exportExcel(currentUser(req), {
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      locationId: optInt(req.query.locationId),
      departmentId: optInt(req.query.departmentId),
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="department-stock-report.xlsx"');
    res.send(buf);
  }),
);

departmentStockRouter.get(
  '/export/pdf',
  asyncHandler(async (req: AuthedRequest, res) => {
    const buf = await DepartmentStockService.exportPdf(currentUser(req), {
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      locationId: optInt(req.query.locationId),
      departmentId: optInt(req.query.departmentId),
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="department-stock-report.pdf"');
    res.send(buf);
  }),
);

// ------------------------------------------------------------------ Parcels between stores and departments
const id = z.coerce.number().int().positive();
const place = z.object({ locationId: id, departmentId: id, sectionId: id.nullable().optional() });
const pieces = z.number().max(9_999_999.99, 'Too many pieces.').refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-4, 'Use at most 2 decimals.');
const optionalDate = z.preprocess((v) => v || undefined, isoDate.optional());
const optionalId = z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), id.optional());

departmentStockRouter.get(
  '/transfers/destinations',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StockTransferService.destinations(currentUser(req)));
  }),
);

departmentStockRouter.get(
  '/transfers/summary',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StockTransferService.summary(currentUser(req), parseBody(z.object({ from: optionalDate, to: optionalDate }), req.query)));
  }),
);

departmentStockRouter.get(
  '/transfers',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { includeOpen, ...filters } = parseBody(
      z.object({
        from: optionalDate,
        to: optionalDate,
        fromLocationId: optionalId,
        toLocationId: optionalId,
        status: z.preprocess((v) => v || undefined, z.enum(TRANSFER_STATUSES).optional()),
        direction: z.preprocess((v) => v || undefined, z.enum(['in', 'out']).optional()),
        includeOpen: z.string().optional(),
      }),
      req.query,
    );
    res.json({ transfers: await StockTransferService.list(currentUser(req), { ...filters, includeOpen: includeOpen === 'true' }) });
  }),
);

departmentStockRouter.post(
  '/transfers',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        from: place,
        to: place,
        invoiceNo: z.string().trim().min(2, 'Enter the invoice number.').max(80).nullable().optional(),
        parcels: z.number({ error: 'Enter the number of parcels.' }).int('Enter whole parcels.').min(0).max(100_000).optional(),
        pieces: pieces.positive('Enter the number of pieces.'),
        unit: z.string().trim().min(1).max(24).optional(),
        lrNumber: z.string().trim().max(80).nullable().optional(),
        remarks: z.string().trim().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await StockTransferService.send(currentUser(req), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/transfers/:id/receive',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        parcels: z.number({ error: 'Enter the parcels received.' }).int('Enter whole parcels.').min(0),
        goodPieces: pieces.min(0),
        damagedPieces: pieces.min(0),
        sectionId: id.nullable().optional(),
        note: z.string().trim().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.json(await StockTransferService.receive(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

departmentStockRouter.post(
  '/transfers/:id/cancel',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { reason } = parseBody(z.object({ reason: z.string().trim().min(3, 'Write why you are cancelling.').max(255) }), req.body);
    res.json(await StockTransferService.cancel(currentUser(req), intParam(req.params.id), reason, clientIp(req)));
  }),
);
