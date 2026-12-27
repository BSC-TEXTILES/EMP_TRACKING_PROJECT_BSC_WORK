import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { APPROVAL_KINDS, ApprovalsService } from '../services/ApprovalsService.js';

export const approvalsRouter = Router();
approvalsRouter.use(authenticate);

approvalsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await ApprovalsService.list(currentUser(req)));
}));

approvalsRouter.post('/:kind/:id', asyncHandler(async (req: AuthedRequest, res) => {
  const kind = parseBody(z.enum(APPROVAL_KINDS), req.params.kind);
  const body = parseBody(z.object({ approve: z.boolean(), note: z.string().trim().max(255).nullable().optional() }), req.body);
  res.json(await ApprovalsService.decide(currentUser(req), kind, intParam(req.params.id), body, { ip: clientIp(req), userAgent: req.get('user-agent') ?? undefined }));
}));
