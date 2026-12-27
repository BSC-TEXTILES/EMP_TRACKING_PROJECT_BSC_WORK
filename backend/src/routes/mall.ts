import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ApiError, asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser } from '../middleware/auth.js';
import { AttendanceRegisterService } from '../services/AttendanceRegisterService.js';
import { GroomingService } from '../services/GroomingService.js';
import { MallOperationsService } from '../services/MallOperationsService.js';
import { StoreAuditService } from '../services/StoreAuditService.js';
import { StoreDirectoryService } from '../services/StoreDirectoryService.js';
import type { AuthedRequest } from '../middleware/auth.js';

const uploadExcel = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export const mallRouter = Router();
mallRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

// ------------------------------------------------------------------ Overview
mallRouter.get(
  '/overview',
  asyncHandler(async (req: AuthedRequest, res) => {
    const locationId = req.query.locationId ? Number(req.query.locationId) : undefined;
    res.json(await MallOperationsService.getOverview(currentUser(req), locationId));
  }),
);

// --------------------------------------------------------- Floors & Sections
mallRouter.get(
  '/structure',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await MallOperationsService.listStructure(currentUser(req)));
  }),
);

mallRouter.post(
  '/floors',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive().nullable().optional(),
        name: z.string().trim().min(2).max(120),
        code: z.string().trim().min(1).max(24),
        sortOrder: z.coerce.number().int().min(0).max(99).optional(),
      }),
      req.body,
    );
    res.status(201).json(await MallOperationsService.createFloor(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.post(
  '/sections',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        name: z.string().trim().min(2).max(120),
        code: z.string().trim().min(1).max(24),
      }),
      req.body,
    );
    res.status(201).json(await MallOperationsService.createSection(currentUser(req), body, clientIp(req)));
  }),
);

// --------------------------------------------------- Daily Attendance Register
function positiveId(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function registerFilters(q: Record<string, string | undefined>) {
  return {
    date: q.date,
    month: q.month,
    locationId: positiveId(q.locationId),
    floorId: positiveId(q.floorId),
    sectionId: positiveId(q.sectionId),
    departmentId: positiveId(q.departmentId),
    designationId: positiveId(q.designationId),
    shiftCode: typeof q.shiftCode === 'string' ? q.shiftCode : undefined,
    gender: typeof q.gender === 'string' ? q.gender : undefined,
    groomingStatus: typeof q.groomingStatus === 'string' ? q.groomingStatus : undefined,
    lateOnly: q.lateOnly === 'true',
    search: typeof q.search === 'string' ? q.search : undefined,
    status: typeof q.status === 'string' ? q.status : undefined,
    attendanceType: typeof q.attendanceType === 'string' ? q.attendanceType : undefined,
    page: q.page ? Number(q.page) : undefined,
    pageSize: q.pageSize ? Number(q.pageSize) : undefined,
  };
}

mallRouter.get(
  '/attendance-register',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await AttendanceRegisterService.getRegister(currentUser(req), registerFilters(req.query as Record<string, string | undefined>)));
  }),
);

mallRouter.get(
  '/attendance-register/filters',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await AttendanceRegisterService.filterOptions(currentUser(req)));
  }),
);

mallRouter.get(
  '/attendance-register/history',
  asyncHandler(async (req: AuthedRequest, res) => {
    const employeeId = positiveId(req.query.employeeId);
    if (!employeeId || typeof req.query.date !== 'string') throw ApiError.badRequest('employeeId and date are required.');
    res.json({ history: await AttendanceRegisterService.history(currentUser(req), employeeId, req.query.date) });
  }),
);

