import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser } from '../middleware/auth.js';
import { UserAccessService } from '../services/UserAccessService.js';
import type { AuthedRequest } from '../middleware/auth.js';

export const userAccessRouter = Router();
userAccessRouter.use(authenticate);

userAccessRouter.get(
  '/employees',
  asyncHandler(async (req: AuthedRequest, res) => {
    const search = req.query.search ? String(req.query.search) : undefined;
    const sortBy = req.query.sortBy ? String(req.query.sortBy) : undefined;
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 50;
    res.json(await UserAccessService.listEmployeesAccessSummary(currentUser(req), {
      search, sortBy, page, pageSize,
      access: req.query.access ? String(req.query.access) : undefined,
      state: req.query.state ? String(req.query.state) : undefined,
      neverSignedIn: req.query.neverSignedIn === '1',
    }));
  }),
);

userAccessRouter.post(
  '/app-access',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ employeeIds: z.array(z.number().int().positive()).min(1).max(5000), give: z.boolean() }), req.body);
    res.json(await UserAccessService.setAppAccess(currentUser(req), body.employeeIds, body.give, clientIp(req)));
  }),
);

userAccessRouter.get(
  '/employees/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await UserAccessService.getEmployeeAccess(currentUser(req), intParam(req.params.id, 'id')));
  }),
);

userAccessRouter.put(
  '/employees/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        permissionMode: z.enum(['role_default', 'custom', 'full_access']),
        fullProjectAccess: z.boolean().optional(),
        idCardMode: z.enum(['none', 'view_only', 'custom', 'full']).optional(),
        modules: z.array(
          z.object({
            moduleKey: z.string().min(1).max(80),
            view: z.boolean(),
            create: z.boolean(),
            edit: z.boolean(),
            delete: z.boolean(),
            export: z.boolean(),
            approve: z.boolean(),
            manage: z.boolean().optional(),
          }),
        ),
        idCardPermissions: z.record(z.string(), z.boolean()).optional(),
        allLocations: z.boolean().optional(),
        locationIds: z.array(z.coerce.number().int().positive()).optional(),
        floorIds: z.array(z.coerce.number().int().positive()).optional(),
        sectionIds: z.array(z.coerce.number().int().positive()).optional(),
      }),
      req.body,
    );
    res.json(
      await UserAccessService.saveEmployeeAccess(
        currentUser(req),
        intParam(req.params.id, 'id'),
        body,
        clientIp(req),
      ),
    );
  }),
);

userAccessRouter.patch(
  '/employees/:id/locations',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        allLocations: z.boolean(),
        locationIds: z.array(z.coerce.number().int().positive()),
      }),
      req.body,
    );
    res.json(
      await UserAccessService.saveEmployeeLocationAccess(
        currentUser(req),
        intParam(req.params.id, 'id'),
        body,
        clientIp(req),
      ),
    );
  }),
);
