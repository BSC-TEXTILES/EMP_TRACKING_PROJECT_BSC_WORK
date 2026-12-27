import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { EmployeeRequestService } from '../services/EmployeeRequestService.js';

export const employeeRequestsRouter = Router();
employeeRequestsRouter.use(authenticate);

employeeRequestsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeRequestService.list(currentUser(req)));
}));

employeeRequestsRouter.get('/people', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeRequestService.people(currentUser(req), intParam(String(req.query.unitId ?? '')), typeof req.query.search === 'string' ? req.query.search.slice(0, 80) : ''));
}));

employeeRequestsRouter.post('/', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    unitId: z.coerce.number().int().positive(),
    employeeId: z.coerce.number().int().positive(),
    reason: z.string().trim().max(255).nullable().optional(),
  }), req.body);
  res.status(201).json(await EmployeeRequestService.create(currentUser(req), body, clientIp(req)));
}));

employeeRequestsRouter.post('/resignation', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({
    unitId: z.coerce.number().int().positive(),
    employeeId: z.coerce.number().int().positive(),
    lastDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.string().trim().max(200).nullable().optional(),
  }), req.body);
  res.status(201).json(await EmployeeRequestService.resign(currentUser(req), body, clientIp(req)));
}));

employeeRequestsRouter.post('/:id/review', asyncHandler(async (req: AuthedRequest, res) => {
  const body = parseBody(z.object({ approve: z.boolean(), note: z.string().trim().max(255).nullable().optional() }), req.body);
  res.json(await EmployeeRequestService.review(currentUser(req), intParam(req.params.id), body, clientIp(req)));
}));

employeeRequestsRouter.post('/:id/cancel', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await EmployeeRequestService.cancel(currentUser(req), intParam(req.params.id), clientIp(req)));
}));