mallRouter.post(
  '/attendance-register',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        date: isoDate,
        entries: z
          .array(
            z.object({
              employeeId: z.coerce.number().int().positive(),
              status: z.enum(['present', 'holiday_present', 'half_day', 'absent', 'on_leave', 'leave', 'on_duty', 'weekly_off', 'holiday']),
              halfDaySession: z.enum(['morning', 'afternoon']).nullable().optional(),
              notes: z.string().max(255).nullable().optional(),
              expectedMarkedAt: z.string().max(40).nullable().optional(),
              arrivalTime: z.string().max(10).nullable().optional(),
              shiftStartTime: z.string().max(10).nullable().optional(),
              scheduledClosingTime: z.string().max(10).nullable().optional(),
              groomingChecklist: z.record(z.string(), z.boolean()).nullable().optional(),
              groomingItems: z.array(z.object({
                key: z.string().max(48),
                label: z.string().max(120).optional(),
                status: z.enum(['completed', 'pending', 'not_applicable']),
                remarks: z.string().max(255).nullable().optional(),
              })).nullable().optional(),
            }),
          )
          .min(1)
          .max(500),
        override: z.object({ reason: z.string().trim().max(500) }).nullable().optional(),
        source: z.enum(['register', 'bulk', 'monthly']).optional(),
      }),
      req.body,
    );
    res.json(await AttendanceRegisterService.save(currentUser(req), body, clientIp(req)));
  }),
);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
mallRouter.get(
  '/attendance-settings',
  asyncHandler(async (_req: AuthedRequest, res) => {
    res.json(await AttendanceRegisterService.getSessionSettings());
  }),
);
mallRouter.put(
  '/attendance-settings',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ morningStart: hhmm, morningEnd: hhmm, afternoonStart: hhmm, afternoonEnd: hhmm }), req.body);
    res.json(await AttendanceRegisterService.updateSessionSettings(currentUser(req), body, clientIp(req)));
  }),
);

// ------------------------------------------------------------ Holiday calendar
const holidayBody = z.object({
  name: z.string().trim().min(2).max(120),
  date: isoDate,
  type: z.enum(['government', 'company']),
  description: z.string().trim().max(500).nullable().optional(),
  locationIds: z.array(z.coerce.number().int().positive()).max(50).nullable(),
});

mallRouter.get(
  '/holidays',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(await AttendanceRegisterService.listHolidays(currentUser(req), { from: q.from, to: q.to, locationId: positiveId(q.locationId) }));
  }),
);
mallRouter.get(
  '/holidays/template',
  asyncHandler(async (_req: AuthedRequest, res) => {
    const { buffer, filename } = await AttendanceRegisterService.holidayTemplate();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);
mallRouter.post(
  '/holidays/import',
  uploadExcel.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!req.file) throw ApiError.badRequest('Please upload an .xlsx or .csv file.');
    res.json(await AttendanceRegisterService.importHolidays(currentUser(req), req.file.buffer, req.file.originalname, clientIp(req)));
  }),
);
mallRouter.post(
  '/holidays',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(holidayBody, req.body);
    res.status(201).json(await AttendanceRegisterService.createHoliday(currentUser(req), body, clientIp(req)));
  }),
);
mallRouter.put(
  '/holidays/:groupKey',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(holidayBody, req.body);
    res.json(await AttendanceRegisterService.updateHoliday(currentUser(req), String(req.params.groupKey).slice(0, 40), body, clientIp(req)));
  }),
);
mallRouter.delete(
  '/holidays/:groupKey',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await AttendanceRegisterService.deleteHoliday(currentUser(req), String(req.params.groupKey).slice(0, 40), clientIp(req)));
  }),
);

// ------------------------------------------------ Daily Floor Audit Checklist
mallRouter.get(
  '/sop-tasks',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json({
      tasks: await MallOperationsService.listSopTasks(currentUser(req), {
        shift: q.shift === 'night' ? 'night' : q.shift === 'morning' ? 'morning' : undefined,
        department: q.department,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        includeInactive: q.includeInactive === 'true',
      }),
    });
  }),
);

