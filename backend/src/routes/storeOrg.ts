import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, requireAny, type AuthedRequest } from '../middleware/auth.js';
import { StoreOrgService } from '../services/StoreOrgService.js';
import { EmployeeService } from '../services/EmployeeService.js';

export const storeOrgRouter = Router();
storeOrgRouter.use(authenticate);

const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

// Locations
storeOrgRouter.get(
  '/locations',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({ locations: await StoreOrgService.listLocations(currentUser(req)) });
  }),
);

// Floors
storeOrgRouter.get(
  '/floors',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      floors: await StoreOrgService.listFloors(currentUser(req), {
        locationId: optInt(req.query.locationId),
        includeInactive: req.query.includeInactive === 'true',
      }),
    });
  }),
);

storeOrgRouter.post(
  '/floors',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive(),
        name: z.string().trim().min(2).max(120),
        code: z.string().trim().min(1).max(24),
        sortOrder: z.coerce.number().int().min(0).max(999).optional(),
        supervisorEmployeeId: z.coerce.number().int().positive().nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreOrgService.createFloor(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.patch(
  '/floors/:id',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        name: z.string().trim().min(2).max(120).optional(),
        code: z.string().trim().min(1).max(24).optional(),
        sortOrder: z.coerce.number().int().min(0).max(999).optional(),
        isActive: z.boolean().optional(),
        supervisorEmployeeId: z.coerce.number().int().positive().nullable().optional(),
      }),
      req.body,
    );
    res.json(await StoreOrgService.updateFloor(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

storeOrgRouter.delete(
  '/floors/:id',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreOrgService.deleteFloor(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

// Departments
storeOrgRouter.get(
  '/departments',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      departments: await StoreOrgService.listDepartments(currentUser(req), {
        locationId: optInt(req.query.locationId),
        floorId: optInt(req.query.floorId),
        includeInactive: req.query.includeInactive === 'true',
      }),
    });
  }),
);

storeOrgRouter.post(
  '/departments',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        name: z.string().trim().min(2).max(120),
        code: z.string().trim().min(2).max(24),
        locationId: z.coerce.number().int().positive().nullable().optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        headEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        description: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreOrgService.createDepartment(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.patch(
  '/departments/:id',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        name: z.string().trim().min(2).max(120).optional(),
        code: z.string().trim().min(2).max(24).optional(),
        locationId: z.coerce.number().int().positive().nullable().optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        headEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        description: z.string().max(255).nullable().optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await StoreOrgService.updateDepartment(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

storeOrgRouter.delete(
  '/departments/:id',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreOrgService.deleteDepartment(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

// Sections
storeOrgRouter.get(
  '/sections',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      sections: await StoreOrgService.listSections(currentUser(req), {
        locationId: optInt(req.query.locationId),
        floorId: optInt(req.query.floorId),
        departmentId: optInt(req.query.departmentId),
        includeInactive: req.query.includeInactive === 'true',
      }),
    });
  }),
);

storeOrgRouter.post(
  '/sections',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive().nullable().optional(),
        floorId: z.coerce.number().int().positive(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        name: z.string().trim().min(2).max(120),
        code: z.string().trim().min(1).max(24),
        supervisorEmployeeId: z.coerce.number().int().positive().nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreOrgService.createSection(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.patch(
  '/sections/:id',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        floorId: z.coerce.number().int().positive().optional(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        name: z.string().trim().min(2).max(120).optional(),
        code: z.string().trim().min(1).max(24).optional(),
        supervisorEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await StoreOrgService.updateSection(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

storeOrgRouter.delete(
  '/sections/:id',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreOrgService.deleteSection(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

// Roles
storeOrgRouter.get(
  '/roles',
  asyncHandler(async (_req: AuthedRequest, res) => {
    res.json({ roles: await StoreOrgService.listRoles() });
  }),
);

storeOrgRouter.post(
  '/roles',
  requireAny('roles.manage', 'org.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        name: z.string().trim().min(2).max(120),
        slug: z.string().trim().min(2).max(80).regex(/^[a-z0-9_]+$/),
        category: z.string().trim().min(2).max(64).optional(),
        level: z.coerce.number().int().min(1).max(99).optional(),
        description: z.string().max(255).optional(),
      }),
      req.body,
    );
    res.status(201).json(await EmployeeService.createRole(currentUser(req), body));
  }),
);

// Supervisor Assignments
storeOrgRouter.get(
  '/supervisors',
  asyncHandler(async (req: AuthedRequest, res) => {
    const scopeType = typeof req.query.scopeType === 'string' && ['store', 'floor', 'department', 'section'].includes(req.query.scopeType)
      ? (req.query.scopeType as 'store' | 'floor' | 'department' | 'section')
      : undefined;
    res.json({
      supervisors: await StoreOrgService.listSupervisors(currentUser(req), {
        locationId: optInt(req.query.locationId),
        scopeType,
        employeeId: optInt(req.query.employeeId),
      }),
    });
  }),
);

storeOrgRouter.post(
  '/supervisors',
  requireAny('org.manage', 'employees.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        employeeId: z.coerce.number().int().positive(),
        locationId: z.coerce.number().int().positive(),
        scopeType: z.enum(['store', 'floor', 'department', 'section']),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        roleId: z.coerce.number().int().positive().nullable().optional(),
        isPrimary: z.boolean().optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreOrgService.assignSupervisor(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.delete(
  '/supervisors/:id',
  requireAny('org.manage', 'employees.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreOrgService.removeSupervisor(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

// Employee Mapping
storeOrgRouter.get(
  '/employees',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      employees: await StoreOrgService.listEmployeeMappings(currentUser(req), {
        locationId: optInt(req.query.locationId),
        floorId: optInt(req.query.floorId),
        departmentId: optInt(req.query.departmentId),
        sectionId: optInt(req.query.sectionId),
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      }),
    });
  }),
);

storeOrgRouter.put(
  '/employees/:id/mapping',
  requireAny('org.manage', 'employees.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        designationId: z.coerce.number().int().positive().nullable().optional(),
        roleId: z.coerce.number().int().positive().optional(),
        managerId: z.coerce.number().int().positive().nullable().optional(),
        assignedSupervisorId: z.coerce.number().int().positive().nullable().optional(),
        status: z.enum(['active', 'inactive']).optional(),
      }),
      req.body,
    );
    res.json(await StoreOrgService.updateEmployeeMapping(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

// Hierarchy View
storeOrgRouter.get(
  '/hierarchy',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreOrgService.getHierarchy(currentUser(req), { locationId: optInt(req.query.locationId) }));
  }),
);
