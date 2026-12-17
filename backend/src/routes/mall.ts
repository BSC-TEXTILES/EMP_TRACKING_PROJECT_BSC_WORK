import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ApiError, asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser } from '../middleware/auth.js';
import { MallOperationsService, SOP_DEPARTMENTS } from '../services/MallOperationsService.js';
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
    res.json(await MallOperationsService.getOverview(currentUser(req)));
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
mallRouter.get(
  '/attendance-register',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(
      await MallOperationsService.getAttendanceRegister(currentUser(req), {
        date: q.date,
        locationId: q.locationId ? Number(q.locationId) : undefined,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        sectionId: q.sectionId ? Number(q.sectionId) : undefined,
        designationId: q.designationId ? Number(q.designationId) : undefined,
        search: q.search,
      }),
    );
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
              status: z.enum(['present', 'absent']),
              notes: z.string().max(255).nullable().optional(),
            }),
          )
          .min(1)
          .max(500),
      }),
      req.body,
    );
    res.json(await MallOperationsService.saveAttendanceRegister(currentUser(req), body, clientIp(req)));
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
        description: z.string().max(500).optional(),
        department: z.enum(SOP_DEPARTMENTS),
        shift: z.enum(['morning', 'night', 'both']),
        floorId: z.coerce.number().int().positive().nullable().optional(),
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
        description: z.string().max(500).nullable().optional(),
        department: z.enum(SOP_DEPARTMENTS).optional(),
        shift: z.enum(['morning', 'night', 'both']).optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        sortOrder: z.coerce.number().int().min(1).max(999).optional(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    res.json(await MallOperationsService.updateSopTask(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
  }),
);

mallRouter.get(
  '/checklist',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(
      await MallOperationsService.getChecklist(currentUser(req), {
        date: q.date,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        shift: q.shift === 'night' ? 'night' : 'morning',
        locationId: q.locationId ? Number(q.locationId) : undefined,
      }),
    );
  }),
);

mallRouter.post(
  '/checklist',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        auditDate: isoDate,
        floorId: z.coerce.number().int().positive(),
        shift: z.enum(['morning', 'night']),
        locationId: z.coerce.number().int().positive().nullable().optional(),
        managerId: z.coerce.number().int().positive().nullable().optional(),
        items: z
          .array(
            z.object({
              sopTaskId: z.coerce.number().int().positive(),
              status: z.enum(['compliant', 'need_action', 'na', 'unanswered']),
              notes: z.string().max(1000).nullable().optional(),
              responsibleEmployeeId: z.coerce.number().int().positive().nullable().optional(),
            }),
          )
          .min(1),
      }),
      req.body,
    );
    res.json(await MallOperationsService.saveChecklist(currentUser(req), body, clientIp(req)));
  }),
);

mallRouter.get(
  '/checklist/reports',
  asyncHandler(async (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json({
      reports: await MallOperationsService.listSavedReports(currentUser(req), {
        fromDate: q.fromDate,
        toDate: q.toDate,
        floorId: q.floorId ? Number(q.floorId) : undefined,
        shift: q.shift === 'night' ? 'night' : q.shift === 'morning' ? 'morning' : undefined,
        managerId: q.managerId ? Number(q.managerId) : undefined,
        locationId: q.locationId ? Number(q.locationId) : undefined,
      }),
    });
  }),
);

mallRouter.get(
  '/checklist/reports/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await MallOperationsService.getSavedReportDetail(currentUser(req), intParam(req.params.id, 'id')));
  }),
);

mallRouter.patch(
  '/checklist/items/:id/action',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        actionStatus: z.enum(['open', 'in_progress', 'resolved']),
        notes: z.string().max(1000).optional(),
      }),
      req.body,
    );
    res.json(await MallOperationsService.updateNeedActionItem(currentUser(req), intParam(req.params.id, 'id'), body, clientIp(req)));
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

// ---------------------------------------------- Monthly Attendance Matrix (P/A)
mallRouter.get(
  '/attendance/monthly',
  asyncHandler(async (req: AuthedRequest, res) => {
    const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
      ? req.query.month
      : new Date().toISOString().slice(0, 7);
    const locationId = req.query.locationId ? Number(req.query.locationId) : undefined;
    const floorId = req.query.floorId ? Number(req.query.floorId) : undefined;
    res.json(await StoreDirectoryService.getMonthlyAttendanceMatrix(currentUser(req), { month, locationId, floorId }));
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
      }),
      req.body,
    );
    res.status(201).json(await StoreDirectoryService.createSection(currentUser(req), body.floorId, body.name, clientIp(req)));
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
