import { Router } from 'express';
import { today } from '../lib/dates.js';
import { asyncHandler, intParam } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { HeadWorkService } from '../services/HeadWorkService.js';

/** What the heads and Junior Admin Managers did on a day; the service decides who may see whom. */
export const headsWorkRouter = Router();
headsWorkRouter.use(authenticate);

const dateOf = (req: AuthedRequest) => (typeof req.query.date === 'string' && req.query.date ? req.query.date : today());
headsWorkRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadWorkService.list(currentUser(req), dateOf(req)));
}));
headsWorkRouter.get('/all', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadWorkService.work(currentUser(req), dateOf(req)));
}));
headsWorkRouter.get('/:employeeId', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await HeadWorkService.one(currentUser(req), intParam(req.params.employeeId), dateOf(req)));
}));
