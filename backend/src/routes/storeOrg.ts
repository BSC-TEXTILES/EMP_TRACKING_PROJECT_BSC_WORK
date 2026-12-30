import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ApiError, asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, requireAny, type AuthedRequest } from '../middleware/auth.js';
import { MAX_IMPORT_ROWS, SectionImportService } from '../services/SectionImportService.js';
import { SectionHeadService } from '../services/SectionHeadService.js';
import { StoreOrgService } from '../services/StoreOrgService.js';
import { DepartmentImportService } from '../services/DepartmentImportService.js';
import { EmployeeService } from '../services/EmployeeService.js';
import { OrgAssignmentService } from '../services/OrgAssignmentService.js';

export const storeOrgRouter = Router();
storeOrgRouter.use(authenticate);
const uploadFile = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

// Locations
storeOrgRouter.get(
  '/locations',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      locations: await StoreOrgService.listLocations(currentUser(req), { includeInactive: req.query.includeInactive === 'true' }),
    });
  }),
);

// Floor & Section Management overview: totals plus the Location → Floor → Section tree.
storeOrgRouter.get(
  '/summary',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreOrgService.getManagementSummary(currentUser(req), { locationId: optInt(req.query.locationId) }));
  }),
);

storeOrgRouter.get(
  '/change-log',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await StoreOrgService.listChangeLog(currentUser(req), {
        entityType: typeof req.query.entityType === 'string' ? req.query.entityType : undefined,
        search: typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : undefined,
        page: optInt(req.query.page),
        pageSize: optInt(req.query.pageSize),
      }),
    );
  }),
);

// Designations (create/update stay on /employees/designations, which own the validation).
storeOrgRouter.get(
  '/designations',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      designations: await StoreOrgService.listDesignations(currentUser(req), { includeInactive: req.query.includeInactive === 'true' }),
    });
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
        force: z.boolean().optional(),
        locationId: z.coerce.number().int().positive().optional(),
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
    const force = req.query.force === 'true';
    res.json(await StoreOrgService.deleteFloor(currentUser(req), intParam(req.params.id), clientIp(req), force));
  }),
);

storeOrgRouter.post(
  '/floors/import',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive().nullable().optional(),
        items: z.array(z.object({ name: z.string().trim().min(1).max(120), code: z.string().trim().max(24).nullable().optional() })).min(1).max(200),
      }),
      req.body,
    );
    res.status(201).json(await StoreOrgService.importFloors(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.post(
  '/floors/import-file',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  uploadFile.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!req.file) throw ApiError.badRequest('Select an Excel (.xlsx) or CSV (.csv) file to upload.');
    const locationId = req.body?.locationId ? Number(req.body.locationId) : null;
    res.status(201).json(await StoreOrgService.importFloorsFromFile(currentUser(req), req.file.buffer, locationId, clientIp(req)));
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
    const force = req.query.force === 'true';
    res.json(await StoreOrgService.deleteDepartment(currentUser(req), intParam(req.params.id), clientIp(req), force));
  }),
);

const deptImportRowSchema = z.object({
  rowNumber: z.coerce.number().int().positive().optional(),
  name: z.string().max(500).nullable().optional(),
  code: z.string().max(100).nullable().optional(),
  floor: z.string().max(120).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
});
const deptImportScopeSchema = {
  locationId: z.coerce.number().int().positive().nullable().optional(),
  rows: z.array(deptImportRowSchema).min(1, 'Add at least one department.').max(MAX_IMPORT_ROWS),
};

storeOrgRouter.get(
  '/departments/import/standard',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (_req: AuthedRequest, res) => {
    res.json(DepartmentImportService.standardList());
  }),
);

storeOrgRouter.post(
  '/departments/import/parse-file',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  uploadFile.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!req.file) throw ApiError.badRequest('Select an Excel (.xlsx) or CSV (.csv) file to upload.');
    res.json(await DepartmentImportService.parseFile(req.file.buffer, req.file.originalname));
  }),
);

storeOrgRouter.post(
  '/departments/import/preview',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object(deptImportScopeSchema), req.body);
    res.json(await DepartmentImportService.preview(currentUser(req), { locationId: body.locationId ?? null, rows: body.rows }));
  }),
);

storeOrgRouter.post(
  '/departments/import',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        ...deptImportScopeSchema,
        source: z.enum(['paste', 'file', 'master']).default('paste'),
        fileName: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    const result = await DepartmentImportService.importRows(
      currentUser(req),
      { locationId: body.locationId ?? null, rows: body.rows, source: body.source, fileName: body.fileName ?? null },
      clientIp(req),
    );
    res.status(result.insertedCount > 0 ? 201 : 200).json(result);
  }),
);

