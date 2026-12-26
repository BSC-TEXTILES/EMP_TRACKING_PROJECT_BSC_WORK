import { Router, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ApiError, asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { EmployeeMasterService, MATCH_FIELDS, type MatchField, type RecordFilters } from '../services/EmployeeMasterService.js';
import { MAX_IMPORT_ROWS } from '../services/SectionImportService.js';

/**
 * Employee Records: the 18 employee fields, Unfilled Data, import and export.
 * Permissions and location limits are enforced in EmployeeMasterService.
 */
export const employeeMasterRouter = Router();
employeeMasterRouter.use(authenticate);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function filtersFrom(q: Record<string, unknown>): RecordFilters {
  const s = (k: string) => (typeof q[k] === 'string' && q[k] !== '' ? String(q[k]) : undefined);
  const completeness = s('completeness');
  return {
    search: s('search'), bloodGroup: s('bloodGroup'), division: s('division'), shift: s('shift'),
    locationId: s('locationId'), floorId: s('floorId'), sectionId: s('sectionId'), departmentId: s('departmentId'), designationId: s('designationId'),
    completeness: completeness === 'complete' || completeness === 'incomplete' ? completeness : undefined,
    missingField: s('missingField'), sortBy: s('sortBy'), sortDir: s('sortDir') === 'desc' ? 'desc' : 'asc',
    page: q.page ? Number(q.page) : 1, pageSize: q.pageSize ? Number(q.pageSize) : 25,
  };
}

function sendFile(res: Response, out: { buffer: Buffer; filename: string; contentType: string }) {
  res.setHeader('Content-Type', out.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
  res.send(out.buffer);
}

const nullableId = z.union([z.coerce.number().int().positive(), z.null(), z.literal('')]).optional();
const nullableText = (max: number) => z.string().max(max).nullable().optional();
const recordBody = {
  joiningDate: nullableText(20),
  gender: nullableText(10),
  dateOfBirth: nullableText(20),
  panNumber: nullableText(20),
  uanNumber: nullableText(30),
  phone: nullableText(20),
  bloodGroup: nullableText(16),
  division: nullableText(80),
  shift: nullableText(24),
  locationId: nullableId,
  floorId: nullableId,
  sectionId: nullableId,
  departmentId: nullableId,
  designationId: nullableId,
};

employeeMasterRouter.get('/options', asyncHandler(async (req: AuthedRequest, res) => {
  res.json({ ...(await EmployeeMasterService.options(currentUser(req))), ...EmployeeMasterService.fields() });
}));

employeeMasterRouter.get('/summary', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeMasterService.summary(currentUser(req)));
}));

employeeMasterRouter.get('/records', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeMasterService.list(currentUser(req), filtersFrom(req.query as Record<string, unknown>)));
}));

employeeMasterRouter.get('/export', asyncHandler(async (req: AuthedRequest, res) => {
  const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
  const g = String(req.query.groupBy ?? '');
  const groupBy = g === 'location' || g === 'section' || g === 'department' ? g : undefined;
  sendFile(res, await EmployeeMasterService.exportRecords(currentUser(req), filtersFrom(req.query as Record<string, unknown>), format, groupBy));
}));

employeeMasterRouter.get('/template', asyncHandler(async (req: AuthedRequest, res) => {
  sendFile(res, await EmployeeMasterService.template(req.query.format === 'csv' ? 'csv' : 'xlsx'));
}));

employeeMasterRouter.get('/records/:id', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeMasterService.detail(currentUser(req), intParam(req.params.id)));
}));

employeeMasterRouter.post('/records', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    employeeCode: z.string().trim().min(1, 'Emp ID is required.').max(24),
    fullName: z.string().trim().min(2, 'Emp Name is required.').max(160),
    email: z.string().trim().max(190).nullable().optional(),
    ...recordBody,
  }), req.body);
  res.status(201).json(await EmployeeMasterService.create(currentUser(req), body, clientIp(req)));
}));

employeeMasterRouter.patch('/records/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    employeeCode: z.string().trim().min(1).max(24).optional(),
    fullName: z.string().trim().min(2).max(160).optional(),
    ...recordBody,
  }), req.body);
  res.json(await EmployeeMasterService.update(currentUser(req), intParam(req.params.id), body, clientIp(req)));
}));

employeeMasterRouter.post('/import/parse-file', upload.single('file'), asyncHandler(async (req: AuthedRequest, res) => {
  if (!req.file) throw ApiError.badRequest('Choose an Excel (.xlsx) or CSV file to upload.');
  res.json(await EmployeeMasterService.parseFile(currentUser(req), req.file.buffer, req.file.originalname));
}));

const importRow = z.object({
  rowNumber: z.coerce.number().int().positive().optional(),
  employeeCode: nullableText(200), fullName: nullableText(300), phone: nullableText(100), bloodGroup: nullableText(100),
  joiningDate: nullableText(100), gender: nullableText(100), dateOfBirth: nullableText(100), email: nullableText(300),
  employmentStatus: nullableText(100), panNumber: nullableText(100), uanNumber: nullableText(100),
  section: nullableText(200), location: nullableText(200), division: nullableText(200), designation: nullableText(200),
  floor: nullableText(200), department: nullableText(200), shift: nullableText(200),
});
const importScope = {
  rows: z.array(importRow).min(1, 'The file has no employee rows.').max(MAX_IMPORT_ROWS),
  defaultLocationId: z.coerce.number().int().positive().nullable().optional(),
  mode: z.enum(['skip', 'fill']).default('skip'),
  restoreRemoved: z.boolean().default(false),
  matches: z.object(Object.fromEntries(MATCH_FIELDS.map((f) => [f, z.record(z.string().max(300), z.coerce.number().int().positive()).optional()])) as Record<MatchField, z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodCoercedNumber>>>).partial().optional(),
};

/** New floors, sections, departments, designations or stores for values the file has and the masters do not. */
employeeMasterRouter.post('/import/create-values', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    items: z.array(z.object({
      field: z.enum(MATCH_FIELDS), key: z.string().max(300), name: z.string().trim().max(120), code: z.string().trim().max(24).nullable().optional(),
      locationId: z.coerce.number().int().positive().nullable().optional(), floorId: z.coerce.number().int().positive().nullable().optional(),
    })).min(1).max(200),
  }), req.body);
  res.json(await EmployeeMasterService.createImportValues(currentUser(req), body.items, clientIp(req)));
}));

employeeMasterRouter.post('/import/preview', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object(importScope), req.body);
  res.json(await EmployeeMasterService.preview(currentUser(req), body));
}));

employeeMasterRouter.post('/import', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ ...importScope, fileName: z.string().max(255).nullable().optional() }), req.body);
  res.json(await EmployeeMasterService.importRows(currentUser(req), body, clientIp(req)));
}));

employeeMasterRouter.get('/imports', asyncHandler(async (req: AuthedRequest, res) => {
  res.json({ imports: await EmployeeMasterService.importHistory(currentUser(req)) });
}));

employeeMasterRouter.get('/imports/:id/report', asyncHandler(async (req: AuthedRequest, res) => {
  sendFile(res, await EmployeeMasterService.importReport(currentUser(req), intParam(req.params.id), req.query.format === 'csv' ? 'csv' : 'xlsx'));
}));
