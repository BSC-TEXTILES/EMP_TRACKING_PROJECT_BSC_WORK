import { Router } from 'express';
import { z } from 'zod';
import { today } from '../lib/dates.js';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { HeadLocationService } from '../services/HeadLocationService.js';

export const headLocationRouter = Router();
headLocationRouter.use(authenticate);

headLocationRouter.get('/mine', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadLocationService.mine(currentUser(req)));
}));

headLocationRouter.post('/sharing', asyncHandler(async (req: AuthedRequest, res) => {
  const { on } = parseBody(z.object({ on: z.boolean() }), req.body);
  res.json(await HeadLocationService.setSharing(currentUser(req), on, clientIp(req)));
}));

headLocationRouter.post('/point', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(1_000_000).nullable().optional(),
  }), req.body);
  res.json(await HeadLocationService.record(currentUser(req), body));
}));

headLocationRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadLocationService.list(currentUser(req)));
}));

headLocationRouter.get('/:employeeId/day', asyncHandler(async (req: AuthedRequest, res) => {
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : today();
  res.json(await HeadLocationService.day(currentUser(req), intParam(req.params.employeeId), date, clientIp(req)));
}));
