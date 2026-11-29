import { query, queryOne } from '../../db/index.js';
import { ApiError } from '../../lib/http.js';
import { addDays, dayBounds, daysBetween, parseUtc, today } from '../../lib/dates.js';
import { allowedLocationIds, assertEmployeeAccess, visibleEmployeeIds } from '../../lib/scope.js';
import type { AuthUser } from '../AuthService.js';
import { TrackingConfig, type TrackingSettings } from './TrackingConfig.js';
import { trackingAudit } from './trackingAudit.js';

export type LiveStatus = 'active' | 'idle' | 'locked' | 'offline' | 'not_installed' | 'disabled';

export interface DayStats {
  activeSeconds: number;
  idleSeconds: number;
  lockedSeconds: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  lastActiveAt: string | null;
}

export interface SessionStats {
  count: number;
  firstStartAt: string | null;
  lastEndAt: string | null;
  open: number;
  totalSeconds: number;
}

export interface DeviceLive {
  deviceId: number;
  employeeId: number;
  deviceName: string;
  hostname: string | null;
  osName: string | null;
  osVersion: string | null;
  agentVersion: string | null;
  agentState: string | null;
  activityState: string | null;
  currentApp: string | null;
  currentBrowser: string | null;
  currentDomain: string | null;
  lastHeartbeatAt: string | null;
  lastSyncAt: string | null;
  lastEventAt: string | null;
  pendingEvents: number;
  droppedEvents: number;
  agentSyncFailures: number;
  connectionFailures: number;
  lastSyncError: string | null;
  lastSyncErrorAt: string | null;
  noticeAcknowledgedAt: string | null;
  extensionSeenAt: string | null;
  enrolledAt: string | null;
  clockSkewMs: number;
  online: boolean;
  syncError: string | null;
}

const iso = (value: unknown): string | null => (value ? parseUtc(String(value))?.toISOString() ?? null : null);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validDate(value: unknown, fallback = today()): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (/^\d{2}-\d{2}-\d{4}$/.test(trimmed)) {
    const [d, m, y] = trimmed.split('-');
    const norm = `${y}-${m}-${d}`;
    return !Number.isNaN(Date.parse(`${norm}T00:00:00Z`)) ? norm : fallback;
  }
  if (!DATE_RE.test(trimmed)) return fallback;
  const parsed = Date.parse(`${trimmed}T00:00:00Z`);
  return Number.isNaN(parsed) ? fallback : trimmed;
}

export function validRange(fromRaw: unknown, toRaw: unknown, maxDays = 31): { from: string; to: string } {
  const to = validDate(toRaw);
  const from = validDate(fromRaw, to);
  if (daysBetween(from, to) < 0) throw ApiError.badRequest('The start date must be on or before the end date.');
  if (daysBetween(from, to) >= maxDays) throw ApiError.badRequest(`Choose a range of at most ${maxDays} days.`);
  return { from, to };
}

function inList(ids: number[] | null, column: string): { sql: string; params: number[] } {
  if (ids === null) return { sql: '1 = 1', params: [] };
  if (ids.length === 0) return { sql: '1 = 0', params: [] };
  return { sql: `${column} IN (${ids.map(() => '?').join(',')})`, params: ids };
}

/** Employee ids the user may see in tracking (null = every employee). */
export async function trackingScope(user: AuthUser): Promise<number[] | null> {
  return visibleEmployeeIds(user, 'activity');
}

export function canSeeOthers(user: AuthUser): boolean {
  return user.permissions.includes('activity.view.all') || user.permissions.includes('activity.view.team');
}

/** Derives the connection/sync state of a device row. */
export function deviceLive(row: Record<string, unknown>, settings: TrackingSettings, now = Date.now()): DeviceLive {
  const lastHeartbeat = parseUtc(row.last_heartbeat_at as string | null);
  const online = Boolean(lastHeartbeat && now - lastHeartbeat.getTime() <= settings.offlineAfterSeconds * 1000)
    && row.agent_state !== 'stopped' && row.agent_state !== 'offline' && row.status !== 'revoked';
  const pending = Number(row.pending_events ?? 0);
  const lastSync = parseUtc(row.last_sync_at as string | null);
  const lastErrorAt = parseUtc(row.last_sync_error_at as string | null);
  const stuckAfterMs = Math.max(5 * 60_000, settings.syncIntervalSeconds * 10_000);
  const enrolledMs = parseUtc(row.enrolled_at as string | null)?.getTime() ?? now;
  const isFresh = (now - enrolledMs <= stuckAfterMs);
  let syncError: string | null = null;
  if (online && row.last_sync_error && lastErrorAt && now - lastErrorAt.getTime() > 2 * 60_000) {
    syncError = `Upload failing: ${String(row.last_sync_error)}`;
  } else if (online && pending > 0 && !isFresh && (!lastSync || now - lastSync.getTime() > stuckAfterMs)) {
    syncError = `${pending} event(s) waiting to upload`;
  } else if (Number(row.dropped_events ?? 0) > 0 && online) {
    syncError = `${row.dropped_events} event(s) discarded on the device (offline storage full)`;
  }
  return {
    deviceId: Number(row.device_id ?? row.id),
    employeeId: Number(row.employee_id),
    deviceName: String(row.device_name ?? row.hostname ?? 'Computer'),
    hostname: (row.hostname as string | null) ?? null,
    osName: (row.os_name as string | null) ?? null,
    osVersion: (row.os_version as string | null) ?? null,
    agentVersion: (row.agent_version as string | null) ?? null,
    agentState: (row.agent_state as string | null) ?? null,
    activityState: (row.activity_state as string | null) ?? null,
    currentApp: (row.current_app as string | null) ?? null,
    currentBrowser: (row.current_browser as string | null) ?? null,
    currentDomain: (row.current_domain as string | null) ?? null,
    lastHeartbeatAt: iso(row.last_heartbeat_at),
    lastSyncAt: iso(row.last_sync_at),
    lastEventAt: iso(row.last_event_at),
    pendingEvents: pending,
    droppedEvents: Number(row.dropped_events ?? 0),
    agentSyncFailures: Number(row.agent_sync_failures ?? 0),
    connectionFailures: Number(row.connection_failures ?? 0),
    lastSyncError: (row.last_sync_error as string | null) ?? null,
    lastSyncErrorAt: iso(row.last_sync_error_at),
    noticeAcknowledgedAt: iso(row.notice_acknowledged_at),
    extensionSeenAt: iso(row.extension_seen_at),
    enrolledAt: iso(row.enrolled_at),
    clockSkewMs: Number(row.clock_skew_ms ?? 0),
    online,
    syncError,
  };
}