mallRouter.post(
  '/sop-tasks',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        title: z.string().trim().min(3).max(200),
        tag: z.string().trim().max(120).nullable().optional(),
        description: z.string().max(2000).optional(),
        department: z.string().trim().min(2).max(120),
        shift: z.enum(['morning', 'night', 'both']),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        locationId: z.coerce.number().int().positive().nullable().optional(),
        sortOrder: z.coerce.number().int().min(1).max(999).optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.status(201).json(await MallOperationsService.createSopTask(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.patch(
  '/sop-tasks/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        title: z.string().trim().min(3).max(200).optional(),
        tag: z.string().trim().max(120).nullable().optional(),
        description: z.string().max(2000).nullable().optional(),
        department: z.string().trim().min(2).max(120).optional(),
        shift: z.enum(['morning', 'night', 'both']).optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        locationId: z.coerce.number().int().positive().nullable().optional(),
        sortOrder: z.coerce.number().int().min(1).max(999).optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await MallOperationsService.updateSopTask(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

// ------------------------------------------------ Store Operations Audit
const auditItemSchema = z.object({
  sopTaskId: z.coerce.number().int().positive(),
  status: z.enum(['compliant', 'need_action', 'na', 'unanswered']),
  notes: z.string().max(1000).nullable().optional(),
  naReason: z.string().max(500).nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'critical']).nullable().optional(),
  assignedDepartment: z.string().max(120).nullable().optional(),
  correctiveAction: z.string().max(1000).nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  responsibleEmployeeId: z.coerce.number().int().positive().nullable().optional(),
});
const auditContextSchema = z.object({
  auditDate: isoDate,
  floorId: z.coerce.number().int().positive(),
  shift: z.enum(['morning', 'night']),
  locationId: z.coerce.number().int().positive().nullable().optional(),
  managerId: z.coerce.number().int().positive().nullable().optional(),
  items: z.array(auditItemSchema).max(500),
});
const optNum = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

mallRouter.get(
  '/audit/setup',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreAuditService.getSetup(currentUser(req)));
  }),
);

mallRouter.get(
  '/audit/assignees',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json({ assignees: await StoreAuditService.listAssignees(currentUser(req), optNum(q.locationId) ?? null) });
  }),
);

mallRouter.get(
  '/audit/dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(await StoreAuditService.dashboard(currentUser(req), { date: q.date, locationId: optNum(q.locationId) }));
  }),
);

mallRouter.get(
  '/audit/people',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreAuditService.whoCanAudit(currentUser(req)));
  }),
);

mallRouter.get(
  '/checklist',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(
      await StoreAuditService.getAudit(currentUser(req), {
        date: q.date,
        floorId: optNum(q.floorId),
        shift: q.shift,
        locationId: optNum(q.locationId),
      }),
    );
  }),
);

/** Autosave: stores answers as a draft; any status (including unanswered) is accepted. */
mallRouter.put(
  '/checklist/draft',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(auditContextSchema, req.body);
    res.json(await StoreAuditService.saveDraft(currentUser(req), body, clientIp(req)));
  }),
);

/** Final submission: every task answered, Need Action fully described, N/A explained, declaration confirmed. */
mallRouter.post(
  '/checklist',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(auditContextSchema.extend({ declaration: z.literal(true) }), req.body);
    res.json(await StoreAuditService.submit(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.get(
  '/checklist/reports',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json({
      reports: await StoreAuditService.listAudits(currentUser(req), {
        fromDate: q.fromDate,
        toDate: q.toDate,
        floorId: optNum(q.floorId),
        shift: q.shift,
        locationId: optNum(q.locationId),
        status: q.status,
      }),
    });
  }),
);

mallRouter.get(
  '/checklist/reports/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreAuditService.reportDetail(currentUser(req), intParam(req.params.id, 'id')));
  }),
);

