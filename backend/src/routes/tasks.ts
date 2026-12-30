import { Router } from 'express';
import { z } from 'zod';
import { MAX_TASK_PHOTOS } from '../lib/billing.js';
import { ApiError, asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, requireAny } from '../middleware/auth.js';
import { TaskService } from '../services/TaskService.js';
import { TaskDayService } from '../services/TaskDayService.js';
import { addDays, today } from '../lib/dates.js';
import { ProjectService } from '../services/ProjectService.js';
import { DailyTaskService } from '../services/DailyTaskService.js';
import { assertCanGenerate } from '../services/TaskRuleService.js';
import { assertEmployeeAccess, requestedLocation, visibleEmployeeIds } from '../lib/scope.js';
import { query } from '../db/index.js';
import type { AuthedRequest } from '../middleware/auth.js';

export const tasksRouter = Router();
tasksRouter.use(authenticate);

tasksRouter.get(
  '/stats',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TaskService.stats(currentUser(req)));
  }),
);

const viewTasks = requireAny('tasks.view.own', 'tasks.view.team', 'tasks.view.all');
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'Choose a valid date.');

/** Everyone with tasks on a day, with how far they are. */
tasksRouter.get(
  '/people',
  viewTasks,
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const { day } = parseBody(z.object({ day: DAY.optional() }), { day: req.query.day });
    res.json(await TaskDayService.people(user, { day: day ?? today(), locationId: await requestedLocation(user, req.query.locationId) }));
  }),
);

/** The numbers written into the daily tasks, by date. */
const figureFilters = async (req: AuthedRequest) => {
  const user = currentUser(req);
  const q = parseBody(z.object({ from: DAY.optional(), to: DAY.optional(), employeeId: z.coerce.number().int().positive().optional() }), { from: req.query.from, to: req.query.to, employeeId: req.query.employeeId || undefined });
  const to = q.to ?? today();
  return { user, filters: { from: q.from ?? addDays(to, -6), to, employeeId: q.employeeId, locationId: await requestedLocation(user, req.query.locationId) } };
};
tasksRouter.get(
  '/figures',
  viewTasks,
  asyncHandler(async (req: AuthedRequest, res) => {
    const { user, filters } = await figureFilters(req);
    res.json(await TaskDayService.figures(user, filters));
  }),
);
tasksRouter.get(
  '/figures/export',
  viewTasks,
  asyncHandler(async (req: AuthedRequest, res) => {
    const { user, filters } = await figureFilters(req);
    const file = await TaskDayService.figuresExcel(user, filters);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.buffer);
  }),
);

tasksRouter.get(
  '/',
  requireAny('tasks.view.own', 'tasks.view.team', 'tasks.view.all'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const view = (req.query.view as 'mine' | 'allocated' | 'all' | undefined) ?? 'mine';

    const locationId = await requestedLocation(user, req.query.locationId);
    const result = await TaskService.list(user, {
      stage: req.query.stage ? String(req.query.stage) : undefined,
      locationId,
      sort: req.query.sort ? String(req.query.sort) : undefined,
      dir: req.query.dir === 'desc' ? 'desc' : 'asc',
      status: req.query.status ? String(req.query.status) : undefined,
      priority: req.query.priority ? String(req.query.priority) : undefined,
      timeSlot: req.query.timeSlot ? String(req.query.timeSlot) : undefined,
      assigneeId: req.query.assigneeId ? intParam(String(req.query.assigneeId), 'assigneeId') : undefined,
      departmentId: req.query.departmentId ? intParam(String(req.query.departmentId), 'departmentId') : undefined,
      projectId: req.query.projectId ? intParam(String(req.query.projectId), 'projectId') : undefined,
      search: req.query.search ? String(req.query.search) : undefined,
      dueFrom: req.query.dueFrom ? String(req.query.dueFrom) : undefined,
      dueTo: req.query.dueTo ? String(req.query.dueTo) : undefined,
      overdueOnly: req.query.overdue === 'true',
      day: req.query.day ? parseBody(DAY, req.query.day) : undefined,
      withPhotos: req.query.photos === 'true',
      view: (req.query.view as 'mine' | 'allocated' | 'all' | undefined) ?? undefined,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
    });
    res.json(result);
  }),
);

