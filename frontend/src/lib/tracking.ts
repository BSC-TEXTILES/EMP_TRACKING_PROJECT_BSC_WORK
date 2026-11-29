// Types and formatting for User Activity Tracking. All times are stored in UTC by
// the server and always displayed in Asia/Kolkata (IST) as 24-hour HH:mm:ss with
// DD-MM-YYYY dates, whatever the viewer's device timezone is.
import { formatDate, formatDateTime, formatTime, istDateOf, shiftDate, todayDateString } from './format';

export type LiveStatus = 'active' | 'idle' | 'locked' | 'offline' | 'not_installed' | 'disabled';

export interface OverviewItem {
  id: number;
  employeeCode: string;
  fullName: string;
  photoUrl: string | null;
  designation: string | null;
  department: string | null;
  locationId: number | null;
  locationCode: string | null;
  locationName: string | null;
  device: { id: number; name: string; os: string; agentVersion: string | null; online: boolean } | null;
  deviceCount: number;
  /** Agent session login (actual start; may be on the previous day). */
  loginAt: string | null;
  /** Agent-recorded logout; null unless the employee actually logged out. */
  logoutAt: string | null;
  /** Last contact when the heartbeat was lost (not a logout). */
  disconnectedAt: string | null;
  logoutState: LogoutState;
  hrmsLoginAt: string | null;
  hrmsLogoutAt: string | null;
  /** Active + idle (idle includes locked). Includes `live` seconds when present. */
  totalSeconds: number;
  activeSeconds: number;
  idleSeconds: number;
  lockedSeconds: number;
  sessionSeconds: number;
  live: LiveExtension | null;
  hasData: boolean;
  lastActivityAt: string | null;
  status: LiveStatus;
  currentApp: string | null;
  currentDomain: string | null;
  lastHeartbeatAt: string | null;
  syncError: string | null;
  trackingEnabled: boolean;
}

export type LogoutState = 'logged_out' | 'logged_in' | 'disconnected' | 'continued' | 'none';
/** Clearly identified live part: time since the last uploaded interval, from the server clock. */
export interface LiveExtension { state: 'active' | 'idle'; seconds: number; maxSeconds: number }