mallRouter.get(
  '/checklist/reports/:id/export',
  asyncHandler(async (req: AuthedRequest, res) => {
    const format = req.query.format === 'excel' || req.query.format === 'csv' ? req.query.format : 'pdf';
    const out = await StoreAuditService.exportReport(currentUser(req), intParam(req.params.id, 'id'), format);
    const inline = req.query.disposition === 'inline' && format === 'pdf';
    res.setHeader('Content-Type', out.mime);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${out.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(out.buffer);
  }),
);

mallRouter.post(
  '/checklist/reports/:id/verify',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreAuditService.verifyAudit(currentUser(req), intParam(req.params.id, 'id'), clientIp(req)));
  }),
);

mallRouter.post(
  '/checklist/reports/:id/reopen',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ reason: z.string().trim().min(5).max(500) }), req.body);
    res.json(await StoreAuditService.reopenAudit(currentUser(req), intParam(req.params.id, 'id'), body.reason, clientIp(req)));
  }),
);

mallRouter.post(
  '/checklist/items/:id/evidence',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ fileId: z.coerce.number().int().positive() }), req.body);
    res.status(201).json(await StoreAuditService.attachEvidence(currentUser(req), intParam(req.params.id, 'id'), body.fileId));
  }),
);

mallRouter.delete(
  '/checklist/items/:id/evidence/:evidenceId',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreAuditService.removeEvidence(currentUser(req), intParam(req.params.id, 'id'), intParam(req.params.evidenceId, 'evidenceId')));
  }),
);

mallRouter.get(
  '/audit-issues',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json({
      issues: await StoreAuditService.listIssues(currentUser(req), {
        fromDate: q.fromDate,
        toDate: q.toDate,
        locationId: optNum(q.locationId),
        floorId: optNum(q.floorId),
        department: q.department || undefined,
        assigneeId: optNum(q.assigneeId),
        priority: q.priority || undefined,
        status: q.status || undefined,
        itemId: optNum(q.itemId),
      }),
    });
  }),
);

mallRouter.get(
  '/audit-issues/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreAuditService.issueHistory(currentUser(req), intParam(req.params.id, 'id')));
  }),
);

mallRouter.patch(
  '/audit-issues/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        action: z.enum(['start', 'submit_for_verification', 'verify', 'reject', 'update']),
        notes: z.string().max(1000).optional(),
        resolutionNotes: z.string().max(1000).optional(),
        priority: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        dueDate: isoDate.optional(),
        responsibleEmployeeId: z.coerce.number().int().positive().nullable().optional(),
        assignedDepartment: z.string().max(120).nullable().optional(),
        correctiveAction: z.string().max(1000).optional(),
      }),
      req.body,
    );
    res.json(await StoreAuditService.updateIssue(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

// ----------------------------------------------------------- Stock Management
mallRouter.get(
  '/stock',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(
      await MallOperationsService.listStockItems(currentUser(req), {
        locationId: q.locationId ? Number(q.locationId) : undefined,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        category: q.category,
        search: q.search,
        lowStockOnly: q.lowStockOnly === 'true',
      }),
    );
  }),
);

mallRouter.post(
  '/stock',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive().optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        sku: z.string().trim().min(2).max(64),
        name: z.string().trim().min(2).max(160),
        category: z.string().trim().min(2).max(80),
        unit: z.string().trim().max(24).optional(),
        openingQty: z.coerce.number().min(0),
        unitPrice: z.coerce.number().min(0),
        reorderLevel: z.coerce.number().min(0).optional(),
      }),
      req.body,
    );
    res.status(201).json(await MallOperationsService.createStockItem(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.get(
  '/stock/categories',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({ categories: await MallOperationsService.listStockCategories(currentUser(req)) });
  }),
);

const optionalId = z.coerce.number().int().positive().nullable().optional();
/** Amounts are stored with two decimals and at most ten digits before them. */
const amount = (label: string) => z.number({ error: `${label} must be a number.` })
  .min(0, `${label} cannot be negative.`)
  .max(9_999_999_999.99, `${label} is too large.`)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 * Math.max(1, n), `${label} can have at most 2 decimals.`);