storeOrgRouter.post(
  '/designations/import',
  requireAny('org.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        items: z.array(z.object({ name: z.string().trim().min(1).max(120), code: z.string().trim().max(24).nullable().optional() })).min(1).max(300),
      }),
      req.body,
    );
    res.status(201).json(await StoreOrgService.importDesignations(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.post(
  '/designations/import-file',
  requireAny('org.manage'),
  uploadFile.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!req.file) throw ApiError.badRequest('Select an Excel (.xlsx) or CSV (.csv) file to upload.');
    res.status(201).json(await StoreOrgService.importDesignationsFromFile(currentUser(req), req.file.buffer, clientIp(req)));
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
        isMain: z.boolean().optional(),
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
        isMain: z.boolean().optional(),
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
    const force = req.query.force === 'true';
    res.json(await StoreOrgService.deleteSection(currentUser(req), intParam(req.params.id), clientIp(req), force));
  }),
);

// Section import: preview first, then import only the eligible unique rows.
const sectionImportScope = {
  locationId: z.coerce.number().int().positive({ message: 'Select a store location.' }),
  floor: z.union([z.literal('all'), z.literal('unassigned'), z.coerce.number().int().positive()]).default('all'),
  departmentId: z.coerce.number().int().positive().nullable().optional(),
  rows: z
    .array(
      z.object({
        rowNumber: z.coerce.number().int().positive().optional(),
        name: z.string().max(500).nullable().optional(),
        code: z.string().max(100).nullable().optional(),
        floor: z.string().max(120).nullable().optional(),
        department: z.string().max(120).nullable().optional(),
      }),
    )
    .min(1, 'Add at least one section.')
    .max(MAX_IMPORT_ROWS, `At most ${MAX_IMPORT_ROWS} rows can be imported at once.`),
};

storeOrgRouter.get(
  '/sections/import/approved-master',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (_req: AuthedRequest, res) => {
    res.json(SectionImportService.approvedMaster());
  }),
);

storeOrgRouter.post(
  '/sections/import/parse-file',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  uploadFile.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!req.file) throw ApiError.badRequest('Select an Excel (.xlsx) or CSV (.csv) file to upload.');
    res.json(await SectionImportService.parseFile(req.file.buffer, req.file.originalname));
  }),
);

storeOrgRouter.post(
  '/sections/import/preview',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object(sectionImportScope), req.body);
    res.json(await SectionImportService.preview(currentUser(req), body));
  }),
);

storeOrgRouter.post(
  '/sections/import',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        ...sectionImportScope,
        source: z.enum(['paste', 'file', 'master']).default('paste'),
        fileName: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.json(await SectionImportService.importRows(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.get(
  '/sections/import/history',
  requireAny('org.manage', 'locations.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await SectionImportService.history(currentUser(req), optInt(req.query.locationId)));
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

// Section / department heads and their teams
const headAdmin = requireAny('org.manage', 'employees.manage', 'hierarchy.manage');
const employeeIdList = z.array(z.coerce.number().int().positive()).min(1).max(500);

storeOrgRouter.get('/my-section', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await SectionHeadService.mine(currentUser(req)));
}));

storeOrgRouter.get('/heads', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await SectionHeadService.list(currentUser(req), optInt(req.query.locationId)));
}));

storeOrgRouter.post('/heads', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(
    z.object({
      employeeId: z.coerce.number().int().positive(),
      locationId: z.coerce.number().int().positive(),
      scopeType: z.enum(['department', 'section']),
      departmentId: z.coerce.number().int().positive().nullable().optional(),
      sectionId: z.coerce.number().int().positive().nullable().optional(),
      unitIds: z.array(z.coerce.number().int().positive()).max(100).optional(),
      roleId: z.coerce.number().int().positive().nullable().optional(),
      placeTeam: z.boolean().optional(),
    }),
    req.body,
  );
  res.status(201).json(await SectionHeadService.assign(currentUser(req), body, clientIp(req)));
}));

storeOrgRouter.put('/heads/:id/role', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ roleId: z.coerce.number().int().positive() }), req.body);
  res.json(await SectionHeadService.setRole(currentUser(req), intParam(req.params.id), body.roleId, clientIp(req)));
}));

storeOrgRouter.delete('/heads/:id', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await SectionHeadService.remove(currentUser(req), intParam(req.params.id), clientIp(req)));
}));

storeOrgRouter.post('/heads/:id/place-team', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await SectionHeadService.placeTeam(currentUser(req), intParam(req.params.id), clientIp(req)));
}));

storeOrgRouter.get('/heads/:id/team', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await SectionHeadService.team(currentUser(req), intParam(req.params.id)));
}));

storeOrgRouter.post('/heads/:id/team', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ employeeIds: employeeIdList, makeManager: z.boolean() }), req.body);
  res.json(await SectionHeadService.addToTeam(currentUser(req), intParam(req.params.id), body, clientIp(req)));
}));