tasksRouter.post(
  '/',
  requireAny('tasks.create'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        timeSlot: z.enum(['morning', 'operations', 'evening', 'closing']).optional(),
        requiresEvidence: z.boolean().optional(),
        evidenceType: z.string().max(80).nullable().optional(),
        requiresMetric: z.boolean().optional(),
        metricLabel: z.string().max(120).nullable().optional(),
        metricUnit: z.string().max(40).nullable().optional(),
        title: z.string().min(3).max(200),
        description: z.string().max(8000).optional(),
        category: z.string().max(64).optional(),
        departmentId: z.number().int().positive().nullable().optional(),
        projectId: z.number().int().positive().nullable().optional(),
        priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        assigneeIds: z.array(z.number().int().positive()).min(1),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        dueTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional(),
        estimatedMinutes: z.number().int().min(0).max(100000).optional(),
        instructions: z.string().max(4000).optional(),
        remarks: z.string().max(2000).optional(),
        recurrence: z.enum(['none', 'daily', 'weekly', 'monthly']).optional(),
        recurrenceEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        subtasks: z.array(z.string().max(200)).optional(),
        attachmentIds: z.array(z.number().int().positive()).optional(),
        parentTaskId: z.number().int().positive().nullable().optional(),
      }),
      req.body,
    );
    const created = await TaskService.create(body, user, {
      ip: clientIp(req),
      userAgent: req.get('user-agent') ?? undefined,
    });
    res.status(201).json(created);
  }),
);

tasksRouter.post(
  '/daily/generate',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        employeeId: z.number().int().positive().optional(),
        force: z.boolean().optional(),
      }),
      req.body,
    );
    const targetEmployeeId = body.employeeId ?? user.id;
    if (targetEmployeeId !== user.id) {
      if (!user.permissions.includes('tasks.assign') && !user.permissions.includes('*')) throw ApiError.forbidden('You do not have permission to assign the daily tasks.');
      await assertEmployeeAccess(user, targetEmployeeId, 'tasks');
    }
    const result = await DailyTaskService.generateDailyTasksForEmployee(targetEmployeeId, user);
    res.json(result);
  }),
);

tasksRouter.post(
  '/daily/generate-store',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        locationId: z.number().int().positive().nullable().optional(),
        force: z.boolean().optional(),
      }),
      req.body,
    );
    const locationId = body.locationId ?? null;
    await assertCanGenerate(user, locationId);
    res.json(await DailyTaskService.generateDailyTasksForStore(locationId, user));
  }),
);

/** Who would get which tasks if they were created now. Changes nothing. */
tasksRouter.get(
  '/daily/preview',
  asyncHandler(async (req: AuthedRequest, res) => {
    const locationId = req.query.locationId && req.query.locationId !== 'all' ? intParam(String(req.query.locationId), 'locationId') : null;
    res.json(await DailyTaskService.previewForStores(currentUser(req), locationId));
  }),
);

tasksRouter.get(
  '/daily/dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const storeId = req.query.storeId ? intParam(String(req.query.storeId), 'storeId') : undefined;
    const data = await DailyTaskService.getOperationalDashboard(user, storeId);
    res.json(data);
  }),
);

tasksRouter.get(
  '/timeline',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const employeeId = req.query.employeeId ? intParam(String(req.query.employeeId), 'employeeId') : user.id;
    await assertEmployeeAccess(user, employeeId, 'tasks');
    const date = req.query.date ? String(req.query.date) : undefined;
    const checkpoints = await DailyTaskService.getTimelineCheckpoints(employeeId, date);
    res.json({ checkpoints });
  }),
);

tasksRouter.post(
  '/timeline',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        timeSlot: z.string().min(2).max(32),
        summary: z.string().min(3).max(4000),
        issues: z.string().max(2000).optional(),
        escalatedTo: z.number().int().positive().optional(),
      }),
      req.body,
    );
    await DailyTaskService.submitTimelineCheckpoint(user.id, body);
    res.json({ ok: true });
  }),
);

tasksRouter.get(
  '/performance',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const employeeId = req.query.employeeId ? intParam(String(req.query.employeeId), 'employeeId') : user.id;
    await assertEmployeeAccess(user, employeeId, 'tasks');
    const date = req.query.date ? String(req.query.date) : undefined;
    // No fallback numbers: if the score cannot be calculated the client shows the error instead of a fake score.
    res.json(await DailyTaskService.calculateDailyScore(employeeId, date));
  }),
);

tasksRouter.get(
  '/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    res.json(await TaskService.detail(id, currentUser(req)));
  }),
);

