import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { DepartmentIssueQueryService } from '../services/DepartmentIssueQueryService.js';

export const departmentIssuesRouter = Router();
departmentIssuesRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

// Issues
departmentIssuesRouter.get(
  '/issues',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      issues: await DepartmentIssueQueryService.listIssues(currentUser(req), {
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
        category: typeof req.query.category === 'string' && req.query.category ? req.query.category : undefined,
      }),
    });
  }),
);

departmentIssuesRouter.post(
  '/issues',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        title: z.string().trim().min(2).max(200),
        description: z.string().trim().min(2).max(2000),
        category: z.enum(['Stock', 'Employee', 'Maintenance', 'Customer', 'Billing', 'Infrastructure', 'Operations', 'Safety', 'Other']),
        locationId: z.coerce.number().int().positive(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        priority: z.enum(['low', 'medium', 'high', 'critical']),
        assignedTo: z.coerce.number().int().positive().nullable().optional(),
        expectedResolutionDate: isoDate.nullable().optional(),
        attachmentUrl: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentIssueQueryService.createIssue(currentUser(req), body, clientIp(req)));
  }),
);

departmentIssuesRouter.patch(
  '/issues/:id/status',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        status: z.enum(['open', 'acknowledged', 'in_progress', 'resolved', 'closed', 'reopened']),
        assignedTo: z.coerce.number().int().positive().nullable().optional(),
        resolution: z.string().max(1000).nullable().optional(),
      }),
      req.body,
    );
    res.json(await DepartmentIssueQueryService.updateIssueStatus(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

// Queries
departmentIssuesRouter.get(
  '/queries',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      queries: await DepartmentIssueQueryService.listQueries(currentUser(req), {
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
      }),
    });
  }),
);

departmentIssuesRouter.post(
  '/queries',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        targetRole: z.enum([
          'section_supervisor',
          'department_head',
          'floor_operations_manager',
          'assistant_store_manager',
          'store_manager',
        ]),
        subject: z.string().trim().min(2).max(200),
        question: z.string().trim().min(2).max(2000),
        attachmentUrl: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentIssueQueryService.createQuery(currentUser(req), body, clientIp(req)));
  }),
);

departmentIssuesRouter.get(
  '/queries/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await DepartmentIssueQueryService.getQueryDetail(currentUser(req), intParam(req.params.id)));
  }),
);

departmentIssuesRouter.post(
  '/queries/:id/reply',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        message: z.string().trim().min(1).max(2000),
        attachmentUrl: z.string().max(500).nullable().optional(),
        status: z.enum(['open', 'answered', 'closed']).optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentIssueQueryService.replyQuery(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

// Dashboard & EOD
departmentIssuesRouter.get(
  '/dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await DepartmentIssueQueryService.getDashboardAndEod(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
      }),
    );
  }),
);
