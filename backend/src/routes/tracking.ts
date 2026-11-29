import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { query } from '../db/index.js';
import { ApiError, asyncHandler, clientIp, intParam, parseBody } from '../lib/http.js';
import { authenticate, currentUser, type AuthedRequest } from '../middleware/auth.js';
import { rateLimit } from '../middleware/security.js';
import {
  TrackingAgentService, batchSchema, enrollSchema, getInstallerInfo, heartbeatSchema, installerPath, listTrackingDevices, type TrackingDevice,
} from '../services/tracking/TrackingAgentService.js';
import { TrackingConfig, settingsPatchSchema } from '../services/tracking/TrackingConfig.js';
import { TrackingQueryService, canSeeOthers, deviceLive, trackingScope } from '../services/tracking/TrackingQueryService.js';
import { TrackingReportService } from '../services/tracking/TrackingReportService.js';
import { TrackingWorker } from '../services/tracking/TrackingWorker.js';
import { acknowledgeAlert } from '../services/tracking/trackingAlerts.js';
import { assertEmployeeAccess } from '../lib/scope.js';
import { toIso } from '../lib/dates.js';

type DeviceRequest = Request & { trackingDevice?: TrackingDevice };

export const trackingRouter = Router();

function deviceToken(req: Request): string | undefined {
  const auth = req.header('authorization');
  if (auth?.startsWith('Bearer bsct_')) return auth.slice(7);
  return req.header('x-device-token') ?? undefined;
}

function requireDevice(req: DeviceRequest, _res: Response, next: NextFunction): void {
  TrackingAgentService.authenticate(deviceToken(req))
    .then((device) => { req.trackingDevice = device; next(); })
    .catch(next);
}

// ------------------------------------------------------------ Agent API
// Device-token authenticated; no employee session or password is ever stored on the device.
trackingRouter.post(
  '/agent/enroll',
  rateLimit({ windowMs: 10 * 60_000, max: 20, keyPrefix: 'tracking-enroll' }),
  asyncHandler(async (req, res) => {
    res.json(await TrackingAgentService.enroll(parseBody(enrollSchema, req.body), clientIp(req)));
  }),
);

trackingRouter.post(
  '/agent/heartbeat',
  rateLimit({ windowMs: 60_000, max: 600, keyPrefix: 'tracking-heartbeat' }),
  requireDevice,
  asyncHandler(async (req: DeviceRequest, res) => {
    res.json(await TrackingAgentService.heartbeat(req.trackingDevice!, parseBody(heartbeatSchema, req.body), clientIp(req)));
  }),
);

trackingRouter.post(
  '/agent/events',
  rateLimit({ windowMs: 60_000, max: 600, keyPrefix: 'tracking-events' }),
  requireDevice,
  asyncHandler(async (req: DeviceRequest, res) => {
    res.json(await TrackingAgentService.ingest(req.trackingDevice!, parseBody(batchSchema, req.body), clientIp(req)));
  }),
);

trackingRouter.post(
  '/agent/acknowledge',
  rateLimit({ windowMs: 60_000, max: 60, keyPrefix: 'tracking-ack' }),
  requireDevice,
  asyncHandler(async (req: DeviceRequest, res) => {
    res.json(await TrackingAgentService.acknowledgeNotice(req.trackingDevice!, clientIp(req)));
  }),
);

trackingRouter.post(
  '/agent/unenroll',
  rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'tracking-unenroll' }),
  requireDevice,
  asyncHandler(async (req: DeviceRequest, res) => {
    res.json(await TrackingAgentService.unenroll(req.trackingDevice!, clientIp(req)));
  }),
);

/** Agent self-update download (device token). Only a release-grade signed installer is served. */
trackingRouter.get(
  '/agent/update/download',
  rateLimit({ windowMs: 60 * 60_000, max: 10, keyPrefix: 'tracking-update-download' }),
  requireDevice,
  asyncHandler(async (_req, res) => {
    const file = installerPath();
    if (!file || !getInstallerInfo()?.releaseGrade) throw ApiError.notFound('No release-grade signed installer is published on this server.');
    res.download(file, 'BSC-Activity-Tracker-Setup.exe');
  }),
);

// ------------------------------------------------------------- Web API
trackingRouter.use(authenticate);

trackingRouter.get(
  '/agent/download',
  asyncHandler(async (_req, res) => {
    const file = installerPath();
    if (!file) throw ApiError.notFound('The tracking agent installer has not been built on this server. See docs/TRACKING_AGENT.md.');
    res.download(file, 'BSC-Activity-Tracker-Setup.exe');
  }),
);