const text = (label: string, max: number) => z.string({ error: `Enter the ${label}.` }).trim()
  .min(2, `The ${label} needs at least 2 characters.`).max(max, `The ${label} can have at most ${max} characters.`);

mallRouter.post(
  '/stock/bulk',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { items, ...place } = parseBody(
      z.object({
        locationId: z.coerce.number({ error: 'Choose a store.' }).int().positive('Choose a store.'),
        floorId: optionalId,
        departmentId: optionalId,
        sectionId: optionalId,
        items: z.array(z.object({
          sku: text('SKU', 64),
          name: text('product name', 160),
          category: text('category', 80),
          brand: z.string().trim().max(120, 'The brand can have at most 120 characters.').nullable().optional(),
          unit: z.enum(['pcs', 'mtr', 'set', 'box', 'kg'], { error: 'Choose pcs, mtr, set, box or kg.' }),
          openingQty: amount('Opening quantity'),
          unitPrice: amount('Unit price'),
          reorderLevel: amount('Reorder level').optional(),
        })).min(1, 'Add at least one item.').max(200, 'Save at most 200 items at a time.'),
      }),
      req.body,
    );
    res.status(201).json(await MallOperationsService.createStockItems(currentUser(req), place, items, clientIp(req)));
  }),
);

mallRouter.post(
  '/stock/:id/movement',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        movementType: z.enum(['received', 'issued', 'adjustment']),
        quantity: z.coerce.number().refine((n) => n !== 0, 'Quantity must be non-zero'),
        unitPrice: z.coerce.number().min(0).optional(),
        referenceNo: z.string().max(80).optional(),
        notes: z.string().max(255).optional(),
      }),
      req.body,
    );
    res.json(await MallOperationsService.recordStockMovement(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

mallRouter.get(
  '/stock/movements',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json({
      movements: await MallOperationsService.listStockMovements(currentUser(req), {
        itemId: q.itemId ? Number(q.itemId) : undefined,
        locationId: q.locationId ? Number(q.locationId) : undefined,
      }),
    });
  }),
);

// ----------------------------------------------------------- Sales Management
mallRouter.get(
  '/sales',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(
      await MallOperationsService.listSales(currentUser(req), {
        fromDate: q.fromDate,
        toDate: q.toDate,
        locationId: q.locationId ? Number(q.locationId) : undefined,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        paymentMethod: q.paymentMethod,
        search: q.search,
      }),
    );
  }),
);

mallRouter.post(
  '/sales',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive().optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        billNumber: z.string().trim().min(1).max(64),
        saleDate: isoDate.optional(),
        customerName: z.string().max(120).optional(),
        customerPhone: z.string().max(24).optional(),
        paymentMethod: z.enum(['cash', 'card', 'upi', 'credit', 'mixed']),
        amount: z.coerce.number().positive(),
        discountAmount: z.coerce.number().min(0).optional(),
        itemsCount: z.coerce.number().int().min(1).optional(),
        notes: z.string().max(255).optional(),
      }),
      req.body,
    );
    res.status(201).json(await MallOperationsService.createSale(currentUser(req), body, clientIp(req)));
  }),
);

// ------------------------------------------------ Consolidated Mall Reports
mallRouter.get(
  '/reports/preview',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    const reportType = (q.reportType ?? 'attendance') as 'employee' | 'attendance' | 'checklist' | 'stock' | 'sales' | 'stock_vs_sales';
    const fromDate = q.fromDate ?? new Date().toISOString().slice(0, 10);
    const toDate = q.toDate ?? fromDate;
    res.json(
      await MallOperationsService.generateReportData(currentUser(req), {
        reportType,
        fromDate,
        toDate,
        locationId: q.locationId ? Number(q.locationId) : undefined,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        sectionId: q.sectionId ? Number(q.sectionId) : undefined,
      }),
    );
  }),
);

