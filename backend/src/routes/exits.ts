import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { EmployeeRequestService } from '../services/EmployeeRequestService.js';
import { EXIT_ITEMS, EXIT_STATUSES, ExitChecklistService } from '../services/ExitChecklistService.js';

export const exitsRouter = Router();
exitsRouter.use(authenticate);

exitsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await ExitChecklistService.list(currentUser(req)));
}));

exitsRouter.get('/people', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeRequestService.canLeave(currentUser(req), typeof req.query.search === 'string' ? req.query.search.slice(0, 80) : ''));
}));
exitsRouter.post('/', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ employeeId: z.number().int().positive(), lastDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().trim().max(200).nullable().optional() }), req.body);
  res.status(201).json(await EmployeeRequestService.leaving(currentUser(req), body, clientIp(req)));
}));

exitsRouter.put('/:employeeId/:item', asyncHandler(async (req: AuthedRequest, res) => {
  const item = parseBody(z.enum(EXIT_ITEMS), req.params.item);
  const body = parseBody(z.object({ lastDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), status: z.enum(EXIT_STATUSES), note: z.string().trim().max(255).nullable().optional() }), req.body);
  res.json(await ExitChecklistService.set(currentUser(req), intParam(req.params.employeeId), item, body, clientIp(req)));
}));
