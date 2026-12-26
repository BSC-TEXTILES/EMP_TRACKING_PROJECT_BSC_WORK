import { Router } from 'express';
import { z } from 'zod';
import { today } from '../lib/dates.js';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { DepartmentEodService } from '../services/DepartmentEodService.js';

export const departmentEodRouter = Router();
departmentEodRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

departmentEodRouter.get(
  '/collect',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    if (!q.locationId || !q.departmentId) {
      res.status(400).json({ error: 'locationId and departmentId are required.' });
      return;
    }
    res.json(
      await DepartmentEodService.collectData(currentUser(req), {
        businessDate: q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : today(),
        locationId: Number(q.locationId),
        departmentId: Number(q.departmentId),
        sectionId: optInt(q.sectionId) ?? null,
      }),
    );
  }),
);

departmentEodRouter.post(
  '/generate',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        businessDate: isoDate,
        locationId: z.coerce.number().int().positive(),
        departmentId: z.coerce.number().int().positive(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        supervisorRemarks: z.string().max(2000).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentEodService.generateDraft(currentUser(req), body, clientIp(req)));
  }),
);

departmentEodRouter.post(
  '/:id/submit',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        supervisorRemarks: z.string().trim().min(2).max(2000),
        exceptionReason: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.json(await DepartmentEodService.submitEod(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

departmentEodRouter.post(
  '/:id/review',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        status: z.enum(['under_review', 'approved', 'rejected', 'revision_requested']),
        note: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.json(await DepartmentEodService.reviewEod(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

departmentEodRouter.get(
  '/history',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      reports: await DepartmentEodService.listHistory(currentUser(req), {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        supervisorId: optInt(req.query.supervisorId),
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
      }),
    });
  }),
);

departmentEodRouter.get(
  '/:id/pdf',
  asyncHandler(async (req: AuthedRequest, res) => {
    const buf = await DepartmentEodService.exportPdf(currentUser(req), intParam(req.params.id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="bsc-eod-report-${req.params.id}.pdf"`);
    res.send(buf);
  }),
);