mallRouter.get(
  '/reports/export',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    const reportType = (q.reportType ?? 'attendance') as 'employee' | 'attendance' | 'checklist' | 'stock' | 'sales' | 'stock_vs_sales';
    const format = (q.format === 'excel' || q.format === 'pdf' ? q.format : 'csv') as 'csv' | 'excel' | 'pdf';
    const fromDate = q.fromDate ?? new Date().toISOString().slice(0, 10);
    const toDate = q.toDate ?? fromDate;
    const out = await MallOperationsService.exportReport(
      currentUser(req),
      {
        reportType,
        fromDate,
        toDate,
        locationId: q.locationId ? Number(q.locationId) : undefined,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        sectionId: q.sectionId ? Number(q.sectionId) : undefined,
      },
      format,
    );
    res.setHeader('Content-Type', out.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.buffer);
  }),
);

// --------------------------------------------------------------- Excel Import
mallRouter.get(
  '/import/template',
  asyncHandler(async (req: AuthedRequest, res) => {
    const type = req.query.type === 'sales' ? 'sales' : 'stock';
    const out = await MallOperationsService.sampleExcelTemplate(type);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.buffer);
  }),
);

mallRouter.post(
  '/import',
  uploadExcel.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const file = req.file;
    if (!file) throw ApiError.badRequest('Please upload an .xlsx Excel file.');
    const type = req.body?.type === 'sales' ? 'sales' : 'stock';
    const locationId = req.body?.locationId ? Number(req.body.locationId) : undefined;
    res.json(
      await MallOperationsService.importExcel(currentUser(req), type, file.buffer, file.originalname, locationId, clientIp(req)),
    );
  }),
);

// ------------------------------------------------------- Employee Data Import
mallRouter.get(
  '/employees/import/template',
  asyncHandler(async (req: AuthedRequest, res) => {
    if (req.query.format === 'csv') {
      const out = await MallOperationsService.employeeImportCsvTemplate();
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
      res.send(out.buffer);
      return;
    }
    const out = await MallOperationsService.employeeImportTemplate();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.buffer);
  }),
);

mallRouter.get(
  '/employees/import/history',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({ batches: await MallOperationsService.listEmployeeImportBatches(currentUser(req)) });
  }),
);

mallRouter.delete(
  '/employees/import/history/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await MallOperationsService.deleteEmployeeImportBatch(currentUser(req), intParam(req.params.id, 'id'), clientIp(req)));
  }),
);

mallRouter.post(
  '/employees/import/preview',
  uploadExcel.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const file = req.file;
    if (!file) throw ApiError.badRequest('Please upload an .xlsx or .csv file.');
    res.json(await MallOperationsService.previewEmployeesExcel(currentUser(req), file.buffer, file.originalname));
  }),
);

mallRouter.post(
  '/employees/import',
  uploadExcel.single('file'),
  asyncHandler(async (req: AuthedRequest, res) => {
    const file = req.file;
    if (!file) throw ApiError.badRequest('Please upload an .xlsx or .csv file.');
    const locationId = req.body?.locationId ? Number(req.body.locationId) : undefined;
    res.json(
      await MallOperationsService.importEmployeesExcel(currentUser(req), file.buffer, file.originalname, locationId, clientIp(req)),
    );
  }),
);

// ------------------------------------------------- Shop grooming checklist
// The Daily Checklist's staff grooming tab. Writes the same records the
// Attendance register shows, so a checked item appears there at once.
mallRouter.get(
  '/grooming',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive(),
        date: isoDate,
        floorId: z.coerce.number().int().positive().optional(),
        departmentId: z.coerce.number().int().positive().optional(),
        sectionId: z.coerce.number().int().positive().optional(),
        search: z.string().max(80).optional(),
        compliance: z.enum(['all', 'pending', 'compliant', 'gender_missing']).optional(),
      }),
      req.query,
    );
    res.json(await GroomingService.roster(currentUser(req), { ...q, complianceFilter: q.compliance }));
  }),
);

