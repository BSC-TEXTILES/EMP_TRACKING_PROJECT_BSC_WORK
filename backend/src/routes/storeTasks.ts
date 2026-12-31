import { Router } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { HeadTaskService } from '../services/HeadTaskService.js';
import { StoreTaskService } from '../services/StoreTaskService.js';
import { TaskCleanupService } from '../services/TaskCleanupService.js';
import { TaskRuleService } from '../services/TaskRuleService.js';

export const storeTasksRouter = Router();
storeTasksRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

const id = z.coerce.number().int().positive();
const target = z.object({
  targetType: z.enum([
    'employee',
    'department',
    'section_supervisors',
    'department_heads',
    'floor_supervisors',
    'operational_managers',
    'designation',
  ]),
  assigneeIds: z.array(id).max(500).optional(),
  locationId: id,
  departmentId: id.nullable().optional(),
  departmentIds: z.array(id).max(100).optional(),
  designation: z.string().trim().max(120).nullable().optional(),
  sectionId: id.nullable().optional(),
  floorId: id.nullable().optional(),
});

/** Who would receive the task, before it is saved. */
storeTasksRouter.post(
  '/recipients',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreTaskService.previewRecipients(currentUser(req), parseBody(target, req.body)));
  }),
);

// ---------------------------------------------------------------- Who does what
const storeOrAll = z.coerce.number().int().positive().nullable();
const setTask = {
  title: z.string().trim().min(3).max(200),
  description: z.string().max(2000).nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']),
  timeSlot: z.enum(['morning', 'operations', 'evening', 'closing']),
  requiresEvidence: z.boolean().optional(),
  requiresMetric: z.boolean().optional(),
  metricLabel: z.string().max(64).nullable().optional(),
  metricUnit: z.string().max(24).nullable().optional(),
};

storeTasksRouter.get(
  '/who-does-what',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TaskRuleService.whoDoesWhat(currentUser(req), intParam(String(req.query.locationId ?? ''), 'locationId')));
  }),
);

storeTasksRouter.put(
  '/rules/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: storeOrAll,
        departmentName: z.string().trim().min(1).max(160).optional(),
        designations: z.array(z.string().trim().min(1).max(100)).max(8).optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await TaskRuleService.saveRule(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

storeTasksRouter.post(
  '/set-tasks',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: storeOrAll,
        taskSet: z.string().trim().min(1).max(100).optional(),
        departmentName: z.string().trim().min(1).max(160).optional(),
        recipient: z.enum(['head', 'staff']).optional(),
        ...setTask,
      }),
      req.body,
    );
    res.status(201).json(await TaskRuleService.addTask(currentUser(req), body, clientIp(req)));
  }),
);

storeTasksRouter.put(
  '/set-tasks/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ ...setTask, isActive: z.boolean() }).partial().extend({ locationId: storeOrAll }), req.body);
    res.json(await TaskRuleService.saveTask(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

// ---------------------------------------------------------------- Heads: my day, my team, a changed head
storeTasksRouter.get(
  '/my-day',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { date } = parseBody(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional() }), req.query);
    res.json(await HeadTaskService.myDay(currentUser(req), date));
  }),
);

storeTasksRouter.get(
  '/team-progress',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await HeadTaskService.teamProgress(currentUser(req)));
  }),
);

storeTasksRouter.post(
  '/team-tasks/:id/done',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await HeadTaskService.finishForStaff(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

storeTasksRouter.get(
  '/old-head-tasks',
  asyncHandler(async (req: AuthedRequest, res) => {
    const state = await HeadTaskService.leftWithOldHead(currentUser(req), intParam(String(req.query.locationId ?? ''), 'locationId'), intParam(String(req.query.departmentId ?? ''), 'departmentId'));
    res.json({ heads: state.heads, from: state.from.map((p) => ({ id: p.id, name: p.name, count: p.taskIds.length })) });
  }),
);

storeTasksRouter.post(
  '/old-head-tasks/move',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ locationId: id, departmentId: id, fromEmployeeId: id, toEmployeeId: id }), req.body);
    if (body.fromEmployeeId === body.toEmployeeId) throw ApiError.badRequest('Choose two different people.');
    res.json(await HeadTaskService.moveToNewHead(currentUser(req), body, clientIp(req)));
  }),
);

// ---------------------------------------------------------------- Clean up wrong tasks (administrators only; never runs by itself)
const cleanupKind = z.enum(['wrong', 'misdated']);

storeTasksRouter.get(
  '/cleanup',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TaskCleanupService.preview(currentUser(req)));
  }),
);

storeTasksRouter.get(
  '/cleanup/export',
  asyncHandler(async (req: AuthedRequest, res) => {
    const kind = parseBody(cleanupKind, req.query.kind);
    const csv = await TaskCleanupService.csv(currentUser(req), kind);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${kind === 'wrong' ? 'wrong-tasks' : 'tasks-with-wrong-date'}.csv"`);
    res.send(csv);
  }),
);

storeTasksRouter.post(
  '/cleanup/archive',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ kind: cleanupKind, expected: z.number().int().min(1), employeeIds: z.array(id).min(1).max(5000).optional() }), req.body);
    res.json(await TaskCleanupService.archive(currentUser(req), body, clientIp(req)));
  }),
);

storeTasksRouter.post(
  '/assign',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      target.extend({
        title: z.string().trim().min(2).max(200),
        description: z.string().max(2000).nullable().optional(),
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
