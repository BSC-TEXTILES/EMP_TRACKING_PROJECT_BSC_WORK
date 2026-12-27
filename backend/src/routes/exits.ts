import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { EXIT_ITEMS, EXIT_STATUSES, ExitChecklistService } from '../services/ExitChecklistService.js';

export const exitsRouter = Router();
exitsRouter.use(authenticate);

exitsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await ExitChecklistService.list(currentUser(req)));
}));

exitsRouter.put('/:employeeId/:item', asyncHandler(async (req: AuthedRequest, res) => {
  const item = parseBody(z.enum(EXIT_ITEMS), req.params.item);
  const body = parseBody(z.object({ lastDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), status: z.enum(EXIT_STATUSES), note: z.string().trim().max(255).nullable().optional() }), req.body);
  res.json(await ExitChecklistService.set(currentUser(req), intParam(req.params.employeeId), item, body, clientIp(req)));
}));