mallRouter.post(
  '/grooming/check-many',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        locationId: z.coerce.number().int().positive(),
        date: isoDate,
        employeeIds: z.array(z.number().int().positive()).min(1).max(1000),
        itemKey: z.string().trim().min(1).max(48).optional(),
      }),
      req.body,
    );
    res.json(await GroomingService.checkMany(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.put(
  '/grooming/item',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        employeeId: z.coerce.number().int().positive(),
        locationId: z.coerce.number().int().positive(),
        date: isoDate,
        itemKey: z.string().trim().min(1).max(48),
        status: z.enum(['completed', 'pending', 'not_applicable']),
        remarks: z.string().max(255).nullable().optional(),
        offlineSeconds: z.number().int().min(0).max(30 * 86_400).optional(),
      }),
      req.body,
    );
    res.json(await GroomingService.setItem(currentUser(req), { ...body, source: 'daily_checklist' }, clientIp(req)));
  }),
);

mallRouter.post(
  '/attendance-register/grooming-toggle',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        employeeId: z.coerce.number().int().positive(),
        date: isoDate,
        itemKey: z.string().trim().min(1).max(48),
        itemLabel: z.string().trim().max(120).optional(),
        status: z.enum(['completed', 'pending', 'not_applicable']),
        remarks: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.json(await AttendanceRegisterService.toggleGroomingItem(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.get(
  '/grooming-policies',
  asyncHandler(async (_req, res) => {
    res.json({ policies: await GroomingService.listPolicies() });
  }),
);

mallRouter.post(
  '/grooming-policies',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const allowed = user.roleSlug === 'super_admin' || (user.roleLevel ?? 0) >= 80
      || user.permissions.some((p) => ['*', 'org.manage', 'settings.manage', 'attendance.manage'].includes(p));
    if (!allowed) throw ApiError.forbidden('Only authorized administrators can manage grooming checklist items.');
    const body = parseBody(
      z.object({
        itemLabel: z.string().trim().min(2).max(120),
        gender: z.enum(['male', 'female', 'other']).nullable().optional(),
        isMandatory: z.boolean().optional(),
        effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        locationId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        designationId: z.coerce.number().int().positive().nullable().optional(),
        sortOrder: z.coerce.number().int().min(0).max(999).optional(),
      }),
      req.body,
    );
    res.status(201).json(await GroomingService.createPolicy(user, body, clientIp(req)));
  }),
);

mallRouter.patch(
  '/grooming-policies/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const allowed = user.roleSlug === 'super_admin' || (user.roleLevel ?? 0) >= 80
      || user.permissions.some((p) => ['*', 'org.manage', 'settings.manage', 'attendance.manage'].includes(p));
    if (!allowed) throw ApiError.forbidden('Only authorized administrators can manage grooming checklist items.');
    const body = parseBody(
      z.object({
        itemLabel: z.string().trim().min(2).max(120).optional(),
        gender: z.enum(['male', 'female', 'other']).nullable().optional(),
        isMandatory: z.boolean().optional(),
        effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        locationId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        sortOrder: z.coerce.number().int().min(0).max(999).optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await GroomingService.updatePolicy(user, intParam(req.params.id), body, clientIp(req)));
  }),
);

mallRouter.delete(
  '/grooming-policies/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const allowed = user.roleSlug === 'super_admin' || (user.roleLevel ?? 0) >= 80
      || user.permissions.some((p) => ['*', 'org.manage', 'settings.manage', 'attendance.manage'].includes(p));
    if (!allowed) throw ApiError.forbidden('Only authorized administrators can manage grooming checklist items.');
    res.json(await GroomingService.deletePolicy(user, intParam(req.params.id), clientIp(req)));
  }),
);