/** Live status for an employee from their active enrolled devices. */
export function employeeLiveStatus(devices: DeviceLive[], settings: TrackingSettings): { status: LiveStatus; primary: DeviceLive | null } {
  if (devices.length === 0) return { status: 'not_installed', primary: null };
  const sorted = [...devices].sort((a, b) => (Date.parse(b.lastHeartbeatAt ?? '') || 0) - (Date.parse(a.lastHeartbeatAt ?? '') || 0));
  const online = sorted.filter((d) => d.online);
  const rank: Record<string, number> = { active: 3, idle: 2, locked: 1 };
  const primary = online.sort((a, b) => (rank[b.activityState ?? ''] ?? 0) - (rank[a.activityState ?? ''] ?? 0))[0] ?? sorted[0];
  if (!settings.trackingEnabled) return { status: 'disabled', primary };
  if (!primary.online) return { status: 'offline', primary };
  if (primary.agentState === 'disabled') return { status: 'disabled', primary };
  const state = primary.activityState;
  return { status: state === 'idle' ? 'idle' : state === 'locked' ? 'locked' : state === 'active' ? 'active' : 'offline', primary };
}

/**
 * Observed active/idle/locked seconds per employee per IST date — the single source for
 * every view and report. Intervals are clipped at IST midnight, so an interval (or a
 * session) that crosses midnight is split between the two days by its actual overlap.
 */
export async function dayStats(employeeIds: number[] | null, from: string, to: string): Promise<Map<number, Map<string, DayStats>>> {
  const scope = inList(employeeIds, 'employee_id');
  const out = new Map<number, Map<string, DayStats>>();
  if (employeeIds !== null && employeeIds.length === 0) return out;
  for (const date of dateList(from, to)) {
    const { start, end } = dayBounds(date);
    // Intervals are at most ~65 min long, so only rows whose start date is this day or the
    // previous one can overlap it; the work_date filter keeps the query on its index.
    const rows = await query<Record<string, unknown>>(
      `SELECT employee_id,
              SUM(CASE WHEN state = 'active' THEN TIMESTAMPDIFF(MICROSECOND, GREATEST(started_at, ?), LEAST(ended_at, ?)) ELSE 0 END) / 1000000 AS active_s,
              SUM(CASE WHEN state = 'idle' THEN TIMESTAMPDIFF(MICROSECOND, GREATEST(started_at, ?), LEAST(ended_at, ?)) ELSE 0 END) / 1000000 AS idle_s,
              SUM(CASE WHEN state = 'locked' THEN TIMESTAMPDIFF(MICROSECOND, GREATEST(started_at, ?), LEAST(ended_at, ?)) ELSE 0 END) / 1000000 AS locked_s,
              MIN(GREATEST(started_at, ?)) AS first_seen,
              MAX(LEAST(ended_at, ?)) AS last_seen,
              MAX(CASE WHEN state = 'active' THEN LEAST(ended_at, ?) END) AS last_active
       FROM tracking_events
       WHERE event_type = 'activity' AND work_date BETWEEN ? AND ? AND started_at < ? AND ended_at > ? AND ${scope.sql}
       GROUP BY employee_id`,
      [start, end, start, end, start, end, start, end, end, addDays(date, -1), date, end, start, ...scope.params],
    );
    for (const row of rows) {
      const id = Number(row.employee_id);
      if (!out.has(id)) out.set(id, new Map());
      out.get(id)!.set(date, {
        activeSeconds: Math.max(0, Math.round(Number(row.active_s ?? 0))),
        idleSeconds: Math.max(0, Math.round(Number(row.idle_s ?? 0))),
        lockedSeconds: Math.max(0, Math.round(Number(row.locked_s ?? 0))),
        firstSeenAt: iso(row.first_seen),
        lastSeenAt: iso(row.last_seen),
        lastActiveAt: iso(row.last_active),
      });
    }
  }
  return out;
}

export interface SessionRow {
  id: number;
  employeeId: number;
  deviceId: number;
  deviceName: string;
  startedAt: string;
  endedAt: string | null;
  lastSeenAt: string;
  endReason: string | null;
}

