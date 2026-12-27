import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { DepartmentAttendanceService } from '../services/DepartmentAttendanceService.js';

export const departmentAttendanceRouter = Router();
departmentAttendanceRouter.use(authenticate);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const statusEnum = z.enum(['present', 'holiday_present', 'absent', 'half_day', 'weekly_off', 'holiday', 'leave']);
const optInt = (v: unknown) => (v === undefined || v === '' || v === 'all' ? undefined : Number(v));

departmentAttendanceRouter.get(
  '/register',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await DepartmentAttendanceService.getRegister(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
        floorId: optInt(req.query.floorId),
        departmentId: optInt(req.query.departmentId),
        sectionId: optInt(req.query.sectionId),
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      }),
    );
  }),
);

departmentAttendanceRouter.post(
  '/mark',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        date: isoDate,
        isBulk: z.boolean().optional(),
        /** How long these marks waited on a phone without internet. */
        offlineSeconds: z.number().int().min(0).max(30 * 86_400).optional(),
        entries: z
          .array(
            z.object({
              employeeId: z.coerce.number().int().positive(),
              status: statusEnum,
              halfDaySession: z.enum(['morning', 'afternoon']).nullable().optional(),
              notes: z.string().max(255).nullable().optional(),
            }),
          )
          .min(1)
          .max(500),
      }),
      req.body,
    );
    res.json(await DepartmentAttendanceService.markAttendance(currentUser(req), body, clientIp(req)));
  }),
);

departmentAttendanceRouter.post(
  '/submit',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        date: isoDate,
        locationId: z.coerce.number().int().positive().nullable().optional(),
        floorId: z.coerce.number().int().positive().nullable().optional(),
        departmentId: z.coerce.number().int().positive().nullable().optional(),
        sectionId: z.coerce.number().int().positive().nullable().optional(),
        notes: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentAttendanceService.submitRegister(currentUser(req), body, clientIp(req)));
  }),
);

departmentAttendanceRouter.get(
  '/corrections',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({
      corrections: await DepartmentAttendanceService.listCorrections(currentUser(req), {
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
      }),
    });
  }),
);

departmentAttendanceRouter.post(
  '/corrections',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        employeeId: z.coerce.number().int().positive(),
        workDate: isoDate,
        requestedStatus: statusEnum,
        reason: z.string().trim().min(3).max(500),
      }),
      req.body,
    );
    res.status(201).json(await DepartmentAttendanceService.requestCorrection(currentUser(req), body, clientIp(req)));
  }),
);

departmentAttendanceRouter.post(
  '/corrections/:id/review',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(
      z.object({
        approve: z.boolean(),
        note: z.string().max(255).nullable().optional(),
      }),
      req.body,
    );
    res.json(await DepartmentAttendanceService.reviewCorrection(currentUser(req), intParam(req.params.id), body, clientIp(req)));
  }),
);

departmentAttendanceRouter.get(
  '/history',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await DepartmentAttendanceService.getHistory(currentUser(req), {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        employeeId: optInt(req.query.employeeId),
        departmentId: optInt(req.query.departmentId),
        sectionId: optInt(req.query.sectionId),
      }),
    );
  }),
);

departmentAttendanceRouter.get(
  '/management-summary',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(
      await DepartmentAttendanceService.getManagementSummary(currentUser(req), {
        date: typeof req.query.date === 'string' ? req.query.date : undefined,
        locationId: optInt(req.query.locationId),
      }),
    );
  }),
);