trackingRouter.get(
  '/agent/info',
  asyncHandler(async (_req, res) => {
    const settings = await TrackingConfig.forLocation(null);
    const installer = getInstallerInfo();
    res.json({
      latestVersion: settings.latestAgentVersion,
      minimumVersion: settings.minimumAgentVersion,
      publisher: 'BSC Textiles Pvt Ltd',
      downloadPath: '/api/tracking/agent/download',
      sha256: installer?.sha256 ?? null,
      sizeBytes: installer?.size ?? null,
      installerVersion: installer?.version ?? null,
      signature: installer ? {
        releaseGrade: installer.releaseGrade,
        signer: installer.signer,
        issuer: installer.issuer,
        timestamped: installer.timestamped,
        problems: installer.problems,
      } : null,
    });
  }),
);

/** HRMS page usage from the signed-in web app. */
trackingRouter.post(
  '/web/page',
  rateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'tracking-web-page' }),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({
      module: z.string().max(60),
      path: z.string().max(300),
      startedAt: z.string().max(40),
      endedAt: z.string().max(40),
      activeSeconds: z.number().min(0).max(86400),
    }), req.body);
    res.json(await TrackingAgentService.recordHrmsPage(currentUser(req), body));
  }),
);

trackingRouter.get(
  '/overview',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TrackingQueryService.overview(currentUser(req), {
      date: typeof req.query.date === 'string' ? req.query.date : undefined,
      location: typeof req.query.location === 'string' ? req.query.location : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      search: typeof req.query.search === 'string' ? req.query.search.slice(0, 100) : undefined,
      sort: typeof req.query.sort === 'string' ? req.query.sort : undefined,
      order: typeof req.query.order === 'string' ? req.query.order : undefined,
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 25,
    }));
  }),
);

trackingRouter.get(
  '/alerts',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TrackingWorker.alerts(currentUser(req)));
  }),
);

trackingRouter.post(
  '/alerts/:id/acknowledge',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    if (!canSeeOthers(user)) throw ApiError.forbidden('You do not have access to tracking alerts.');
    res.json(await acknowledgeAlert(user, intParam(req.params.id), await trackingScope(user), clientIp(req)));
  }),
);

trackingRouter.get(
  '/employees/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TrackingQueryService.employeeDetails(currentUser(req), intParam(req.params.id), req.query.date, clientIp(req)));
  }),
);

trackingRouter.get(
  '/devices',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    let ids: number[] | null;
    if (req.query.employeeId) {
      const id = intParam(String(req.query.employeeId), 'employeeId');
      await assertEmployeeAccess(user, id, 'activity');
      ids = [id];
    } else if (canSeeOthers(user)) {
      ids = await trackingScope(user);
    } else {
      ids = [user.id];
    }
    const rows = await listTrackingDevices(user, ids);
    const settingsByLoc = new Map<number | null, Awaited<ReturnType<typeof TrackingConfig.forLocation>>>();
    const devices = [];
    for (const row of rows) {
      const loc = row.location_id ? Number(row.location_id) : null;
      if (!settingsByLoc.has(loc)) settingsByLoc.set(loc, await TrackingConfig.forLocation(loc));
      const live = deviceLive({ ...row, device_id: row.id }, settingsByLoc.get(loc)!);
      devices.push({
        ...live,
        status: String(row.status),
        employeeName: String(row.full_name),
        employeeCode: String(row.employee_code),
        locationCode: (row.location_code as string | null) ?? null,
        registeredAt: row.registered_at,
        revokedAt: row.revoked_at,
        revokedReason: row.revoked_reason,
      });
    }
    res.json({ devices, canManage: user.permissions.includes('activity.devices.manage') });
  }),
);

