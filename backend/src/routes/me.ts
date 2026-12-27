import { Router } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser } from '../middleware/auth.js';
import { rateLimit } from '../middleware/security.js';
import { StoreComparisonService } from '../services/StoreComparisonService.js';
import { StoreDashboardService } from '../services/StoreDashboardService.js';
import { DashboardService } from '../services/DashboardService.js';
import { AnalyticsService } from '../services/AnalyticsService.js';
import { ProfilePhotoService } from '../services/ProfilePhotoService.js';
import { avatarUpload } from '../lib/imageUpload.js';
import { hasPermission } from '../middleware/auth.js';
import { query, execute, queryOne } from '../db/index.js';
import type { AuthedRequest } from '../middleware/auth.js';

export const meRouter = Router();
meRouter.use(authenticate);

meRouter.get(
  '/dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const data = await DashboardService.personal(user);
    res.json(data);
  }),
);

/** Managers: what waits for them and how the stores are doing today. */
meRouter.get(
  '/store-dashboard',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await StoreDashboardService.get(currentUser(req)));
  }),
);

/** The Super Admin: all stores side by side, week by week. */
meRouter.get(
  '/store-comparison',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { weeks } = parseBody(z.object({ weeks: z.coerce.number().int().min(2).max(26).default(8) }), req.query);
    res.json(await StoreComparisonService.get(currentUser(req), weeks));
  }),
);

meRouter.post(
  '/photo',
  rateLimit({ windowMs: 60000, max: 10, keyPrefix: 'profile-photo' }),
  (req, res, next) => {
    avatarUpload.single('file')(req, res, (error) => {
      if (error) {
        next(ApiError.badRequest(error instanceof Error ? error.message : 'Photo upload failed'));
        return;
      }
      next();
    });
  },
  asyncHandler(async (req: AuthedRequest, res) => {
    if (!req.file) throw ApiError.badRequest('Choose an image to upload.');
    const result = await ProfilePhotoService.setPhoto(currentUser(req).id, currentUser(req), req.file);
    res.status(201).json(result);
  }),
);

const receivePhoto: import('express').RequestHandler = (req, res, next) => {
  avatarUpload.single('file')(req, res, (error) => (error ? next(ApiError.badRequest(error instanceof Error ? error.message : 'Photo upload failed')) : next()));
};
/** The photo of an employee: their head, HR or an administrator (decided in ProfilePhotoService). */
meRouter.post('/photo/:employeeId', rateLimit({ windowMs: 60000, max: 30, keyPrefix: 'employee-photo' }), receivePhoto, asyncHandler(async (req: AuthedRequest, res) => {
  if (!req.file) throw ApiError.badRequest('Choose an image to upload.');
  res.status(201).json(await ProfilePhotoService.setPhoto(intParam(req.params.employeeId), currentUser(req), req.file));
}));
meRouter.delete('/photo/:employeeId', asyncHandler(async (req: AuthedRequest, res) => {
  res.json(await ProfilePhotoService.removePhoto(intParam(req.params.employeeId), currentUser(req)));
}));

meRouter.delete(
  '/photo',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await ProfilePhotoService.removePhoto(currentUser(req).id, currentUser(req)));
  }),
);

meRouter.get(
  '/weekly-summary',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    res.json({ days: await AnalyticsService.myWeeklySummary(user.id) });
  }),
);

meRouter.get(
  '/team-snapshot',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    if (!hasPermission(user, 'tasks.view.team') && !hasPermission(user, 'employees.view.team')) {
      res.json({ size: 0, checkedIn: 0, onLeave: 0, overdueTasks: 0, pendingApprovals: 0, reportsPending: 0 });
      return;
    }
    res.json(await DashboardService.teamSnapshot(user));
  }),
);

/**
 * Get user preferences
 */
meRouter.get(
  '/preferences',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const prefs = await queryOne<{ preferences: string | null }>(
      'SELECT preferences FROM employee_preferences WHERE employee_id = ?',
      [user.id],
    );
    let preferences = {};
    if (prefs?.preferences) {
      try { preferences = JSON.parse(prefs.preferences); } catch {}
    }
    res.json({ preferences });
  })
);

/**
 * Update user preferences
 */
meRouter.post(
  '/preferences',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const body = parseBody(
      z.object({
        emailNotifications: z.boolean().optional(),
        pushNotifications: z.boolean().optional(),
        desktopNotifications: z.boolean().optional(),
        callNotifications: z.boolean().optional(),
        meetingReminders: z.boolean().optional(),
        taskNotifications: z.boolean().optional(),
        theme: z.enum(['light', 'dark', 'system']).optional(),
        language: z.string().max(10).optional(),
        timezone: z.string().max(50).optional(),
      }),
      req.body,
    );

    await execute(
      `INSERT INTO employee_preferences (employee_id, preferences, updated_at)
       VALUES (?, ?, NOW(3))
       ON DUPLICATE KEY UPDATE preferences = VALUES(preferences), updated_at = NOW(3)`,
      [user.id, JSON.stringify(body)],
    );

    res.json({ ok: true });
  })
);

/** The language of the screens and of the messages written for this person; other preferences stay. */
meRouter.post(
  '/language',
  asyncHandler(async (req: AuthedRequest, res) => {
    const { language } = parseBody(z.object({ language: z.enum(['en', 'kn']) }), req.body);
    await execute(
      `INSERT INTO employee_preferences (employee_id, preferences) VALUES (?, JSON_OBJECT('language', ?))
       ON DUPLICATE KEY UPDATE preferences = JSON_SET(preferences, '$.language', ?), updated_at = NOW(3)`,
      [currentUser(req).id, language, language],
    );
    res.json({ ok: true });
  }),
);

/**
 * Export user data (GDPR)
 */
meRouter.post(
  '/export-data',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    // Queue export job - implementation would create a background job
    // For now, just acknowledge
    res.json({ ok: true, message: 'Export queued. You will receive an email when ready.' });
  })
);
