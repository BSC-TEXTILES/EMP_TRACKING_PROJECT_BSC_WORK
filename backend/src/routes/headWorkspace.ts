import { Router, type Response } from 'express';
import { z } from 'zod';
import { ANSWER_KEYS } from '../lib/checklistAnswers.js';
import { today } from '../lib/dates.js';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { AttendanceReportService, GROUPS } from '../services/AttendanceReportService.js';
import { HEALTH_GROUPS, HealthReportService } from '../services/HealthReportService.js';
import { HeadUnitService } from '../services/HeadUnitService.js';
import { MainSectionService } from '../services/MainSectionService.js';
import { SectionHeadService } from '../services/SectionHeadService.js';
import { LISTED_KINDS, MAX_PHOTOS, PROBLEMS, SUPPORT_ANSWERS, SUPPORT_KINDS, SupportRequestService, type Problem } from '../services/SupportRequestService.js';

/** What a head changes in their own department or section. The service checks that it is theirs. */
export const myUnitRouter = Router();
myUnitRouter.use(authenticate);

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().trim().max(max).nullable().optional();
const sendFile = (res: Response, file: { buffer: Buffer; filename: string; contentType: string }) => {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.send(file.buffer);
};
const sectionName = z.string().trim().min(2).max(120);

myUnitRouter.get('/employees/:id', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadUnitService.employee(currentUser(req), intParam(req.params.id)));
}));
myUnitRouter.patch('/employees/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    fullName: z.string().trim().min(2).max(160).optional(), phone: text(20), gender: text(10), dateOfBirth: text(10), joiningDate: text(10), bloodGroup: text(4),
    panNumber: text(10), uanNumber: text(14), address: text(255), emergencyContact: text(64),
    designationId: z.number().int().positive().nullable().optional(), sectionId: z.number().int().positive().nullable().optional(),
  }).strict(), req.body);
  res.json(await HeadUnitService.updateEmployee(currentUser(req), intParam(req.params.id), body, clientIp(req)));
}));

/** One list of sections over all departments of the head. */
myUnitRouter.get('/main-sections', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await MainSectionService.overview(currentUser(req)));
}));
myUnitRouter.put('/main-sections', asyncHandler(async (req: AuthedRequest, res) => {
  const { sectionIds } = parseBody(z.object({ sectionIds: z.array(z.number().int().positive()).max(500) }), req.body);
  res.json(await MainSectionService.choose(currentUser(req), sectionIds, clientIp(req)));
}));
myUnitRouter.get('/main-sections/:id/people', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await MainSectionService.people(currentUser(req), intParam(req.params.id)));
}));

myUnitRouter.get('/:unitId/sections', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadUnitService.sections(currentUser(req), intParam(req.params.unitId)));
}));
myUnitRouter.post('/:unitId/sections', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ name: sectionName, floorId: z.number().int().positive() }), req.body);
  res.status(201).json(await HeadUnitService.addSection(currentUser(req), intParam(req.params.unitId), body, clientIp(req)));
}));
myUnitRouter.patch('/:unitId/sections/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const { name } = parseBody(z.object({ name: sectionName }), req.body);
  res.json(await HeadUnitService.renameSection(currentUser(req), intParam(req.params.unitId), intParam(req.params.id), name, clientIp(req)));
}));
myUnitRouter.post('/:unitId/sections/:id/people', asyncHandler(async (req: AuthedRequest, res) => {
  const { employeeIds } = parseBody(z.object({ employeeIds: z.array(z.number().int().positive()).min(1).max(200) }), req.body);
  res.json(await HeadUnitService.putPeople(currentUser(req), intParam(req.params.unitId), intParam(req.params.id), employeeIds, clientIp(req)));
}));

