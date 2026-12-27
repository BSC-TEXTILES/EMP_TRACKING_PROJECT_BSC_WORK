import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { ApiError, asyncHandler, intParam, parseBody } from '../lib/http.js';
import { fileStorage } from '../lib/uploadStorage.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { rateLimit } from '../middleware/security.js';
import { contentDisposition } from '../services/FileService.js';
import { DOCUMENT_TYPES, EmployeeDocumentService, REQUIRED_DOCUMENTS } from '../services/EmployeeDocumentService.js';

const upload = multer({ storage: fileStorage, limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

/** Who may do what is decided in EmployeeDocumentService, for every employee and every file. */
export const employeeDocumentsRouter = Router();
employeeDocumentsRouter.use(authenticate);

const id = z.coerce.number().int().positive().optional();
const listSchema = z.object({
  search: z.string().trim().max(100).optional(),
  locationId: id,
  departmentId: id,
  sectionId: id,
  show: z.enum(['missing', 'waiting', 'complete']).optional(),
  missing: z.enum(REQUIRED_DOCUMENTS).optional(),
  sortBy: z.enum(['name_asc', 'name_desc', 'code', 'missing_first']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
});

employeeDocumentsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeDocumentService.overview(currentUser(req), parseBody(listSchema, req.query)));
}));

employeeDocumentsRouter.get('/files/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const file = await EmployeeDocumentService.open(currentUser(req), intParam(req.params.id));
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Disposition', contentDisposition(file.name, req.query.download !== '1' && file.mimeType.startsWith('image/')));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(file.absolute);
}));

employeeDocumentsRouter.patch('/files/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ status: z.enum(['verified', 'rejected']), note: z.string().max(300).nullish() }), req.body);
  res.json(await EmployeeDocumentService.check(currentUser(req), intParam(req.params.id), body.status, body.note));
}));

employeeDocumentsRouter.delete('/files/:id', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeDocumentService.remove(currentUser(req), intParam(req.params.id)));
}));

employeeDocumentsRouter.get('/:employeeId', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeDocumentService.forEmployee(currentUser(req), intParam(req.params.employeeId)));
}));

/** Empty means not filled in; spaces people type between digits are taken out. */
const typed = (pattern: RegExp, message: string) =>
  z.string().max(60).nullish().transform((v) => v?.replace(/[\s-]/g, '').toUpperCase() || null).refine((v) => v === null || pattern.test(v), message);
employeeDocumentsRouter.put('/:employeeId/bank', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    bankName: z.string().trim().max(120).nullish().transform((v) => v || null),
    accountNumber: typed(/^\d{6,20}$/, 'The account number has 6 to 20 digits.'),
    ifsc: typed(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'The IFSC has 11 letters and digits, like SBIN0001234.'),
  }), req.body);
  res.json(await EmployeeDocumentService.saveBank(currentUser(req), intParam(req.params.employeeId), body));
}));

employeeDocumentsRouter.post(
  '/:employeeId',
  rateLimit({ windowMs: 60000, max: 40, keyPrefix: 'employee-documents' }),
  (req, res, next) => {
    upload.single('file')(req, res, (error) => {
      if (!error) return next();
      const tooBig = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
      next(ApiError.badRequest(tooBig ? `The file is larger than ${config.maxUploadMb} MB.` : 'The file could not be received. Try again.'));
    });
  },
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!req.file) throw ApiError.badRequest('Choose a photo or a PDF.');
    const type = z.enum(DOCUMENT_TYPES).safeParse(req.body?.documentType);
    const employeeId = Number(req.params.employeeId);
    if (!type.success || !Number.isInteger(employeeId) || employeeId <= 0) {
      const { unlink } = await import('node:fs/promises');
      await unlink(req.file.path).catch(() => undefined);
      throw ApiError.badRequest('Choose which document this is.');
    }
    res.status(201).json(await EmployeeDocumentService.add(currentUser(req), employeeId, type.data, req.file));
  }),
);
