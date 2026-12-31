import { Router } from 'express';
import { z } from 'zod';
import { isValidIsoDate } from '../lib/calendar.js';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { CarryBagService } from '../services/CarryBagService.js';

/** Carry bags by size: in hand, used and received per day. The service checks the store and who may write. */
export const carryBagsRouter = Router();
carryBagsRouter.use(authenticate);

const date = z.string().refine(isValidIsoDate, 'Choose a date.');
const id = z.number().int().positive();
const many = z.number().int().min(0).max(999_999);

carryBagsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  const filters = parseBody(z.object({ locationId: z.coerce.number().int().positive().optional(), from: date.optional(), to: date.optional() }), req.query);
  res.json(await CarryBagService.view(currentUser(req), filters));
}));
carryBagsRouter.post('/', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ locationId: id, date, lines: z.array(z.object({ id, used: many.nullable().optional(), inHand: many.nullable().optional() })).min(1).max(40) }), req.body);
  res.json(await CarryBagService.save(currentUser(req), body, clientIp(req)));
}));
carryBagsRouter.post('/sizes', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ locationId: id, sizes: z.array(z.object({ name: z.string().trim().min(1).max(40), inHand: many })).min(1).max(20) }), req.body);
  res.status(201).json(await CarryBagService.addSizes(currentUser(req), body.locationId, body.sizes, clientIp(req)));
}));
carryBagsRouter.delete('/sizes/:id', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await CarryBagService.removeSize(currentUser(req), intParam(req.params.id), clientIp(req)));
}));
