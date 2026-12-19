import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser } from '../middleware/auth.js';
import { TriggerRuleService } from '../services/TriggerRuleService.js';
import type { AuthedRequest } from '../middleware/auth.js';

export const triggerRulesRouter = Router();
triggerRulesRouter.use(authenticate);

const ruleSchema = z.object({
  name: z.string().trim().min(3).max(150),
  eventType: z.string().trim().min(3).max(64),
  roleSlug: z.string().trim().max(64).nullable().optional(),
  userId: z.coerce.number().int().positive().nullable().optional(),
  locationId: z.coerce.number().int().positive().nullable().optional(),
  floorId: z.coerce.number().int().positive().nullable().optional(),
  sectionId: z.coerce.number().int().positive().nullable().optional(),
  conditions: z.record(z.string(), z.unknown()).nullable().optional(),
  actions: z.array(z.string()).min(1),
  recipients: z.array(z.union([z.string(), z.number()])).optional(),
  isEnabled: z.boolean().optional(),
});

function normalize(body: z.infer<typeof ruleSchema>) {
  return {
    ...body,
    recipients: (body.recipients ?? []).map((r) => String(r)) as unknown as number[],
  };
}

triggerRulesRouter.get(
  '/',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TriggerRuleService.list(currentUser(req)));
  }),
);

triggerRulesRouter.post(
  '/',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(ruleSchema, req.body);
    res.status(201).json(await TriggerRuleService.create(currentUser(req), normalize(body), clientIp(req)));
  }),
);

triggerRulesRouter.put(
  '/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(ruleSchema, req.body);
    res.json(await TriggerRuleService.update(currentUser(req), intParam(req.params.id, 'id'), normalize(body), clientIp(req)));
  }),
);

triggerRulesRouter.delete(
  '/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TriggerRuleService.remove(currentUser(req), intParam(req.params.id, 'id'), clientIp(req)));
  }),
);
