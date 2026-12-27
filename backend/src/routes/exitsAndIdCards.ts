import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { EXIT_ITEMS, EXIT_STATUSES, ExitChecklistService } from '../services/ExitChecklistService.js';
import { IdCardService } from '../services/IdCardService.js';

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

export const idCardsRouter = Router();
idCardsRouter.use(authenticate);

const id = z.coerce.number().int().positive().optional();
idCardsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await IdCardService.list(currentUser(req), parseBody(z.object({ locationId: id, departmentId: id, sectionId: id, search: z.string().trim().max(80).optional() }), req.query)));
}));

idCardsRouter.get('/:employeeId/photo', asyncHandler(async (req: AuthedRequest, res) => {
  const file = await IdCardService.photo(currentUser(req), intParam(req.params.employeeId));
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(file.absolute);
}));

idCardsRouter.post('/printed', asyncHandler(async (req: AuthedRequest, res) => {
  const { employeeIds } = parseBody(z.object({ employeeIds: z.array(z.number().int().positive()).min(1).max(1000) }), req.body);
  res.json(await IdCardService.printed(currentUser(req), employeeIds, clientIp(req)));
}));
