import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { ShiftChangeService } from '../services/ShiftChangeService.js';

export const shiftChangesRouter = Router();
shiftChangesRouter.use(authenticate);

shiftChangesRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await ShiftChangeService.list(currentUser(req)));
}));

shiftChangesRouter.get('/options', asyncHandler(async (req: AuthedRequest, res) => {
  res.json({ mode: await ShiftChangeService.mode(currentUser(req)), shifts: await ShiftChangeService.shiftNames() });
}));

shiftChangesRouter.post('/', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    employeeId: z.coerce.number().int().positive(),
    toShift: z.string().trim().min(1).max(24),
    reason: z.string().trim().max(255).nullable().optional(),
  }), req.body);
  res.status(201).json(await ShiftChangeService.change(currentUser(req), body, clientIp(req)));
}));

shiftChangesRouter.post('/:id/review', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ approve: z.boolean(), note: z.string().trim().max(255).nullable().optional() }), req.body);
  res.json(await ShiftChangeService.review(currentUser(req), intParam(req.params.id), body, clientIp(req)));
}));

shiftChangesRouter.post('/:id/cancel', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await ShiftChangeService.cancel(currentUser(req), intParam(req.params.id), clientIp(req)));
}));