mallRouter.get(
  '/attendance-register/export-daily',
  asyncHandler(async (req: AuthedRequest, res) => {
    const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
    const { buffer, filename, contentType } = await AttendanceRegisterService.exportDaily(
      currentUser(req),
      registerFilters(req.query as Record<string, string | undefined>),
      format,
      clientIp(req),
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

// ---------------------------------------------- Monthly Attendance Matrix (P/A)
mallRouter.get(
  '/attendance/monthly',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await AttendanceRegisterService.getMonthly(currentUser(req), registerFilters(req.query as Record<string, string | undefined>)));
  }),
);

mallRouter.get(
  '/attendance/monthly/export',
  asyncHandler(async (req: AuthedRequest, res) => {
    const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
    const { buffer, filename, contentType } = await AttendanceRegisterService.exportMonthly(
      currentUser(req),
      registerFilters(req.query as Record<string, string | undefined>),
      format,
      clientIp(req),
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

mallRouter.get(
  '/attendance/monthly/salary',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { buffer, filename, contentType } = await AttendanceRegisterService.exportSalary(
      currentUser(req), registerFilters(req.query as Record<string, string | undefined>), clientIp(req));
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

// ---------------------------------------------- Store Directory & Product Media
mallRouter.get(
  '/directory',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreDirectoryService.getDirectory(currentUser(req)));
  }),
);

mallRouter.post(
  '/directory/floors',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        level: z.string().trim().min(2).max(120),
        title: z.string().trim().min(2).max(180),
        description: z.string().trim().max(1000).optional(),
        imageUrl: z.string().trim().max(500).optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreDirectoryService.createFloor(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.delete(
  '/directory/floors/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreDirectoryService.deleteFloor(currentUser(req), intParam(req.params.id, 'id'), clientIp(req)));
  }),
);

mallRouter.post(
  '/directory/floors/:id/progress',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ completed: z.boolean().default(true) }), req.body);
    res.json(await StoreDirectoryService.toggleFloorProgress(currentUser(req), intParam(req.params.id, 'id'), body.completed));
  }),
);

mallRouter.post(
  '/directory/sections',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        floorId: z.coerce.number().int().positive(),
        name: z.string().trim().min(2).max(160),
        department: z.string().trim().max(160).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreDirectoryService.createSection(currentUser(req), body.floorId, body.name, clientIp(req), body.department));
  }),
);

mallRouter.patch(
  '/directory/sections/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { name, department } = parseBody(z.object({ name: z.string().trim().min(2).max(160), department: z.string().trim().max(160).nullable().optional() }), req.body);
    res.json(await StoreDirectoryService.renameSection(currentUser(req), intParam(req.params.id, 'id'), name, clientIp(req), department));
  }),
);

mallRouter.delete(
  '/directory/sections/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreDirectoryService.deleteSection(currentUser(req), intParam(req.params.id, 'id'), clientIp(req)));
  }),
);

mallRouter.post(
  '/directory/items',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        sectionId: z.coerce.number().int().positive(),
        name: z.string().trim().min(1).max(200),
        imageUrl: z.string().trim().max(500).optional(),
        videoUrl: z.string().trim().max(500).optional(),
        notes: z.string().trim().max(2000).optional(),
      }),
      req.body,
    );
    res.status(201).json(await StoreDirectoryService.createItem(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.patch(
  '/directory/items/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        name: z.string().trim().min(1).max(200).optional(),
        imageUrl: z.string().trim().max(500).nullable().optional(),
        videoUrl: z.string().trim().max(500).nullable().optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
      }),
      req.body,
    );
    res.json(await StoreDirectoryService.updateItem(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

mallRouter.delete(
  '/directory/items/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreDirectoryService.deleteItem(currentUser(req), intParam(req.params.id, 'id'), clientIp(req)));
  }),
);