myUnitRouter.post('/:unitId/sections/:id/head', asyncHandler(async (req: AuthedRequest, res) => {
  const { employeeId } = parseBody(z.object({ employeeId: z.number().int().positive() }), req.body);
  res.status(201).json(await SectionHeadService.assignInDepartment(currentUser(req), intParam(req.params.unitId), intParam(req.params.id), employeeId, clientIp(req)));
}));
myUnitRouter.delete('/:unitId/sections/:id/head/:assignmentId', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await SectionHeadService.removeInDepartment(currentUser(req), intParam(req.params.unitId), intParam(req.params.id), intParam(req.params.assignmentId), clientIp(req)));
}));

myUnitRouter.get('/:unitId/checklist', asyncHandler(async (req: AuthedRequest, res) => {
  const { date } = parseBody(z.object({ date: day.optional() }), req.query);
  res.json(await HeadUnitService.checklist(currentUser(req), intParam(req.params.unitId), date ?? today()));
}));
myUnitRouter.post('/:unitId/checklist', asyncHandler(async (req: AuthedRequest, res) => {
  const { titles, answerType } = parseBody(z.object({ titles: z.array(z.string().trim().min(2).max(160)).min(1).max(30), answerType: z.enum(ANSWER_KEYS).optional() }), req.body);
  res.status(201).json(await HeadUnitService.addChecks(currentUser(req), intParam(req.params.unitId), titles, clientIp(req), answerType));
}));
myUnitRouter.patch('/:unitId/checklist/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ title: z.string().trim().min(2).max(160).optional(), answerType: z.enum(ANSWER_KEYS).optional(), active: z.boolean().optional() }), req.body);
  res.json(await HeadUnitService.changeCheck(currentUser(req), intParam(req.params.unitId), intParam(req.params.id), body, clientIp(req)));
}));
myUnitRouter.post('/:unitId/checklist/submit', asyncHandler(async (req: AuthedRequest, res) => {
  const { remarks } = parseBody(z.object({ remarks: text(1000) }), req.body);
  res.json(await HeadUnitService.submitChecklist(currentUser(req), intParam(req.params.unitId), remarks ?? null, clientIp(req)));
}));
myUnitRouter.post('/:unitId/checklist/reopen', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadUnitService.reopenChecklist(currentUser(req), intParam(req.params.unitId), clientIp(req)));
}));
myUnitRouter.get('/:unitId/checklist/export', asyncHandler(async (req: AuthedRequest, res) => {
  const { date, format } = parseBody(z.object({ date: day.optional(), format: z.enum(['pdf', 'xlsx']).default('pdf') }), req.query);
  sendFile(res, await HeadUnitService.exportChecklist(currentUser(req), intParam(req.params.unitId), date ?? today(), format, clientIp(req)));
}));
myUnitRouter.put('/:unitId/checklist/:id/mark', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ answer: text(255), done: z.boolean().optional(), note: text(255) }), req.body);
  res.json(await HeadUnitService.markCheck(currentUser(req), intParam(req.params.unitId), intParam(req.params.id), body));
}));

/** Attendance by section, floor or department. Everybody gets only the people they see in the register. */
export const attendanceReportsRouter = Router();
attendanceReportsRouter.use(authenticate);
const id = z.coerce.number().int().positive().optional();
const filters = z.object({
  groupBy: z.enum(GROUPS).default('section'), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), date: day.optional(),
  locationId: id, floorId: id, sectionId: id, departmentId: id, format: z.enum(['pdf', 'xlsx']).default('pdf'),
});
attendanceReportsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await AttendanceReportService.report(currentUser(req), parseBody(filters, req.query)));
}));
attendanceReportsRouter.get('/export', asyncHandler(async (req: AuthedRequest, res) => {
  const { format, ...f } = parseBody(filters, req.query);
  sendFile(res, await AttendanceReportService.export(currentUser(req), f, format, clientIp(req)));
}));
attendanceReportsRouter.get('/alerts', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await AttendanceReportService.alerts(currentUser(req)));
}));
attendanceReportsRouter.post('/alerts/:employeeId/query', asyncHandler(async (req: AuthedRequest, res) => {
  const { note } = parseBody(z.object({ note: text(500) }), req.body);
  res.status(201).json(await AttendanceReportService.askAbout(currentUser(req), intParam(req.params.employeeId), note ?? null, clientIp(req)));
}));