storeOrgRouter.post('/heads/:id/team/remove', headAdmin, asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ employeeIds: employeeIdList }), req.body);
  res.json(await SectionHeadService.removeFromTeam(currentUser(req), intParam(req.params.id), body.employeeIds, clientIp(req)));
}));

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
        designationId: optInt(req.query.designationId),
        roleId: optInt(req.query.roleId),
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

// Location-wise scoped options (only departments/floors/sections/managers valid for that store)
storeOrgRouter.get(
  '/locations/:id/options',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await OrgAssignmentService.locationOptions(currentUser(req), intParam(req.params.id)));
  }),
);

// Department-wise employee list & CSV export
storeOrgRouter.get(
  '/departments/:id/employees',
  asyncHandler(async (req: AuthedRequest, res) => {
    const result = await OrgAssignmentService.listDepartmentEmployees(currentUser(req), intParam(req.params.id), {
      locationId: optInt(req.query.locationId),
      floorId: optInt(req.query.floorId),
      sectionId: optInt(req.query.sectionId),
      designationId: optInt(req.query.designationId),
      status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined,
      page: req.query.export === 'csv' ? 1 : optInt(req.query.page),
      pageSize: req.query.export === 'csv' ? 500 : optInt(req.query.pageSize),
    });
    if (req.query.export === 'csv') {
      const headers = ['Employee ID', 'Name', 'Location', 'Floor', 'Section', 'Department', 'Designation', 'Role', 'Reporting Manager', 'Status'];
      const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [
        headers.join(','),
        ...result.items.map((e) =>
          [e.employeeCode, e.fullName, e.locationName, e.floorName, e.sectionName, e.departmentName, e.designationTitle, e.roleName, e.managerName, e.status]
            .map(escape)
            .join(','),
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="department-${intParam(req.params.id)}-employees.csv"`);
      res.send(lines.join('\n'));
      return;
    }
    res.json(result);
  }),
);

const assignmentMatchSchema = z.object({
  employeeIds: z.array(z.coerce.number().int().positive()).max(5000).optional(),
  locationId: z.coerce.number().int().positive().optional(),
  departmentId: z.coerce.number().int().positive().optional(),
  floorId: z.coerce.number().int().positive().optional(),
  sectionId: z.coerce.number().int().positive().optional(),
  designationId: z.coerce.number().int().positive().optional(),
  roleId: z.coerce.number().int().positive().optional(),
  status: z.string().max(24).optional(),
  search: z.string().max(120).optional(),
  excludeEmployeeId: z.coerce.number().int().positive().optional(),
});

const assignmentTargetSchema = z.object({
  locationId: z.coerce.number().int().positive().nullable().optional(),
  departmentId: z.coerce.number().int().positive().nullable().optional(),
  floorId: z.coerce.number().int().positive().nullable().optional(),
  sectionId: z.coerce.number().int().positive().nullable().optional(),
  designationId: z.coerce.number().int().positive().nullable().optional(),
  roleId: z.coerce.number().int().positive().optional(),
  managerId: z.coerce.number().int().positive().nullable().optional(),
  departmentHeadId: z.coerce.number().int().positive().nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

storeOrgRouter.post(
  '/assignments/preview',
  requireAny('org.manage', 'employees.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        match: assignmentMatchSchema,
        target: assignmentTargetSchema,
        operationType: z.enum(['single', 'bulk']).optional(),
        reason: z.string().max(255).optional(),
      }),
      req.body,
    );
    res.json(await OrgAssignmentService.previewAssignment(currentUser(req), body));
  }),
);

storeOrgRouter.post(
  '/assignments/execute',
  requireAny('org.manage', 'employees.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        match: assignmentMatchSchema,
        target: assignmentTargetSchema,
        operationType: z.enum(['single', 'bulk']).optional(),
        reason: z.string().max(255).optional(),
      }),
      req.body,
    );
    res.json(await OrgAssignmentService.executeAssignment(currentUser(req), body, clientIp(req)));
  }),
);

storeOrgRouter.get(
  '/assignments/history',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await OrgAssignmentService.listAuditHistory(currentUser(req), {
        locationId: optInt(req.query.locationId),
        departmentId: optInt(req.query.departmentId),
        employeeId: optInt(req.query.employeeId),
        operationType: typeof req.query.operationType === 'string' ? req.query.operationType : undefined,
        bulkBatchId: typeof req.query.bulkBatchId === 'string' ? req.query.bulkBatchId : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        page: optInt(req.query.page),
        pageSize: optInt(req.query.pageSize),
      }),
    );
  }),
);

storeOrgRouter.post(
  '/assignments/rollback',
  requireAny('org.manage', 'employees.manage', 'hierarchy.manage'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        logId: z.coerce.number().int().positive().optional(),
        bulkBatchId: z.string().trim().min(3).max(64).optional(),
        reason: z.string().max(255).optional(),
      }),
      req.body,
    );
    res.json(await OrgAssignmentService.rollbackAssignment(currentUser(req), body, clientIp(req)));
  }),
);