/** Agent sessions that overlap an IST date (including ones started the previous day). */
export async function sessionsOverlapping(employeeIds: number[] | null, date: string): Promise<Map<number, SessionRow[]>> {
  const out = new Map<number, SessionRow[]>();
  if (employeeIds !== null && employeeIds.length === 0) return out;
  const scope = inList(employeeIds, 's.employee_id');
  const { start, end } = dayBounds(date);
  const rows = await query<Record<string, unknown>>(
    `SELECT s.id, s.employee_id, s.device_id, d.device_name, s.started_at, s.ended_at, s.last_seen_at, s.end_reason
     FROM tracking_sessions s JOIN employee_devices d ON d.id = s.device_id
     WHERE s.started_at < ? AND COALESCE(s.ended_at, s.last_seen_at) >= ? AND ${scope.sql}
     ORDER BY s.started_at, s.id`,
    [end, start, ...scope.params],
  );
  for (const row of rows) {
    const id = Number(row.employee_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push({
      id: Number(row.id),
      employeeId: id,
      deviceId: Number(row.device_id),
      deviceName: String(row.device_name ?? 'Computer'),
      startedAt: iso(row.started_at)!,
      endedAt: iso(row.ended_at),
      lastSeenAt: iso(row.last_seen_at)!,
      endReason: (row.end_reason as string | null) ?? null,
    });
  }
  return out;
}

/** Session end reasons that are NOT a logout: the device simply stopped reporting. */
const NOT_A_LOGOUT = new Set(['heartbeat_lost']);

export type LogoutState = 'logged_out' | 'logged_in' | 'disconnected' | 'continued' | 'none';

export interface LoginSummary {
  /** Actual start of the first session overlapping the day (may be on the previous day). */
  loginAt: string | null;
  /** Actual logout recorded by the agent (session_end / uninstall / revoke) — never inferred. */
  logoutAt: string | null;
  /** Last contact before the heartbeat was lost (not a logout). */
  disconnectedAt: string | null;
  logoutState: LogoutState;
  /** Signed-in wall-clock seconds inside this day (sessions clipped to the day and to "now"). */
  sessionSeconds: number;
  sessionCount: number;
}

/**
 * Login/logout for one employee and day from recorded sessions only.
 *  - logged_in:    a session is still open and the day is today
 *  - continued:    historical day whose last session was still open at the day's end
 *  - disconnected: the last session closed because heartbeats stopped (no logout event)
 *  - logged_out:   every session ended with a real end event; logoutAt is that event
 */
export function summariseLogins(sessions: SessionRow[], date: string, nowMs = Date.now(), firstActivityAt?: string | null): LoginSummary {
  if (sessions.length === 0) return { loginAt: null, logoutAt: null, disconnectedAt: null, logoutState: 'none', sessionSeconds: 0, sessionCount: 0 };
  const { start, end } = dayBounds(date);
  const dayStart = parseUtc(start)!.getTime();
  const dayEnd = parseUtc(end)!.getTime();
  const isToday = date === today();
  const ms = (v: string | null) => (v ? Date.parse(v) : Number.NaN);
  let sessionSeconds = 0;
  for (const s of sessions) {
    const from = Math.max(ms(s.startedAt), dayStart);
    const until = Math.min(s.endedAt ? ms(s.endedAt) : (isToday ? nowMs : ms(s.lastSeenAt)), dayEnd, nowMs);
    if (until > from) sessionSeconds += Math.round((until - from) / 1000);
  }
  const sessionsOnDay = sessions.filter((s) => {
    const t = ms(s.startedAt);
    return t >= dayStart && t < dayEnd;
  });
  const loginAt = sessionsOnDay.length > 0
    ? sessionsOnDay.map((s) => s.startedAt).sort()[0]
    : (firstActivityAt ?? (sessions.length > 0 ? sessions.map((s) => s.startedAt).sort()[0] : null));
  const open = sessions.filter((s) => !s.endedAt);
  const ended = sessions.filter((s) => s.endedAt).sort((a, b) => ms(a.endedAt) - ms(b.endedAt));
  const lastEnded = ended[ended.length - 1] ?? null;
  let logoutState: LogoutState;
  let logoutAt: string | null = null;
  let disconnectedAt: string | null = null;
  if (open.length > 0) {
    logoutState = isToday ? 'logged_in' : 'continued';
  } else if (lastEnded && ms(lastEnded.endedAt) >= dayEnd) {
    logoutState = 'continued';
  } else if (lastEnded && NOT_A_LOGOUT.has(lastEnded.endReason ?? '')) {
    logoutState = 'disconnected';
    disconnectedAt = lastEnded.endedAt;
  } else {
    logoutState = 'logged_out';
    logoutAt = lastEnded?.endedAt ?? null;
  }
  return { loginAt, logoutAt, disconnectedAt, logoutState, sessionSeconds, sessionCount: sessions.length };
}

/** First HRMS web sign-in / last sign-out per employee per date (Asia/Kolkata day). */
async function hrmsLogins(employeeIds: number[] | null, from: string, to: string) {
  const scope = inList(employeeIds, 'employee_id');
  const start = dayBounds(from).start;
  const end = dayBounds(to).end;
  const rows = await query<Record<string, unknown>>(
    `SELECT employee_id, DATE_FORMAT(CONVERT_TZ(login_at, '+00:00', '+05:30'), '%Y-%m-%d') AS d, MIN(login_at) AS first_login,
            MAX(logout_at) AS last_logout, SUM(logout_at IS NULL) AS open_n
     FROM employee_login_audit
     WHERE login_at >= ? AND login_at < ? AND ${scope.sql}
     GROUP BY employee_id, d`,
    [start, end, ...scope.params],
  ).catch(() => []);
  const out = new Map<string, { firstLogin: string | null; lastLogout: string | null }>();
  for (const row of rows) {
    // A day with a still-open web session has no final sign-out yet.
    out.set(`${row.employee_id}|${row.d}`, { firstLogin: iso(row.first_login), lastLogout: Number(row.open_n ?? 0) > 0 ? null : iso(row.last_logout) });
  }
  return out;
}

/** Active enrolled devices with their live state, grouped by employee. */
export async function devicesByEmployee(employeeIds: number[] | null, includeRevoked = false): Promise<Map<number, Record<string, unknown>[]>> {
  const scope = inList(employeeIds, 'd.employee_id');
  const rows = await query<Record<string, unknown>>(
    `SELECT d.id AS device_id, d.employee_id, d.device_name, d.hostname, d.os_name, d.os_version, d.agent_version, d.status,
            d.registered_at, d.revoked_at, d.revoked_reason,
            s.agent_state, s.activity_state, s.current_app, s.current_browser, s.current_domain, s.last_heartbeat_at, s.last_sync_at,
            s.last_event_at, s.pending_events, s.dropped_events, s.agent_sync_failures, s.connection_failures, s.last_sync_error,
            s.last_sync_error_at, s.notice_acknowledged_at, s.extension_seen_at, s.enrolled_at, s.clock_skew_ms
     FROM employee_devices d
     LEFT JOIN tracking_device_status s ON s.device_id = d.id
     WHERE d.registered_via = 'enrollment' ${includeRevoked ? '' : "AND d.status = 'active'"} AND ${scope.sql}`,
    scope.params,
  );
  const out = new Map<number, Record<string, unknown>[]>();
  for (const row of rows) {
    const id = Number(row.employee_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push(row);
  }
  return out;
}

export interface LiveExtension { state: 'active' | 'idle'; seconds: number; maxSeconds: number }

/**
 * Live (not yet uploaded) time for a connected device: the seconds between the end of the
 * last recorded interval and the server's current time, in the device's current heartbeat
 * state. It is capped at the offline threshold so a stalled upload is never extrapolated,
 * and it is reported separately so every figure stays traceable (recorded + live part).
 */
export function liveExtension(
  primary: DeviceLive | null,
  settings: TrackingSettings,
  lastRecordedEnd: string | null,
  openSessionStart: string | null,
  date: string,
  nowMs = Date.now(),
): LiveExtension | null {
  if (date !== today() || !primary?.online || !settings.trackingEnabled) return null;
  const state = primary.activityState === 'active' ? 'active'
    : primary.activityState === 'idle' || primary.activityState === 'locked' ? 'idle' : null;
  if (!state) return null;
  const base = Date.parse(lastRecordedEnd ?? openSessionStart ?? '');
  if (Number.isNaN(base)) return null;
  const dayStart = parseUtc(dayBounds(date).start)!.getTime();
  const maxSeconds = settings.offlineAfterSeconds;
  const seconds = Math.max(0, Math.min(maxSeconds, Math.round((nowMs - Math.max(base, dayStart)) / 1000)));
  return { state, seconds, maxSeconds };
}

export interface OverviewFilters {
  date?: string;
  location?: string;
  status?: string;
  search?: string;
  sort?: string;
  order?: string;
  page?: number;
  pageSize?: number;
}

export interface OverviewItem {
  id: number; employeeCode: string; fullName: string; photoUrl: string | null; designation: string | null; department: string | null;
  locationId: number | null; locationCode: string | null; locationName: string | null;
  device: { id: number; name: string; os: string; agentVersion: string | null; online: boolean } | null;
  deviceCount: number;
  /** Device (agent) session login — the actual session start, possibly on the previous day. */
  loginAt: string | null;
  logoutAt: string | null;
  disconnectedAt: string | null;
  logoutState: LogoutState;
  /** HRMS web sign-in/out, shown only as a labelled fallback when there is no device session. */
  hrmsLoginAt: string | null;
  hrmsLogoutAt: string | null;
  /** Active + idle (idle includes locked-screen time). Includes the live part when present. */
  totalSeconds: number;
  activeSeconds: number;
  idleSeconds: number;
  lockedSeconds: number;
  sessionSeconds: number;
  live: LiveExtension | null;
  hasData: boolean;
  lastActivityAt: string | null;
  status: LiveStatus; currentApp: string | null; currentDomain: string | null; lastHeartbeatAt: string | null;
  syncError: string | null; trackingEnabled: boolean;
}

const STATUS_FILTERS = ['all', 'active', 'idle', 'locked', 'offline', 'not_installed', 'sync_error', 'disabled'] as const;

export const TrackingQueryService = {
  async overview(user: AuthUser, filters: OverviewFilters) {
    if (!canSeeOthers(user)) throw ApiError.forbidden('You do not have access to organisation activity tracking.');
    const todayDate = today();
    const requested = validDate(filters.date, todayDate);
    // A future date has no activity; never present today's live data under another date.
    const date = requested > todayDate ? todayDate : requested;
    const isToday = date === todayDate;
    const scope = await trackingScope(user);
    const scopeSql = inList(scope, 'e.id');
    const allowedLocations = await allowedLocationIds(user);
    const employees = await query<Record<string, unknown>>(
      `SELECT e.id, e.employee_code, e.full_name, e.photo_url, e.location_id, l.code AS location_code, l.name AS location_name,
              dp.name AS department_name, dg.title AS designation_title
       FROM employees e
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN departments dp ON dp.id = e.department_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       WHERE e.status = 'active' AND ${scopeSql.sql}`,
      scopeSql.params,
    );
    const ids = employees.map((row) => Number(row.id));
    const [stats, sessions, logins, devices] = await Promise.all([
      dayStats(ids, date, date), sessionsOverlapping(ids, date), hrmsLogins(ids, date, date), devicesByEmployee(ids),
    ]);
    const settingsCache = new Map<number | null, TrackingSettings>();
    const settingsFor = async (locationId: number | null) => {
      if (!settingsCache.has(locationId)) settingsCache.set(locationId, await TrackingConfig.forLocation(locationId));
      return settingsCache.get(locationId)!;
    };
    const now = Date.now();
    const items: OverviewItem[] = [];
    for (const row of employees) {
      const id = Number(row.id);
      const locationId = row.location_id ? Number(row.location_id) : null;
      const settings = await settingsFor(locationId);
      const live = (devices.get(id) ?? []).map((d) => deviceLive(d, settings, now));
      const { status, primary } = employeeLiveStatus(live, settings);
      const day = stats.get(id)?.get(date);
      const daySessions = sessions.get(id) ?? [];
      const loginInfo = summariseLogins(daySessions, date, now, day?.firstSeenAt ?? null);
      const login = logins.get(`${id}|${date}`);
      const syncError = live.map((d) => d.syncError).find(Boolean) ?? null;
      const openSession = daySessions.find((s) => !s.endedAt && s.deviceId === primary?.deviceId);
      const extension = liveExtension(primary, settings, day?.lastSeenAt ?? null, openSession?.startedAt ?? null, date, now);
      const activeSeconds = (day?.activeSeconds ?? 0) + (extension?.state === 'active' ? extension.seconds : 0);
      const idleSeconds = (day?.idleSeconds ?? 0) + (day?.lockedSeconds ?? 0) + (extension?.state === 'idle' ? extension.seconds : 0);
      const liveActiveAt = isToday && primary?.online && primary.activityState === 'active' ? primary.lastHeartbeatAt : null;
      const lastActivity = [day?.lastActiveAt, liveActiveAt].filter(Boolean).sort().pop() ?? null;
      // Only agent-recorded activity or sessions count as tracking data (HRMS page views do not).
      const hasData = Boolean(day || daySessions.length > 0 || extension);
      items.push({
        id,
        employeeCode: String(row.employee_code),
        fullName: String(row.full_name),
        photoUrl: (row.photo_url as string | null) ?? null,
        designation: (row.designation_title as string | null) ?? null,
        department: (row.department_name as string | null) ?? null,
        locationId,
        locationCode: (row.location_code as string | null) ?? null,
        locationName: (row.location_name as string | null) ?? null,
        device: primary ? { id: primary.deviceId, name: primary.deviceName, os: [primary.osName, primary.osVersion].filter(Boolean).join(' '), agentVersion: primary.agentVersion, online: primary.online } : null,
        deviceCount: live.length,
        loginAt: loginInfo.loginAt,
        logoutAt: loginInfo.logoutAt,
        disconnectedAt: loginInfo.disconnectedAt,
        logoutState: loginInfo.logoutState,
        hrmsLoginAt: login?.firstLogin ?? null,
        hrmsLogoutAt: login?.lastLogout ?? null,
        totalSeconds: activeSeconds + idleSeconds,
        activeSeconds,
        idleSeconds,
        lockedSeconds: day?.lockedSeconds ?? 0,
        sessionSeconds: loginInfo.sessionSeconds,
        live: extension,
        hasData,
        lastActivityAt: lastActivity,
        status,
        currentApp: isToday && (status === 'active' || status === 'idle') ? primary?.currentApp ?? null : null,
        currentDomain: isToday && (status === 'active' || status === 'idle') ? primary?.currentDomain ?? null : null,
        lastHeartbeatAt: primary?.lastHeartbeatAt ?? null,
        syncError,
        trackingEnabled: settings.trackingEnabled,
      });
    }

    const locationFilter = (filters.location ?? 'all').toUpperCase();
    const search = (filters.search ?? '').trim().toLowerCase();
    const searched = items.filter((item) => !search
      || item.fullName.toLowerCase().includes(search)
      || item.employeeCode.toLowerCase().includes(search)
      || (item.device?.name ?? '').toLowerCase().includes(search)
      || (item.locationCode ?? '').toLowerCase() === search
      || (item.locationName ?? '').toLowerCase().includes(search));
    const locationCodes = new Map<string, number>();
    for (const item of searched) if (item.locationCode) locationCodes.set(item.locationCode, (locationCodes.get(item.locationCode) ?? 0) + 1);
    const byLocation = locationFilter === 'ALL' ? searched : searched.filter((item) => item.locationCode === locationFilter);
    const counts = {
      all: byLocation.length,
      active: byLocation.filter((i) => i.status === 'active').length,
      idle: byLocation.filter((i) => i.status === 'idle').length,
      locked: byLocation.filter((i) => i.status === 'locked').length,
      offline: byLocation.filter((i) => i.status === 'offline').length,
      not_installed: byLocation.filter((i) => i.status === 'not_installed').length,
      sync_error: byLocation.filter((i) => i.syncError).length,
      disabled: byLocation.filter((i) => i.status === 'disabled').length,
    };
    const statusFilter = (STATUS_FILTERS as readonly string[]).includes(String(filters.status)) ? String(filters.status) : 'all';
    const filtered = byLocation.filter((item) => statusFilter === 'all'
      || (statusFilter === 'sync_error' ? Boolean(item.syncError) : item.status === statusFilter));

    const statusRank: Record<string, number> = { active: 0, idle: 1, locked: 2, offline: 3, disabled: 4, not_installed: 5 };
    const sort = filters.sort ?? 'status';
    const dir = filters.order === 'desc' ? -1 : 1;
    const cmp = (a: OverviewItem, b: OverviewItem): number => {
      const str = (x: string | null | undefined, y: string | null | undefined) => (x ?? '').localeCompare(y ?? '');
      const time = (x: string | null, y: string | null) => (Date.parse(x ?? '') || 0) - (Date.parse(y ?? '') || 0);
      switch (sort) {
        case 'name': return str(a.fullName, b.fullName);
        case 'code': return str(a.employeeCode, b.employeeCode);
        case 'location': return str(a.locationCode, b.locationCode) || str(a.fullName, b.fullName);
        case 'device': return str(a.device?.name, b.device?.name);
        case 'login': return time(a.loginAt ?? a.hrmsLoginAt, b.loginAt ?? b.hrmsLoginAt);
        case 'logout': return time(a.logoutAt ?? a.disconnectedAt, b.logoutAt ?? b.disconnectedAt);
        case 'total': return a.totalSeconds - b.totalSeconds;
        case 'active': return a.activeSeconds - b.activeSeconds;
        case 'idle': return a.idleSeconds - b.idleSeconds;
        case 'lastActivity': return time(a.lastActivityAt, b.lastActivityAt);
        default: return (statusRank[a.status] - statusRank[b.status]) || str(a.fullName, b.fullName);
      }
    };
    filtered.sort((a, b) => (cmp(a, b) * dir) || a.fullName.localeCompare(b.fullName));
    const pageSize = Math.min(100, Math.max(5, Number(filters.pageSize) || 25));
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(totalPages, Math.max(1, Number(filters.page) || 1));

    // Only locations configured in the database and permitted to this user are listed.
    const locations = (await query<{ id: number; code: string; name: string }>(
      "SELECT id, code, name FROM locations WHERE code <> 'ALL' ORDER BY FIELD(code,'BEL','DAV','SHI','HQ'), name",
    )).filter((loc) => allowedLocations === null || allowedLocations.includes(Number(loc.id)))
      .map((loc) => ({ id: Number(loc.id), code: loc.code, name: loc.name, count: locationCodes.get(loc.code) ?? 0 }));

    return {
      date,
      today: todayDate,
      isToday,
      serverTime: new Date(now).toISOString(),
      counts,
      locations,
      totals: {
        activeSeconds: byLocation.reduce((sum, i) => sum + i.activeSeconds, 0),
        idleSeconds: byLocation.reduce((sum, i) => sum + i.idleSeconds, 0),
        totalSeconds: byLocation.reduce((sum, i) => sum + i.totalSeconds, 0),
      },
      items: filtered.slice((page - 1) * pageSize, page * pageSize),
      pagination: { page, pageSize, total, totalPages },
    };
  },

  async employeeDetails(user: AuthUser, employeeId: number, dateRaw: unknown, ip?: string) {
    await assertEmployeeAccess(user, employeeId, 'activity');
    const todayDate = today();
    const requested = validDate(dateRaw, todayDate);
    const date = requested > todayDate ? todayDate : requested;
    const employee = await queryOne<Record<string, unknown>>(
      `SELECT e.id, e.employee_code, e.full_name, e.email, e.photo_url, e.status, e.location_id, l.code AS location_code, l.name AS location_name,
              dp.name AS department_name, dg.title AS designation_title, m.full_name AS manager_name
       FROM employees e
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN departments dp ON dp.id = e.department_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN employees m ON m.id = e.manager_id
       WHERE e.id = ?`,
      [employeeId],
    );
    if (!employee) throw ApiError.notFound('Employee not found.');
    const settings = await TrackingConfig.forLocation(employee.location_id ? Number(employee.location_id) : null);
    const allDevices = (await devicesByEmployee([employeeId], true)).get(employeeId) ?? [];
    const activeDevices = allDevices.filter((d) => d.status === 'active');
    const liveActive = activeDevices.map((d) => deviceLive(d, settings));
    const { status, primary } = employeeLiveStatus(liveActive, settings);
    const [day, sync] = await Promise.all([buildDay(employeeId, date, settings, primary), syncHistory(employeeId, 50)]);
    if (user.id !== employeeId) {
      await trackingAudit(user.id, 'tracking.details_viewed', employeeId, 'employee', employeeId, { date }, ip);
    }
    return {
      date,
      today: todayDate,
      isToday: date === todayDate,
      serverTime: new Date().toISOString(),
      employee: {
        id: Number(employee.id),
        employeeCode: String(employee.employee_code),
        fullName: String(employee.full_name),
        photoUrl: (employee.photo_url as string | null) ?? null,
        designation: (employee.designation_title as string | null) ?? null,
        department: (employee.department_name as string | null) ?? null,
        manager: (employee.manager_name as string | null) ?? null,
        locationCode: (employee.location_code as string | null) ?? null,
        locationName: (employee.location_name as string | null) ?? null,
      },
      tracking: {
        status,
        enabled: settings.trackingEnabled,
        appTracking: settings.appTrackingEnabled,
        websiteTracking: settings.websiteTrackingEnabled,
        idleThresholdSeconds: settings.idleThresholdSeconds,
        latestAgentVersion: settings.latestAgentVersion,
        currentApp: primary?.online ? primary.currentApp : null,
        currentDomain: primary?.online ? primary.currentDomain : null,
      },
      devices: allDevices.map((row) => ({
        ...deviceLive(row, settings),
        registrationStatus: String(row.status),
        registeredAt: iso(row.registered_at),
        revokedAt: iso(row.revoked_at),
        revokedReason: (row.revoked_reason as string | null) ?? null,
        outdated: Boolean(row.agent_version && compareVer(String(row.agent_version), settings.minimumAgentVersion) < 0),
      })),
      ...day,
      syncHistory: sync,
    };
  },
};

function compareVer(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0) ? 1 : -1;
  return 0;
}

interface Interval { start: number; end: number; state: 'active' | 'idle' | 'locked'; app: string | null; process: string | null; browser: string | null; domain: string | null; deviceId: number | null }

/**
 * Everything about one employee on one IST date, derived only from recorded rows:
 * summary, application and website usage, sessions, gaps and the timeline. Intervals that
 * cross midnight are clipped to the day. Nothing is estimated except the clearly flagged
 * live part (time since the last uploaded interval for a connected device, today only).
 */
export async function buildDay(employeeId: number, date: string, settings: TrackingSettings, primary?: DeviceLive | null, nowMs = Date.now()) {
  const bounds = dayBounds(date);
  const dayStart = parseUtc(bounds.start)!.getTime();
  const dayEnd = parseUtc(bounds.end)!.getTime();

  const intervalsRaw = await query<Record<string, unknown>>(
    `SELECT started_at, ended_at, state, app_name, process_name, browser, domain, device_id, event_type
     FROM tracking_events
     WHERE employee_id = ? AND event_type IN ('activity','web') AND started_at < ? AND ended_at > ?
     ORDER BY started_at, id`,
    [employeeId, bounds.end, bounds.start],
  );
  const pointRaw = await query<Record<string, unknown>>(
    `SELECT event_type, source, started_at, ended_at, duration_seconds, app_name, detail, device_id
     FROM tracking_events
     WHERE employee_id = ? AND event_type NOT IN ('activity','web') AND started_at >= ? AND started_at < ?
     ORDER BY started_at, id
     LIMIT 3000`,
    [employeeId, bounds.start, bounds.end],
  );
  const sessionRows = (await sessionsOverlapping([employeeId], date)).get(employeeId) ?? [];
  const logins = await query<Record<string, unknown>>(
    'SELECT login_at, logout_at, browser, os, logout_reason FROM employee_login_audit WHERE employee_id = ? AND login_at >= ? AND login_at < ? ORDER BY login_at',
    [employeeId, bounds.start, bounds.end],
  ).catch(() => []);

  const ms = (value: unknown) => parseUtc(String(value))?.getTime() ?? 0;
  const clipStart = (value: unknown) => Math.max(ms(value), dayStart);
  const clipEnd = (value: unknown) => Math.min(ms(value), dayEnd);
  const activity: Interval[] = intervalsRaw
    .filter((row) => row.event_type === 'activity')
    .map((row) => ({
      start: clipStart(row.started_at), end: clipEnd(row.ended_at), state: row.state as Interval['state'],
      app: (row.app_name as string | null) ?? null, process: (row.process_name as string | null) ?? null, browser: (row.browser as string | null) ?? null, domain: (row.domain as string | null) ?? null,
      deviceId: row.device_id ? Number(row.device_id) : null,
    }))
    .filter((i) => i.end > i.start);
  const webOnly = intervalsRaw.filter((row) => row.event_type === 'web').map((row) => ({
    start: clipStart(row.started_at), end: clipEnd(row.ended_at), browser: (row.browser as string | null) ?? null, domain: (row.domain as string | null) ?? null,
  })).filter((w) => w.end > w.start);

  const total = { active: 0, idle: 0, locked: 0 };
  for (const i of activity) total[i.state] += (i.end - i.start) / 1000;
  total.active = Math.round(total.active);
  total.idle = Math.round(total.idle);
  total.locked = Math.round(total.locked);

  // Continuous runs of one state (gaps of up to 10 s are treated as continuous).
  const runs: { state: Interval['state']; start: number; end: number }[] = [];
  for (const i of activity) {
    const last = runs[runs.length - 1];
    if (last && last.state === i.state && i.start - last.end <= 10_000) last.end = Math.max(last.end, i.end);
    else runs.push({ state: i.state, start: i.start, end: i.end });
  }
  const longest = (state: Interval['state']) => runs.filter((r) => r.state === state)
    .reduce<{ start: number; end: number } | null>((best, r) => (!best || r.end - r.start > best.end - best.start ? r : best), null);

  // Untracked gaps inside the observed span: device off, asleep, offline without agent, or agent closed.
  const gaps: { start: string; end: string; seconds: number; reason: string }[] = [];
  const sorted = [...activity].sort((a, b) => a.start - b.start);
  let cursor = sorted[0]?.end ?? 0;
  const pointTimes = pointRaw.map((row) => ({ type: String(row.event_type), at: ms(row.started_at) }));
  for (const i of sorted.slice(1)) {
    if (i.start - cursor > 120_000) {
      const inside = pointTimes.filter((p) => p.at >= cursor - 5000 && p.at <= i.start + 5000).map((p) => p.type);
      const reason = inside.includes('suspend') ? 'Computer asleep'
        : inside.includes('session_end') || inside.includes('agent_stop') ? 'Signed out / agent stopped'
          : inside.includes('tracking_disabled') ? 'Tracking disabled'
            : inside.includes('device_offline') ? 'Device offline (no heartbeat)'
              : 'No data recorded';
      gaps.push({ start: new Date(cursor).toISOString(), end: new Date(i.start).toISOString(), seconds: Math.round((i.start - cursor) / 1000), reason });
    }
    cursor = Math.max(cursor, i.end);
  }
  const spanStart = sorted[0]?.start ?? null;
  const spanEnd = sorted.length ? Math.max(...sorted.map((i) => i.end)) : null;
  const toIso = (value: number) => new Date(value).toISOString();
  const spanSeconds = spanStart !== null && spanEnd !== null ? Math.round((spanEnd - spanStart) / 1000) : 0;
  const trackedSeconds = total.active + total.idle + total.locked;
  const offlineSeconds = gaps.reduce((sum, g) => sum + g.seconds, 0);

  // Application usage (foreground time while active; idle time in the app shown separately).
  const apps = new Map<string, { app: string; process: string | null; activeSeconds: number; idleSeconds: number; first: number; last: number }>();
  for (const i of activity) {
    if (!i.app || i.state === 'locked') continue;
    const entry = apps.get(i.app) ?? { app: i.app, process: i.process, activeSeconds: 0, idleSeconds: 0, first: i.start, last: i.end };
    const seconds = Math.round((i.end - i.start) / 1000);
    if (i.state === 'active') entry.activeSeconds += seconds; else entry.idleSeconds += seconds;
    entry.first = Math.min(entry.first, i.start);
    entry.last = Math.max(entry.last, i.end);
    if (!entry.process && i.process) entry.process = i.process;
    apps.set(i.app, entry);
  }
  const sites = new Map<string, { browser: string; domain: string; activeSeconds: number; first: number; last: number; visits: number }>();
  const addSite = (browser: string | null, domain: string | null, start: number, end: number) => {
    if (!domain) return;
    const key = `${browser ?? ''}|${domain}`;
    const entry = sites.get(key) ?? { browser: browser ?? 'Browser', domain, activeSeconds: 0, first: start, last: end, visits: 0 };
    entry.activeSeconds += Math.round((end - start) / 1000);
    entry.first = Math.min(entry.first, start);
    entry.last = Math.max(entry.last, end);
    sites.set(key, entry);
  };
  let previousSite = '';
  for (const i of activity) {
    if (i.state !== 'active' || !i.domain) { previousSite = ''; continue; }
    addSite(i.browser, i.domain, i.start, i.end);
    const key = `${i.browser ?? ''}|${i.domain}`;
    if (key !== previousSite) sites.get(key)!.visits += 1;
    previousSite = key;
  }
  for (const w of webOnly) { addSite(w.browser, w.domain, w.start, w.end); sites.get(`${w.browser ?? ''}|${w.domain}`)!.visits += 1; }

  const isToday = date === today();
  const sessions = sessionRows.map((row) => {
    const start = ms(row.startedAt);
    const end = row.endedAt ? ms(row.endedAt) : (isToday ? nowMs : ms(row.lastSeenAt));
    return {
      id: row.id,
      device: row.deviceName,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      lastSeenAt: row.lastSeenAt,
      /** Full session length (not clipped to the day), using the server clock for an open session. */
      seconds: Math.max(0, Math.round((end - start) / 1000)),
      endReason: row.endReason,
      /** True when the session ended because heartbeats stopped — not a logout. */
      disconnected: NOT_A_LOGOUT.has(row.endReason ?? ''),
      open: !row.endedAt,
    };
  });
  const firstActIso = spanStart !== null ? toIso(spanStart) : null;
  const loginInfo = summariseLogins(sessionRows, date, nowMs, firstActIso);

  // Timeline: point events + HRMS sign-ins + condensed application segments (>= 1 min).
  const LABELS: Record<string, string> = {
    session_start: 'Signed in to Windows — tracking session started', session_end: 'Tracking session ended (logout)',
    lock: 'Device locked', unlock: 'Device unlocked', idle_start: 'Idle period started', idle_end: 'Became active again',
    suspend: 'Computer went to sleep', resume: 'Computer woke up', agent_start: 'Tracking agent started', agent_stop: 'Tracking agent stopped',
    tracking_disabled: 'Tracking disabled by policy', tracking_enabled: 'Tracking re-enabled by policy',
    device_offline: 'Device disconnected (no heartbeat)', device_online: 'Device reconnected', hrms_page: 'HRMS page',
  };
  type TimelineItem = { at: string; type: string; title: string; detail: string | null; seconds?: number; source: string };
  const timeline: TimelineItem[] = [];
  for (const row of pointRaw) {
    const type = String(row.event_type);
    if (type === 'hrms_page') continue;
    let detail = (row.detail as string | null) ?? null;
    if (type === 'session_end' && detail) detail = `Reason: ${detail.replace(/_/g, ' ')}`;
    timeline.push({ at: iso(row.started_at)!, type, title: LABELS[type] ?? type, detail, source: String(row.source) });
  }
  for (const login of logins) {
    timeline.push({ at: iso(login.login_at)!, type: 'hrms_login', title: 'Signed in to HRMS', detail: [login.browser, login.os].filter(Boolean).join(' · ') || null, source: 'web' });
    if (login.logout_at) timeline.push({ at: iso(login.logout_at)!, type: 'hrms_logout', title: 'Signed out of HRMS', detail: (login.logout_reason as string | null) ?? null, source: 'web' });
  }
  // HRMS module usage condensed per module run.
  const pages = pointRaw.filter((row) => row.event_type === 'hrms_page');
  let pageRun: { module: string; start: number; end: number; seconds: number } | null = null;
  const flushPage = () => {
    if (pageRun && pageRun.seconds >= 30) {
      timeline.push({ at: new Date(pageRun.start).toISOString(), type: 'hrms_page', title: `HRMS · ${pageRun.module}`, detail: null, seconds: pageRun.seconds, source: 'web' });
    }
  };
  for (const row of pages) {
    const module = String(row.app_name ?? 'HRMS');
    const start = ms(row.started_at);
    const end = row.ended_at ? ms(row.ended_at) : start;
    if (pageRun && pageRun.module === module && start - pageRun.end <= 5 * 60_000) { pageRun.end = end; pageRun.seconds += Number(row.duration_seconds ?? 0); }
    else { flushPage(); pageRun = { module, start, end, seconds: Number(row.duration_seconds ?? 0) }; }
  }
  flushPage();
  let seg: { app: string; domain: string | null; start: number; end: number; seconds: number } | null = null;
  const flushSeg = () => {
    if (seg && seg.seconds >= 60) {
      timeline.push({
        at: new Date(seg.start).toISOString(), type: 'app', title: `${seg.app} active`,
        detail: seg.domain ? `Website: ${seg.domain}` : null, seconds: seg.seconds, source: 'agent',
      });
    }
  };
  for (const i of activity) {
    if (i.state !== 'active' || !i.app) continue;
    if (seg && seg.app === i.app && seg.domain === i.domain && i.start - seg.end <= 15_000) { seg.end = i.end; seg.seconds += Math.round((i.end - i.start) / 1000); }
    else { flushSeg(); seg = { app: i.app, domain: i.domain, start: i.start, end: i.end, seconds: Math.round((i.end - i.start) / 1000) }; }
  }
  flushSeg();
  timeline.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const lActive = longest('active');
  const lIdle = longest('idle');
  const lastRecordedEnd = spanEnd !== null ? toIso(spanEnd) : null;
  const openSession = sessionRows.find((s) => !s.endedAt && s.deviceId === primary?.deviceId);
  const live = liveExtension(primary ?? null, settings, lastRecordedEnd, openSession?.startedAt ?? null, date, nowMs);
  const activeSeconds = total.active + (live?.state === 'active' ? live.seconds : 0);
  // Idle includes locked-screen time, so Total = Active + Idle exactly.
  const idleSeconds = total.idle + total.locked + (live?.state === 'idle' ? live.seconds : 0);

  return {
    summary: {
      hasData: activity.length > 0 || sessions.length > 0 || Boolean(live),
      /** Device (agent) login — actual session start, possibly on the previous day. */
      firstLoginAt: loginInfo.loginAt,
      lastLogoutAt: loginInfo.logoutAt,
      disconnectedAt: loginInfo.disconnectedAt,
      logoutState: loginInfo.logoutState,
      stillSignedIn: loginInfo.logoutState === 'logged_in',
      hrmsFirstLoginAt: logins[0] ? iso(logins[0].login_at) : null,
      sessionSeconds: loginInfo.sessionSeconds,
      totalSeconds: activeSeconds + idleSeconds,
      activeSeconds,
      idleSeconds,
      lockedSeconds: total.locked,
      live,
      sessionCount: sessions.length,
      firstActivityAt: spanStart !== null ? toIso(spanStart) : null,
      lastActivityAt: lastRecordedEnd,
      longestActive: lActive ? { start: toIso(lActive.start), end: toIso(lActive.end), seconds: Math.round((lActive.end - lActive.start) / 1000) } : null,
      longestIdle: lIdle ? { start: toIso(lIdle.start), end: toIso(lIdle.end), seconds: Math.round((lIdle.end - lIdle.start) / 1000) } : null,
      observedSpanSeconds: spanSeconds,
      trackedSeconds,
      offlineSeconds,
      completenessPercent: spanSeconds > 0 ? Math.min(100, Math.round((trackedSeconds / spanSeconds) * 1000) / 10) : null,
      idleThresholdSeconds: settings.idleThresholdSeconds,
    },
    applications: [...apps.values()].sort((a, b) => b.activeSeconds - a.activeSeconds).map((a) => ({
      app: a.app, process: a.process, activeSeconds: a.activeSeconds, idleSeconds: a.idleSeconds, firstUsedAt: toIso(a.first), lastUsedAt: toIso(a.last),
    })),
    websites: [...sites.values()].sort((a, b) => b.activeSeconds - a.activeSeconds).map((s) => ({
      browser: s.browser, domain: s.domain, activeSeconds: s.activeSeconds, visits: s.visits, firstVisitedAt: toIso(s.first), lastVisitedAt: toIso(s.last),
    })),
    sessions,
    gaps,
    timeline: timeline.slice(0, 2000),
    timelineTruncated: timeline.length > 2000,
  };
}

/** Recent synchronisation batches for an employee's devices (newest first). */
export async function syncHistory(employeeId: number, limit = 50) {
  const rows = await query<Record<string, unknown>>(
    `SELECT b.batch_id, b.device_id, d.device_name, b.event_count, b.accepted, b.duplicates, b.rejected, b.attempts,
            b.oldest_event_at, b.newest_event_at, b.is_replay, b.received_at
     FROM tracking_sync_batches b JOIN employee_devices d ON d.id = b.device_id
     WHERE b.employee_id = ?
     ORDER BY b.received_at DESC
     LIMIT ${Math.max(1, Math.min(200, Math.floor(limit)))}`,
    [employeeId],
  ).catch(() => []);
  return rows.map((row) => ({
    batchId: String(row.batch_id),
    deviceId: Number(row.device_id),
    device: String(row.device_name ?? ''),
    events: Number(row.event_count ?? 0),
    accepted: Number(row.accepted ?? 0),
    duplicates: Number(row.duplicates ?? 0),
    rejected: Number(row.rejected ?? 0),
    attempts: Number(row.attempts ?? 1),
    oldestEventAt: iso(row.oldest_event_at),
    newestEventAt: iso(row.newest_event_at),
    replay: Boolean(Number(row.is_replay ?? 0)),
    receivedAt: iso(row.received_at),
  }));
}

/** Dates (inclusive) between two business dates. */
export function dateList(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
