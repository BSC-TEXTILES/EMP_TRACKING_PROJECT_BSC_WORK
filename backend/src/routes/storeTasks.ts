import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { StoreTaskService } from '../services/StoreTaskService.js';

export const storeTasksRouter = Router();
storeTasksRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

storeTasksRouter.post(
  '/assign',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        targetType: z.enum([
          'employee',
          'department',
          'section_supervisors',
          'department_heads',
          'floor_supervisors',
          'operational_managers',
        ]),
        assigneeIds: z.array(z.coerce.number().int().positive()).optional(),
        title: z.string().trim().min(2).max(200),
        description: z.string().max(2000).nullable().optional(),
        locationId: z.coerce.number().int().positive(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        assignedDate: isoDate.optional(),
        startDate: isoDate.optional(),
        dueDate: isoDate,
        dueTime: z.string().max(16).nullable().optional(),
        remarks: z.string().max(500).nullable().optional(),
        photoEvidenceUrl: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreTaskService.assignTask(currentUser(req), body, clientIp(req)));
  }),
);

storeTasksRouter.get(
  '/list',
  asyncHandler(async (req: AuthedRequest, res) => {
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : undefined);
    res.json(
      await StoreTaskService.listTasks(currentUser(req), {
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        designation: text(req.query.designation),
        person: text(req.query.person),
        status: text(req.query.status),
        date: text(req.query.date),
        page: optInt(req.query.page),
        pageSize: optInt(req.query.pageSize),
      }),
    );
  }),
);

/** Designations people actually hold, for the filter and the assign form. */
storeTasksRouter.get(
  '/designations',
  asyncHandler(async (_req: AuthedRequest, res) => {
    res.json({ designations: await StoreTaskService.designations() });
  }),
);

storeTasksRouter.get(
  '/eod-summary',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await StoreTaskService.getEodSummary(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
      }),
    );
  }),
);

storeTasksRouter.post(
  '/check-deadlines',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreTaskService.checkDeadlinesAndNotify(currentUser(req)));
  }),
);

storeTasksRouter.get(
  '/:id/history',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreTaskService.getHistory(currentUser(req), intParam(req.params.id)));
  }),
);

storeTasksRouter.post(
  '/:id/update',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        status: z.enum(['acknowledged', 'in_progress', 'pending', 'completed']).optional(),
        progress: z.coerce.number().int().min(0).max(100).optional(),
        remarks: z.string().max(500).nullable().optional(),
        photoEvidenceUrl: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.json(await StoreTaskService.updateMyTask(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

storeTasksRouter.post(
  '/:id/extension',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        requestedDueDate: isoDate,
        requestedDueTime: z.string().max(16).nullable().optional(),
        reason: z.string().trim().min(3).max(500),
      }),
      req.body,
    );
    res.status(201).json(await StoreTaskService.requestExtension(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

storeTasksRouter.post(
  '/extensions/:extId/review',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        approve: z.boolean(),
        note: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.json(await StoreTaskService.reviewExtension(currentUser(req), intParam(req.params.extId), body, clientIp(req)));
  }),
);

storeTasksRouter.post(
  '/:id/verify',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        action: z.enum(['verify', 'reopen', 'cancel']),
        note: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.json(await StoreTaskService.verifyOrCancelTask(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);