export interface OverviewResponse {
  date: string;
  today: string;
  isToday: boolean;
  serverTime: string;
  counts: Record<'all' | 'active' | 'idle' | 'locked' | 'offline' | 'not_installed' | 'sync_error' | 'disabled', number>;
  locations: { id: number; code: string; name: string; count: number }[];
  totals: { activeSeconds: number; idleSeconds: number; totalSeconds: number };
  items: OverviewItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface DeviceInfo {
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

export interface DetailsResponse {
  date: string;
  today: string;
  isToday: boolean;
  serverTime: string;
  employee: {
    id: number; employeeCode: string; fullName: string; photoUrl: string | null; designation: string | null;
    department: string | null; manager: string | null; locationCode: string | null; locationName: string | null;
  };
  tracking: {
    status: LiveStatus; enabled: boolean; appTracking: boolean; websiteTracking: boolean; idleThresholdSeconds: number;
    latestAgentVersion: string; currentApp: string | null; currentDomain: string | null;
  };
  devices: (DeviceInfo & { registrationStatus: string; registeredAt: string | null; revokedAt: string | null; revokedReason: string | null; outdated: boolean })[];
  summary: {
    hasData: boolean; firstLoginAt: string | null; lastLogoutAt: string | null; disconnectedAt: string | null; logoutState: LogoutState;
    stillSignedIn: boolean; hrmsFirstLoginAt: string | null; sessionSeconds: number;
    totalSeconds: number; activeSeconds: number; idleSeconds: number; lockedSeconds: number; live: LiveExtension | null; sessionCount: number;
    firstActivityAt: string | null; lastActivityAt: string | null;
    longestActive: { start: string; end: string; seconds: number } | null;
    longestIdle: { start: string; end: string; seconds: number } | null;
    observedSpanSeconds: number; trackedSeconds: number; offlineSeconds: number; completenessPercent: number | null; idleThresholdSeconds: number;
  };
  applications: { app: string; process?: string | null; activeSeconds: number; idleSeconds: number; firstUsedAt: string; lastUsedAt: string }[];
  websites: { browser: string; domain: string; activeSeconds: number; visits: number; firstVisitedAt: string; lastVisitedAt: string }[];
  sessions: { id: number; device: string; startedAt: string | null; endedAt: string | null; lastSeenAt: string | null; seconds: number; endReason: string | null; disconnected: boolean; open: boolean }[];
  gaps: { start: string; end: string; seconds: number; reason: string }[];
  timeline: { at: string; type: string; title: string; detail: string | null; seconds?: number; source: string }[];
  timelineTruncated: boolean;
  syncHistory: { batchId: string; deviceId: number; device: string; events: number; accepted: number; duplicates: number; rejected: number; attempts: number; oldestEventAt: string | null; newestEventAt: string | null; replay: boolean; receivedAt: string | null }[];
}

export const IST = 'Asia/Kolkata';

const valid = (value?: string | null) => (value ? !Number.isNaN(new Date(value).getTime()) : false);
/** HH:mm:ss (24-hour, IST). */
export const istTime = (value?: string | null) => (valid(value) ? formatTime(value) : '—');
export const istTimeSeconds = istTime;
/** DD-MM-YYYY HH:mm:ss (24-hour, IST). */
export const istDateTime = (value?: string | null) => (valid(value) ? formatDateTime(value) : '—');
/** HH:mm:ss, or DD-MM-YYYY HH:mm:ss when the instant is not on `onDate` (e.g. a login on the previous day). */
export const istTimeOn = (value: string | null | undefined, onDate: string) => (
  !valid(value) ? '—' : istDateOf(value!) === onDate ? formatTime(value) : formatDateTime(value)
);
export const istDateLabel = (date: string) => formatDate(date);

/** Formats duration into e.g. "10 Hours 30 Minutes", "9 Hours", or "45 Minutes" */
export function formatWorkingDuration(secondsOrMinutes?: number | null, unit: 'seconds' | 'minutes' = 'seconds'): string {
  if (secondsOrMinutes == null || Number.isNaN(secondsOrMinutes)) return '0 Minutes';
  const totalSeconds = unit === 'minutes' ? secondsOrMinutes * 60 : secondsOrMinutes;
  const s = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  if (hours > 0 && minutes > 0) {
    return `${hours} Hour${hours === 1 ? '' : 's'} ${minutes} Minute${minutes === 1 ? '' : 's'}`;
  }
  if (hours > 0) {
    return `${hours} Hour${hours === 1 ? '' : 's'}`;
  }
  return `${minutes} Minute${minutes === 1 ? '' : 's'}`;
}

/** Today's business date in IST (YYYY-MM-DD). */
export function istToday(): string {
  return todayDateString();
}

export function shiftIsoDate(date: string, days: number): string {
  return shiftDate(date, days);
}

export function duration(seconds?: number | null): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  if (s < 60) return s === 0 ? '0m' : `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

export function ago(value?: string | null): string {
  if (!valid(value)) return '';
  const diff = Date.now() - new Date(value!).getTime();
  if (diff < 45_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return `${Math.round(diff / 86_400_000)} d ago`;
}

export const STATUS_META: Record<LiveStatus, { label: string; tone: string; dot: string; description: string }> = {
  active: { label: 'Active', tone: 'success', dot: 'bg-emerald-500', description: 'Agent connected and the employee is using the computer' },
  idle: { label: 'Idle', tone: 'warning', dot: 'bg-amber-500', description: 'Agent connected; no keyboard or mouse input beyond the idle threshold' },
  locked: { label: 'Locked', tone: 'neutral', dot: 'bg-slate-500', description: 'Agent connected; the computer is locked' },
  offline: { label: 'Offline', tone: 'danger', dot: 'bg-red-500', description: 'No heartbeat from the agent recently (computer off, asleep, offline or agent stopped)' },
  not_installed: { label: 'Agent not installed', tone: 'neutral', dot: 'bg-ink-300', description: 'No tracking device is registered for this employee' },
  disabled: { label: 'Tracking disabled', tone: 'neutral', dot: 'bg-ink-400', description: 'Tracking is switched off by policy for this location' },
};
