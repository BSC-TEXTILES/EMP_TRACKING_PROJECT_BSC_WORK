import { Router } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler, clientIp, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { rateLimit } from '../middleware/security.js';
import { BackupService } from '../services/BackupService.js';

/** Backups of the database, for the Super Admin only (checked in BackupService and here). */
export const backupsRouter = Router();
backupsRouter.use(authenticate);

backupsRouter.get('/', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await BackupService.list(currentUser(req)));
}));

backupsRouter.post('/', rateLimit({ windowMs: 60 * 60 * 1000, max: 6, keyPrefix: 'backup-create' }), asyncHandler(async (req: AuthedRequest, res) => {
  const user = currentUser(req);
  if (user.roleSlug !== 'super_admin') throw ApiError.forbidden('Only the Super Admin can use backups.');
  res.status(201).json(await BackupService.create(user.id));
}));

backupsRouter.post('/:name/download', rateLimit({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'backup-download' }), asyncHandler(async (req: AuthedRequest, res) => {
  const { password } = parseBody(z.object({ password: z.string().min(1).max(200) }), req.body);
  const file = await BackupService.open(currentUser(req), String(req.params.name), password, clientIp(req));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
  res.sendFile(file, { dotfiles: 'allow' });
}));
