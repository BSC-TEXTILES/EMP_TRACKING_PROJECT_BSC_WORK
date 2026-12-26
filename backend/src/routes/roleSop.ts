import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { SOP_TARGET_TYPES } from '../lib/sopAudience.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { RoleSopService } from '../services/RoleSopService.js';

export const roleSopRouter = Router();
roleSopRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

const audienceShape = {
  audience: z.enum(['everyone', 'targeted'], { message: 'Choose who should do this SOP' }),
  targets: z.array(z.object({ type: z.enum(SOP_TARGET_TYPES), id: z.coerce.number().int().positive() })).max(1000).optional(),
};

// Templates
roleSopRouter.get(
  '/options',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await RoleSopService.audienceOptions(currentUser(req)));
  }),
);

/** "This SOP will go to N people", asked before saving. */
roleSopRouter.post(
  '/preview',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await RoleSopService.previewAudience(currentUser(req), parseBody(z.object(audienceShape), req.body)));
  }),
);

roleSopRouter.get(
  '/templates',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      templates: await RoleSopService.listTemplates(currentUser(req), {
        locationId: optInt(req.query.locationId),
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        sectionId: optInt(req.query.sectionId),
        roleId: optInt(req.query.roleId),
        category: typeof req.query.category === 'string' && req.query.category ? req.query.category : undefined,
        shift: typeof req.query.shift === 'string' ? req.query.shift : undefined,
        includeInactive: req.query.includeInactive === 'true',
      }),
    });
  }),
);

roleSopRouter.post(
  '/templates',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        code: z.string().trim().max(64).optional(),
        title: z.string().trim().min(2).max(200),
        description: z.string().max(500).nullable().optional(),
        category: z.string().trim().min(2).max(80),
        ...audienceShape,
        shift: z.enum(['morning', 'evening', 'night', 'both']).optional(),
        timeSlot: z.string().max(64).nullable().optional(),
        deadlineTime: z.string().max(16).nullable().optional(),
        sortOrder: z.coerce.number().int().min(1).max(999).optional(),
      }),
      req.body,
    );
    res.status(201).json(await RoleSopService.createTemplate(currentUser(req), body, clientIp(req)));
  }),
);

roleSopRouter.patch(
  '/templates/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        title: z.string().trim().min(2).max(200).optional(),
        description: z.string().max(500).nullable().optional(),
        category: z.string().trim().min(2).max(80).optional(),
        audience: audienceShape.audience.optional(),
        targets: audienceShape.targets,
        shift: z.enum(['morning', 'evening', 'night', 'both']).optional(),
        timeSlot: z.string().max(64).nullable().optional(),
        deadlineTime: z.string().max(16).nullable().optional(),
        sortOrder: z.coerce.number().int().min(1).max(999).optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await RoleSopService.updateTemplate(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

roleSopRouter.delete(
  '/templates/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await RoleSopService.deleteTemplate(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

// Execution Dashboard
roleSopRouter.get(
  '/dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await RoleSopService.getDashboard(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        shift: typeof req.query.shift === 'string' ? req.query.shift : undefined,
      }),
    );
  }),
);

roleSopRouter.post(
  '/execute',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        sopDate: isoDate,
        templateId: z.coerce.number().int().positive(),
        status: z.enum(['pending', 'completed', 'not_completed', 'not_applicable']),
        remarks: z.string().max(500).nullable().optional(),
        photoEvidenceUrl: z.string().max(500).nullable().optional(),
        correctiveAction: z.string().max(500).nullable().optional(),
      }),
      req.body,
    );
    res.json(await RoleSopService.executeSop(currentUser(req), body, clientIp(req)));
  }),
);

// Manager Monitoring & Verification
roleSopRouter.get(
  '/monitor',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await RoleSopService.getMonitor(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
      }),
    );
  }),
);

roleSopRouter.post(
  '/submissions/:id/verify',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        verificationStatus: z.enum(['verified', 'rejected']),
        verificationNote: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.json(await RoleSopService.verifySubmission(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);