tasksRouter.post(
  '/:id/action',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        action: z.enum([
          'accept',
          'start',
          'hold',
          'resume',
          'progress',
          'submit',
          'correct',
          'approve',
          'request_changes',
          'reassign',
          'cancel',
          'reopen',
          'verify',
          'reject',
          'escalate',
          'set_status',
        ]),
        status: z.string().optional(),
        note: z.string().max(2000).optional(),
        progress: z.number().int().min(0).max(100).optional(),
        assigneeId: z.number().int().positive().optional(),
        completionNote: z.string().max(4000).optional(),
        evidenceFileId: z.number().int().positive().optional(),
        evidenceFileIds: z.array(z.number().int().positive()).max(MAX_TASK_PHOTOS).optional(),
        metricValue: z.number().optional(),
        metricUnavailable: z.boolean().optional(),
        rejectionReason: z.string().max(2000).optional(),
      }),
      req.body,
    );
    await TaskService.applyAction(id, body.action, user, body, {
      ip: clientIp(req),
      userAgent: req.get('user-agent') ?? undefined,
    });
    const detail = await TaskService.detail(id, user);
    if (detail.projectId) await ProjectService.recalculateProgress(detail.projectId);
    res.json(detail);
  }),
);

tasksRouter.post(
  '/:id/comments',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    const body = parseBody(z.object({ body: z.string().min(1).max(4000) }), req.body);
    await TaskService.addComment(id, currentUser(req), body.body);
    res.status(201).json({ ok: true });
  }),
);

tasksRouter.post(
  '/:id/subtasks',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    const body = parseBody(z.object({ title: z.string().min(2).max(200) }), req.body);
    await TaskService.addSubtask(id, currentUser(req), body.title);
    res.status(201).json({ ok: true });
  }),
);

tasksRouter.patch(
  '/:id/subtasks/:subtaskId',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    const subtaskId = intParam(req.params.subtaskId, 'subtaskId');
    await TaskService.toggleSubtask(id, subtaskId, currentUser(req));
    res.json({ ok: true });
  }),
);

tasksRouter.post(
  '/:id/time-logs',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    const body = parseBody(z.object({ minutes: z.number().int().min(1).max(1440), note: z.string().max(255).optional() }), req.body);
    await TaskService.logTime(id, currentUser(req), body.minutes, body.note);
    res.status(201).json({ ok: true });
  }),
);

tasksRouter.get(
  '/meta/assignable',
  requireAny('tasks.assign'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const ids = await visibleEmployeeIds(user, 'tasks');
    if (ids === null) {
      const rows = await query<{ id: number; full_name: string; designation_title: string | null; manager_id: number | null }>(
        `SELECT e.id, e.full_name, dg.title AS designation_title, e.manager_id FROM employees e
         LEFT JOIN designations dg ON dg.id = e.designation_id
         WHERE e.status = 'active' AND e.role_id NOT IN (SELECT id FROM roles WHERE slug = 'super_admin')
         ORDER BY e.full_name`,
      );
      res.json({ employees: rows });
      return;
    }
    const rows = await query<{ id: number; full_name: string; designation_title: string | null; manager_id: number | null }>(
      `SELECT e.id, e.full_name, dg.title AS designation_title, e.manager_id FROM employees e
       LEFT JOIN designations dg ON dg.id = e.designation_id
       WHERE e.status = 'active' AND e.role_id NOT IN (SELECT id FROM roles WHERE slug = 'super_admin')
         AND e.id IN (${ids.map(() => '?').join(',') || '0'})
       ORDER BY e.full_name`,
      ids,
    );
    res.json({ employees: rows });
  }),
);

tasksRouter.put(
  '/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        title: z.string().min(2).max(200).optional(),
        description: z.string().max(8000).optional(),
        priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        category: z.string().max(64).optional(),
        timeSlot: z.string().max(64).optional(),
        dueDate: z.string().optional(),
        proofRequired: z.boolean().optional(),
        status: z.string().max(32).optional(),
        assigneeIds: z.array(z.number().int().positive()).optional(),
      }),
      req.body,
    );
    const updated = await TaskService.update(id, user, body, {
      ip: clientIp(req),
      userAgent: req.get('user-agent') ?? undefined,
    });
    res.json(updated);
  }),
);

tasksRouter.post(
  '/purge-all',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const result = await TaskService.purgeAllTasks(user, {
      ip: clientIp(req),
      userAgent: req.get('user-agent') ?? undefined,
    });
    res.json(result);
  }),
);

tasksRouter.delete(
  '/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const id = intParam(req.params.id);
    const user = currentUser(req);
    const result = await TaskService.delete(id, user, {
      ip: clientIp(req),
      userAgent: req.get('user-agent') ?? undefined,
    });
    res.json(result);
  }),
);