/** Registration audit trail for one device: enrolment, reassignment between employees, revocation, uninstall. */
trackingRouter.get(
  '/devices/:id/history',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const deviceId = intParam(req.params.id);
    const device = await query<{ employee_id: number }>("SELECT employee_id FROM employee_devices WHERE id = ? AND registered_via = 'enrollment'", [deviceId]);
    if (!device.length) throw ApiError.notFound('Device not found.');
    await assertEmployeeAccess(user, Number(device[0].employee_id), 'activity');
    const rows = await query<Record<string, unknown>>(
      `SELECT a.id, a.action, a.created_at, a.detail, a.target_employee_id, t.full_name AS employee_name, t.employee_code, actor.full_name AS actor_name
       FROM activity_audit_logs a
       LEFT JOIN employees t ON t.id = a.target_employee_id
       LEFT JOIN employees actor ON actor.id = a.actor_id
       WHERE a.entity_type = 'employee_device' AND a.entity_id = ?
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT 200`,
      [deviceId],
    );
    res.json({
      history: rows.map((row) => {
        let detail: Record<string, unknown> = {};
        try { detail = typeof row.detail === 'string' ? JSON.parse(row.detail) : (row.detail as Record<string, unknown>) ?? {}; } catch { detail = {}; }
        return {
          id: Number(row.id),
          action: String(row.action),
          at: toIso(row.created_at as string),
          employeeId: row.target_employee_id ? Number(row.target_employee_id) : null,
          employeeName: (row.employee_name as string | null) ?? null,
          employeeCode: (row.employee_code as string | null) ?? null,
          actorName: (row.actor_name as string | null) ?? null,
          reassignedFrom: detail.reassignedFrom ? Number(detail.reassignedFrom) : null,
          agentVersion: (detail.agentVersion as string | undefined) ?? null,
        };
      }),
    });
  }),
);

trackingRouter.post(
  '/devices/:id/revoke',
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await TrackingAgentService.revokeDevice(currentUser(req), intParam(req.params.id), clientIp(req)));
  }),
);

trackingRouter.get(
  '/enrollment-codes',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    const scope = canSeeOthers(user) && user.permissions.includes('activity.devices.manage') ? await trackingScope(user) : [user.id];
    const where = scope === null ? '' : scope.length ? `AND c.employee_id IN (${scope.map(() => '?').join(',')})` : 'AND 1 = 0';
    const rows = await query<Record<string, unknown>>(
      `SELECT c.id, c.employee_id, c.code_hint, c.expires_at, c.created_at, e.full_name, e.employee_code, cb.full_name AS created_by_name
       FROM tracking_enrollment_codes c
       JOIN employees e ON e.id = c.employee_id
       LEFT JOIN employees cb ON cb.id = c.created_by
       WHERE c.used_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > NOW(3) ${where}
       ORDER BY c.created_at DESC LIMIT 200`,
      scope ?? [],
    );
    res.json({ codes: rows });
  }),
);

trackingRouter.post(
  '/enrollment-codes',
  rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'tracking-codes' }),
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({ employeeId: z.number().int().positive() }), req.body);
    res.json(await TrackingAgentService.createEnrollmentCode(currentUser(req), body.employeeId, clientIp(req)));
  }),
);

trackingRouter.delete(
  '/enrollment-codes/:id',
  asyncHandler(async (req: AuthedRequest, res) => {
    await TrackingAgentService.revokeEnrollmentCode(currentUser(req), intParam(req.params.id), clientIp(req));
    res.json({ ok: true });
  }),
);

trackingRouter.get(
  '/settings',
  asyncHandler(async (req: AuthedRequest, res) => {
    const user = currentUser(req);
    if (!user.permissions.includes('activity.policy.manage') && !user.permissions.includes('activity.view.all')) {
      throw ApiError.forbidden('You cannot view tracking settings.');
    }
    res.json({ ...(await TrackingConfig.describe(user)), canEdit: user.permissions.includes('activity.policy.manage') });
  }),
);

trackingRouter.put(
  '/settings',
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = parseBody(z.object({
      locationId: z.number().int().positive().nullable(),
      settings: settingsPatchSchema,
    }), req.body);
    res.json(await TrackingConfig.update(currentUser(req), body.locationId, body.settings, clientIp(req)));
  }),
);

trackingRouter.get(
  '/reports/export',
  rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'tracking-report' }),
  asyncHandler(async (req: AuthedRequest, res) => {
    const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
    const result = await TrackingReportService.generate(currentUser(req), {
      format,
      from: String(req.query.from ?? ''),
      to: String(req.query.to ?? ''),
      employeeId: req.query.employeeId ? intParam(String(req.query.employeeId), 'employeeId') : undefined,
      location: typeof req.query.location === 'string' ? req.query.location : undefined,
    }, clientIp(req));
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(result.buffer);
  }),
);

trackingRouter.post(
  '/retention',
  asyncHandler(async (req: AuthedRequest, res) => {
    const dryRun = req.body?.dryRun !== false;
    res.json(await TrackingWorker.retention(currentUser(req), dryRun, clientIp(req)));
  }),
);