/** How well a store, floor, department or section is doing: one day, or a month up to today. */
export const healthReportsRouter = Router();
healthReportsRouter.use(authenticate);
const healthFilters = z.object({ groupBy: z.enum(HEALTH_GROUPS).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), date: day.optional(), format: z.enum(['pdf', 'xlsx']).default('pdf') });
healthReportsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HealthReportService.report(currentUser(req), parseBody(healthFilters, req.query)));
}));
healthReportsRouter.get('/export', asyncHandler(async (req: AuthedRequest, res) => {
  const { format, ...f } = parseBody(healthFilters, req.query);
  sendFile(res, await HealthReportService.export(currentUser(req), f, format, clientIp(req)));
}));

/** Requests to HR, the maintenance head and, for stationery, carry bags and housekeeping materials, the Junior Admin Manager. */
export const supportRequestsRouter = Router();
supportRequestsRouter.use(authenticate);
supportRequestsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await SupportRequestService.list(currentUser(req)));
}));
const idList = (max: number) => z.array(z.number().int().positive()).max(max).optional();
const oneId = z.number().int().positive().nullable().optional();
supportRequestsRouter.get('/form', asyncHandler(async (req: AuthedRequest, res) => {
  const { unitId } = parseBody(z.object({ unitId: z.coerce.number().int().positive().optional() }), req.query);
  res.json(await SupportRequestService.form(currentUser(req), unitId));
}));
/** What the Junior Admin Manager has in the store: stationery, or with kind=housekeeping the housekeeping materials. */
const listed = z.enum(LISTED_KINDS).default('stationery');
const many = z.number().int().min(0).max(99_999);
supportRequestsRouter.get('/stationery', asyncHandler(async (req: AuthedRequest, res) => {
  const { kind, locationId } = parseBody(z.object({ kind: listed, locationId: z.coerce.number().int().positive().optional() }), req.query);
  res.json(await SupportRequestService.stock(currentUser(req), kind, locationId));
}));
supportRequestsRouter.post('/stationery', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ kind: listed, locationId: z.number().int().positive(), items: z.array(z.object({ name: z.string().trim().min(2).max(80), quantity: many })).min(1).max(60) }), req.body);
  res.status(201).json(await SupportRequestService.addStock(currentUser(req), body.kind, body.locationId, body.items, clientIp(req)));
}));
supportRequestsRouter.patch('/stationery/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ quantity: many.optional(), active: z.boolean().optional() }), req.body);
  res.json(await SupportRequestService.changeStock(currentUser(req), intParam(req.params.id), body, clientIp(req)));
}));
supportRequestsRouter.post('/', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    kind: z.enum(SUPPORT_KINDS), unitId: z.number().int().positive().nullable().optional(), subject: text(200), details: text(2000), urgent: z.boolean().optional(),
    items: z.array(z.object({ name: z.string().trim().max(80).optional(), itemId: oneId, quantity: z.number().int().min(1).max(99_999) })).max(60).optional(),
    employeeIds: idList(200), floorId: oneId, sectionId: oneId, photoIds: idList(MAX_PHOTOS), problem: z.enum(Object.keys(PROBLEMS) as [Problem, ...Problem[]]).nullable().optional(),
  }), req.body);
  res.status(201).json(await SupportRequestService.create(currentUser(req), body, clientIp(req)));
}));
supportRequestsRouter.post('/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ status: z.enum([...SUPPORT_ANSWERS, 'cancelled']), note: text(500) }), req.body);
  res.json(await SupportRequestService.answer(currentUser(req), intParam(req.params.id), body, clientIp(req)));
}));
