import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { useRealtime, useSocketEvent } from '../contexts/RealtimeContext';
import { useToast } from '../contexts/ToastContext';
import { useDebounced, useDocumentTitle } from '../lib/hooks';
import { Avatar, Badge, Card, EmptyState, PageHeader, Pagination, Skeleton, Tabs } from '../components/ui';
import { Icon } from '../components/icons';
import { cx } from '../lib/format';
import { ExportDialog, StatusPill } from '../components/tracking/common';
import { TrackingDevices } from '../components/tracking/TrackingDevices';
import { TrackingSettings } from '../components/tracking/TrackingSettings';
import {
  ago, duration, istDateLabel, istDateTime, istTime, istTimeOn, istToday, shiftIsoDate,
  type OverviewItem, type OverviewResponse,
} from '../lib/tracking';

type Tab = 'employees' | 'devices' | 'alerts' | 'settings';
type SortKey = 'status' | 'code' | 'name' | 'location' | 'device' | 'login' | 'logout' | 'total' | 'active' | 'idle' | 'lastActivity';
interface Alert { kind: string; severity: 'critical' | 'warning' | 'info'; employeeId: number; employeeName: string; employeeCode: string; locationCode: string | null; message: string; since?: string | null }
interface AlertHistoryItem {
  id: number; employeeId: number; employeeName: string; employeeCode: string; locationCode: string | null; deviceName: string | null;
  kind: string; severity: 'critical' | 'warning' | 'info'; message: string; openedAt: string | null; lastSeenAt: string | null;
  resolvedAt: string | null; resolution: string | null; acknowledgedAt: string | null; acknowledgedBy: string | null;
}
interface AlertsResponse { generatedAt: string; alerts: Alert[]; history?: AlertHistoryItem[] }

const STATUS_CHIPS: { key: keyof OverviewResponse['counts']; label: string }[] = [
  { key: 'all', label: 'All Employees' },
  { key: 'active', label: 'Active' },
  { key: 'idle', label: 'Idle' },
  { key: 'locked', label: 'Locked' },
  { key: 'offline', label: 'Offline' },
  { key: 'not_installed', label: 'Agent not installed' },
  { key: 'sync_error', label: 'Sync errors' },
  { key: 'disabled', label: 'Tracking disabled' },
];
const SORT_KEYS: SortKey[] = ['status', 'code', 'name', 'location', 'device', 'login', 'logout', 'total', 'active', 'idle', 'lastActivity'];
const DESC_FIRST: SortKey[] = ['total', 'active', 'idle', 'lastActivity', 'login', 'logout'];

/** Seconds elapsed since the last successful load, measured with the monotonic clock (not the wall clock). */
function useElapsedSince(mark: number | null, enabled: boolean): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return mark === null ? 0 : Math.max(0, (now - mark) / 1000);
}

/** Active/idle/total including the live part, advanced locally between server refreshes (never past the server's cap). */
function liveFigures(item: OverviewItem, elapsed: number) {
  const extra = item.live ? Math.min(Math.max(0, item.live.maxSeconds - item.live.seconds), Math.floor(elapsed)) : 0;
  const active = item.activeSeconds + (item.live?.state === 'active' ? extra : 0);
  const idle = item.idleSeconds + (item.live?.state === 'idle' ? extra : 0);
  return { active, idle, total: active + idle, liveSeconds: (item.live?.seconds ?? 0) + extra };
}

export default function UserActivityTracking() {
  useDocumentTitle('User Activity Tracking · BSC Textiles HRMS');
  const { canAny, has } = useAuth();
  const { status: socketStatus } = useRealtime();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = istToday();
  const tab = (params.get('tab') as Tab) || 'employees';
  const rawDate = params.get('date');
  const date = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && rawDate <= today ? rawDate : today;
  const location = params.get('location') || 'all';
  const status = params.get('status') || 'all';
  const sort: SortKey = SORT_KEYS.includes(params.get('sort') as SortKey) ? params.get('sort') as SortKey : 'status';
  const order = params.get('order') === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const debouncedSearch = useDebounced(search, 300);

  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedAtPerf, setLoadedAtPerf] = useState<number | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [alerts, setAlerts] = useState<AlertsResponse | null>(null);
  const requestId = useRef(0);
  const inFlight = useRef(false);

  const canSettings = canAny('activity.policy.manage', 'activity.view.all');
  const canManageDevices = has('activity.devices.manage');
  const isToday = date === today;
  const elapsed = useElapsedSince(loadedAtPerf, tab === 'employees' && isToday);

  const update = useCallback((patch: Record<string, string | null>) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [k, v] of Object.entries(patch)) { if (v === null || v === '') next.delete(k); else next.set(k, v); }
      if (!('page' in patch)) next.delete('page');
      return next;
    }, { replace: true });
  }, [setParams]);

  useEffect(() => { if ((params.get('q') ?? '') !== debouncedSearch) update({ q: debouncedSearch || null }); }, [debouncedSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async (silent = false) => {
    // Background refreshes are skipped while one is running; user-driven loads always win.
    if (silent && inFlight.current) return;
    const id = ++requestId.current;
    inFlight.current = true;
    if (!silent) setLoading(true);
    try {
      const q = new URLSearchParams({ date, location, status, sort, order, page: String(page), pageSize: '25' });
      if (debouncedSearch.trim()) q.set('search', debouncedSearch.trim());
      const result = await api.get<OverviewResponse>(`/tracking/overview?${q.toString()}`);
      if (id !== requestId.current) return;
      setData(result);
      setError(null);
      setLoadedAtPerf(performance.now());
    } catch (e) {
      if (id === requestId.current) setError(errorMessage(e));
    } finally {
      if (id === requestId.current) { setLoading(false); inFlight.current = false; }
    }
  }, [date, location, status, sort, order, page, debouncedSearch]);

  const loadAlerts = useCallback(async () => {
    try { setAlerts(await api.get<AlertsResponse>('/tracking/alerts')); } catch { setAlerts({ generatedAt: '', alerts: [], history: [] }); }
  }, []);

  useEffect(() => { if (tab === 'employees') void load(); }, [load, tab]);
  useEffect(() => { void loadAlerts(); }, [loadAlerts]);

  // Live refresh: realtime pushes from the server, plus a polling fallback that is faster
  // while the realtime connection is down.
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleRefresh = useCallback(() => {
    clearTimeout(pending.current);
    pending.current = setTimeout(() => { void load(true); void loadAlerts(); }, 1500);
  }, [load, loadAlerts]);
  useSocketEvent('tracking:update', () => { if (tab === 'employees') scheduleRefresh(); });
  useSocketEvent('tracking:alert', () => { scheduleRefresh(); });
  useEffect(() => {
    if (tab !== 'employees' || !isToday) return undefined;
    const every = socketStatus === 'online' ? 30_000 : 15_000;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(true); }, every);
    return () => clearInterval(timer);
  }, [tab, isToday, load, socketStatus]);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible' && tab === 'employees' && isToday) void load(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [tab, isToday, load]);
  useEffect(() => () => clearTimeout(pending.current), []);

  const toggleSort = (key: SortKey) => {
    if (sort === key) update({ order: order === 'asc' ? 'desc' : 'asc' });
    else update({ sort: key, order: DESC_FIRST.includes(key) ? 'desc' : 'asc' });
  };

  const openAlerts = alerts?.alerts.filter((a) => a.severity !== 'info').length ?? 0;
  const tabs = useMemo(() => [
    { value: 'employees', label: 'Employees', count: data?.counts.all },
    { value: 'devices', label: 'Devices & enrollment' },
    { value: 'alerts', label: 'Alerts', count: alerts ? openAlerts : undefined },
    ...(canSettings ? [{ value: 'settings', label: 'Settings' }] : []),
  ], [data, alerts, openAlerts, canSettings]);

  // The LIVE badge reflects real connectivity: a fresh successful load plus the realtime link.
  const stale = !loadedAtPerf || elapsed > 90;
  const liveState: 'live' | 'polling' | 'stale' | 'error' = error ? 'error' : stale ? 'stale' : socketStatus === 'online' ? 'live' : 'polling';
  const syncedAt = data?.serverTime ? new Date(Date.parse(data.serverTime) + elapsed * 1000).toISOString() : null;

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        title="User Activity Tracking"
        description="Activity observed by registered BSC Activity Tracker agents. All times are IST (24-hour)."
        actions={(
          <>
            {tab === 'employees' && (
              <div className="flex flex-wrap items-center gap-1">
                <button type="button" className="btn-secondary btn-sm" aria-label="Previous day" onClick={() => update({ date: shiftIsoDate(date, -1) })}><Icon name="chevronLeft" size={16} /></button>
                <input type="date" className="input h-9 w-40" value={date} max={today} aria-label="Date"
                  onChange={(e) => { const v = e.target.value; update({ date: !v || v >= today ? null : v }); }} />
                <button type="button" className="btn-secondary btn-sm" aria-label="Next day" disabled={isToday}
                  onClick={() => { const next = shiftIsoDate(date, 1); update({ date: next >= today ? null : next }); }}><Icon name="chevronRight" size={16} /></button>
                <button type="button" className={cx('btn-sm', isToday ? 'btn-secondary' : 'btn-ghost')} aria-pressed={isToday} onClick={() => update({ date: null })}>Today</button>
                <button type="button" className={cx('btn-sm', date === shiftIsoDate(today, -1) ? 'btn-secondary' : 'btn-ghost')} onClick={() => update({ date: shiftIsoDate(today, -1) })}>Yesterday</button>
              </div>
            )}
            <button type="button" className="btn-primary" onClick={() => setExportOpen(true)}><Icon name="download" size={16} /> Reports</button>
          </>
        )}
      />

      <Tabs tabs={tabs} value={tab} onChange={(value) => update({ tab: value === 'employees' ? null : value })} className="mb-5" />

      {tab === 'employees' && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Chip active={location === 'all'} onClick={() => update({ location: null })} label="All locations" count={data?.locations.reduce((a, l) => a + l.count, 0)} />
            {data?.locations.map((l) => (
              <Chip key={l.code} active={location.toUpperCase() === l.code} onClick={() => update({ location: l.code })} label={l.code} title={l.name} count={l.count} />
            ))}
          </div>

          <Card className="mb-4">
            <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-3">
              {STATUS_CHIPS.filter((c) => c.key !== 'disabled' || (data?.counts.disabled ?? 0) > 0).map((c) => (
                <Chip key={c.key} small active={status === c.key} onClick={() => update({ status: c.key === 'all' ? null : c.key })} label={c.label} count={data?.counts[c.key]}
                  tone={c.key === 'offline' || c.key === 'sync_error' ? 'warn' : undefined} />
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="relative w-full max-w-sm">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400"><Icon name="search" size={16} /></span>
                <input className="input pl-9" placeholder="Search name, employee ID, device or location" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search employees" />
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-500">
                {data && (
                  <span>
                    {isToday ? 'Today' : istDateLabel(date)}: total <strong className="text-ink-800">{duration(data.totals.totalSeconds)}</strong>
                    {' '}· active <strong className="text-ink-800">{duration(data.totals.activeSeconds)}</strong>
                    {' '}· idle <strong className="text-ink-800">{duration(data.totals.idleSeconds)}</strong>
                  </span>
                )}
                {isToday ? <LiveBadge state={liveState} syncedAt={syncedAt} onRetry={() => void load()} /> : <Badge tone="info">Historical · {istDateLabel(date)}</Badge>}
              </div>
            </div>
          </Card>

          <Card>
            {error && !data ? (
              <div className="flex flex-col items-center gap-3 p-10 text-center">
                <p className="text-sm text-red-600">{error}</p>
                <button type="button" className="btn-secondary" onClick={() => void load()}>Try again</button>
              </div>
            ) : loading && !data ? (
              <div className="p-5"><Skeleton lines={8} /></div>
            ) : !data || data.items.length === 0 ? (
              <EmptyState title="No employees match" description={debouncedSearch || status !== 'all' || location !== 'all' ? 'Clear the filters or search to see more employees.' : 'No employees are within your access.'} />
            ) : (
              <>
                {error && <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">Could not refresh: {error}. Showing data synchronised at {istTime(data.serverTime)}.</p>}
                <div className={cx('hidden overflow-x-auto lg:block', loading && 'pointer-events-none opacity-50 transition-opacity')} aria-busy={loading}>
                  <table className="w-full text-sm">
                    <thead className="bg-ink-50 text-left text-xs uppercase tracking-wide text-ink-500">
                      <tr>
                        <Th label="Employee ID" k="code" sort={sort} order={order} onSort={toggleSort} />
                        <Th label="Employee Name" k="name" sort={sort} order={order} onSort={toggleSort} />
                        <Th label="Location" k="location" sort={sort} order={order} onSort={toggleSort} />
                        <Th label="Device" k="device" sort={sort} order={order} onSort={toggleSort} />
                        <Th label="Login Time" k="login" sort={sort} order={order} onSort={toggleSort} />
                        <Th label="Logout Time" k="logout" sort={sort} order={order} onSort={toggleSort} />
                        <Th label="Total Duration" k="total" sort={sort} order={order} onSort={toggleSort} right />
                        <Th label="Active Time" k="active" sort={sort} order={order} onSort={toggleSort} right />
                        <Th label="Idle Time" k="idle" sort={sort} order={order} onSort={toggleSort} right />
                        <Th label="Last Activity" k="lastActivity" sort={sort} order={order} onSort={toggleSort} />
                        <Th label="Current Status" k="status" sort={sort} order={order} onSort={toggleSort} />
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ink-100">
                      {data.items.map((item) => {
                        const f = liveFigures(item, isToday ? elapsed : 0);
                        return (
                          <tr key={item.id} className="cursor-pointer hover:bg-ink-50/60" onClick={() => navigate(`/activity-tracking/${item.id}?date=${date}`)}>
                            <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-ink-600">{item.employeeCode}</td>
                            <td className="px-3 py-2.5">
                              <div className="flex items-center gap-2.5">
                                <Avatar name={item.fullName} src={item.photoUrl} size={30} />
                                <div className="min-w-0">
                                  <div className="truncate font-medium text-ink-900">{item.fullName}</div>
                                  {item.currentApp && isToday && <div className="truncate text-xs text-ink-500" title="Current foreground application">{item.currentApp}{item.currentDomain ? ` · ${item.currentDomain}` : ''}</div>}
                                </div>
                              </div>
                            </td>
                            <td className="px-3 py-2.5" title={item.locationName ?? undefined}>{item.locationCode ?? '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2.5">{item.device ? <span title={item.device.os}>{item.device.name}{item.deviceCount > 1 && <span className="text-ink-400"> +{item.deviceCount - 1}</span>}</span> : <span className="text-ink-400">—</span>}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono font-medium text-ink-900"><LoginCell item={item} date={date} /></td>
                            <td className="whitespace-nowrap px-3 py-2.5"><LogoutCell item={item} date={date} /></td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums text-ink-900">{item.hasData ? <LiveDuration seconds={f.total} live={Boolean(item.live)} liveSeconds={f.liveSeconds} /> : <Dash />}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums text-emerald-700">{item.hasData ? duration(f.active) : <Dash />}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-amber-700" title={item.lockedSeconds ? `Includes ${duration(item.lockedSeconds)} with the screen locked` : undefined}>{item.hasData ? duration(f.idle) : <Dash />}</td>
                            <td className="whitespace-nowrap px-3 py-2.5" title={istDateTime(item.lastActivityAt)}>{item.lastActivityAt ? (isToday ? <span>{istTime(item.lastActivityAt)} <span className="text-xs text-ink-400">({ago(item.lastActivityAt)})</span></span> : istTimeOn(item.lastActivityAt, date)) : <Dash />}</td>
                            <td className="whitespace-nowrap px-3 py-2.5"><StatusPill status={item.status} syncError={item.syncError} /></td>
                            <td className="px-4 py-2.5 text-right">
                              <Link to={`/activity-tracking/${item.id}?date=${date}`} onClick={(e) => e.stopPropagation()} className="btn-ghost btn-sm">View</Link>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <ul className={cx('divide-y divide-ink-100 lg:hidden', loading && 'opacity-50')}>
                  {data.items.map((item) => <MobileRow key={item.id} item={item} date={date} isToday={isToday} elapsed={isToday ? elapsed : 0} />)}
                </ul>
                <Pagination page={data.pagination.page} pageSize={data.pagination.pageSize} total={data.pagination.total} onPage={(p) => update({ page: String(p) })} />
              </>
            )}
          </Card>
          <p className="mt-3 text-xs text-ink-500">
            Times are IST, 24-hour. Total = Active + Idle; idle includes time with the screen locked. Login/Logout come from the tracking agent’s sessions; “HRMS” marks a web sign-in for employees without an agent session.
            A logout time is shown only when the employee actually logged out — a computer that stops reporting is shown as “Disconnected”. Figures marked <span className="font-semibold text-emerald-700">live</span> include
            time since the agent’s last upload, calculated from the server clock and capped at the offline threshold. “—” means no tracking data was recorded.
          </p>
        </>
      )}

      {tab === 'devices' && <TrackingDevices canManage={canManageDevices} />}
      {tab === 'alerts' && <AlertsPanel data={alerts} onRefresh={loadAlerts} />}
      {tab === 'settings' && canSettings && <TrackingSettings />}

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} locations={data?.locations} defaultDate={date} defaultLocation={location} />
    </div>
  );
}

function Dash() {
  return <span className="text-ink-400">—</span>;
}

function LoginCell({ item, date }: { item: OverviewItem; date: string }) {
  if (item.loginAt) {
    const previousDay = istTimeOn(item.loginAt, date) !== istTime(item.loginAt);
    return <span title={previousDay ? 'Session started before this day' : 'Tracking agent session start'}>{istTimeOn(item.loginAt, date)}</span>;
  }
  if (item.hrmsLoginAt) {
    return (
      <span title="HRMS web sign-in (no tracking-agent session recorded)">
        {istTime(item.hrmsLoginAt)} <span className="ml-1 rounded bg-brand-50 px-1 py-0.5 font-sans text-[10px] font-semibold uppercase text-brand-700">HRMS</span>
      </span>
    );
  }
  return <Dash />;
}

function LogoutCell({ item, date }: { item: OverviewItem; date: string }) {
  switch (item.logoutState) {
    case 'logged_out':
      return <span className="font-mono font-medium text-ink-700" title={istDateTime(item.logoutAt)}>{istTimeOn(item.logoutAt, date)}</span>;
    case 'logged_in':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Currently logged in
        </span>
      );
    case 'continued':
      return <span className="text-xs text-ink-500" title="The session was still open at the end of this day">Continued past midnight</span>;
    case 'disconnected':
      return (
        <span className="inline-flex flex-col text-xs" title="The computer stopped reporting; no logout was recorded">
          <span className="font-semibold text-red-600">Disconnected</span>
          <span className="text-ink-500">last seen {istTimeOn(item.disconnectedAt, date)}</span>
        </span>
      );
    default:
      if (item.hrmsLoginAt && item.hrmsLogoutAt) {
        return <span className="font-mono text-ink-700" title="HRMS web sign-out">{istTime(item.hrmsLogoutAt)} <span className="ml-1 rounded bg-brand-50 px-1 py-0.5 font-sans text-[10px] font-semibold uppercase text-brand-700">HRMS</span></span>;
      }
      return <Dash />;
  }
}

function LiveDuration({ seconds, live, liveSeconds }: { seconds: number; live: boolean; liveSeconds: number }) {
  return (
    <span className="inline-flex items-center justify-end gap-1.5" title={live ? `Includes ${duration(liveSeconds)} live time since the agent's last upload (server clock)` : 'Recorded by the tracking agent'}>
      {live && <span className="rounded bg-emerald-50 px-1 text-[10px] font-semibold uppercase text-emerald-700">live</span>}
      {duration(seconds)}
    </span>
  );
}

function LiveBadge({ state, syncedAt, onRetry }: { state: 'live' | 'polling' | 'stale' | 'error'; syncedAt: string | null; onRetry: () => void }) {
  const meta = {
    live: { dot: 'bg-emerald-500 animate-pulse', label: 'Live', title: 'Connected: updates arrive instantly from the server' },
    polling: { dot: 'bg-amber-500', label: 'Polling', title: 'Realtime connection unavailable; refreshing every 15 seconds' },
    stale: { dot: 'bg-ink-400', label: 'Not updated', title: 'No successful refresh in the last 90 seconds' },
    error: { dot: 'bg-red-500', label: 'Sync error', title: 'The last refresh failed' },
  }[state];
  return (
    <span className="inline-flex items-center gap-1.5" title={meta.title} role="status">
      <span className={cx('h-2 w-2 rounded-full', meta.dot)} /> {meta.label}{syncedAt ? ` · ${istTime(syncedAt)}` : ''}
      {(state === 'error' || state === 'stale') && <button type="button" className="ml-1 underline" onClick={onRetry}>Retry</button>}
    </span>
  );
}

function Chip({ active, onClick, label, count, title, small, tone }: { active: boolean; onClick: () => void; label: string; count?: number; title?: string; small?: boolean; tone?: 'warn' }) {
  return (
    <button type="button" onClick={onClick} title={title} aria-pressed={active}
      className={cx('inline-flex items-center gap-1.5 rounded-full border font-medium transition', small ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-1.5 text-sm',
        active ? 'border-brand-700 bg-brand-700 text-white' : 'border-ink-200 bg-white text-ink-700 hover:border-ink-300')}>
      {label}
      {count !== undefined && (
        <span className={cx('rounded-full px-1.5 text-[11px] font-semibold', active ? 'bg-white/20' : tone === 'warn' && count > 0 ? 'bg-amber-100 text-amber-800' : 'bg-ink-100 text-ink-600')}>{count}</span>
      )}
    </button>
  );
}

function Th({ label, k, sort, order, onSort, right }: { label: string; k: SortKey; sort: SortKey; order: string; onSort: (k: SortKey) => void; right?: boolean }) {
  const activeSort = sort === k;
  return (
    <th className={cx('px-3 py-2.5 first:px-4', right && 'text-right')} aria-sort={activeSort ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort(k)} className={cx('inline-flex items-center gap-1 uppercase hover:text-ink-800', activeSort && 'text-ink-800')}>
        {label}
        <Icon name={activeSort && order === 'desc' ? 'chevronDown' : 'chevronUp'} size={12} className={activeSort ? '' : 'opacity-30'} />
      </button>
    </th>
  );
}

function MobileRow({ item, date, isToday, elapsed }: { item: OverviewItem; date: string; isToday: boolean; elapsed: number }) {
  const f = liveFigures(item, elapsed);
  return (
    <li>
      <Link to={`/activity-tracking/${item.id}?date=${date}`} className="block px-4 py-3 hover:bg-ink-50">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Avatar name={item.fullName} src={item.photoUrl} size={34} />
            <div className="min-w-0">
              <div className="truncate font-medium text-ink-900">{item.fullName}</div>
              <div className="text-xs text-ink-500">{item.employeeCode} · {item.locationCode ?? '—'}{item.device ? ` · ${item.device.name}` : ''}</div>
            </div>
          </div>
          <StatusPill status={item.status} syncError={item.syncError} />
        </div>
        <div className="mt-2 grid grid-cols-3 gap-2 text-xs sm:grid-cols-6">
          <Mini label="Login" value={<LoginCell item={item} date={date} />} />
          <Mini label="Logout" value={<LogoutCell item={item} date={date} />} />
          <Mini label="Total" value={item.hasData ? duration(f.total) : '—'} />
          <Mini label="Active" value={item.hasData ? duration(f.active) : '—'} />
          <Mini label="Idle" value={item.hasData ? duration(f.idle) : '—'} />
          <Mini label="Last" value={item.lastActivityAt ? (isToday ? istTime(item.lastActivityAt) : istTimeOn(item.lastActivityAt, date)) : '—'} />
        </div>
      </Link>
    </li>
  );
}

function Mini({ label, value }: { label: string; value: ReactNode }) {
  return <div><div className="text-ink-400">{label}</div><div className="font-medium text-ink-800">{value}</div></div>;
}

const KIND_LABEL: Record<string, string> = {
  device_offline: 'Device offline', sync_failure: 'Sync failure', long_session: 'Unusually long session',
  not_installed: 'Agent not installed', agent_stopped: 'Agent stopped', sync_error: 'Sync error', notice_pending: 'Notice pending', outdated_agent: 'Outdated agent',
};

function AlertsPanel({ data, onRefresh }: { data: AlertsResponse | null; onRefresh: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  if (!data) return <Card className="card-pad"><Skeleton lines={5} /></Card>;
  const tone = { critical: 'danger', warning: 'warning', info: 'info' } as const;
  const history = data.history ?? [];
  const refresh = async () => { setRefreshing(true); try { await onRefresh(); } finally { setRefreshing(false); } };
  const acknowledge = async (id: number) => {
    setBusy(id);
    try {
      await api.post(`/tracking/alerts/${id}/acknowledge`, {});
      toast.success('Alert acknowledged.');
      await onRefresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-5">
      <Card>
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-ink-800">Needs attention now ({data.alerts.length})</h2>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void refresh()} disabled={refreshing}><Icon name="refresh" size={14} /> {refreshing ? 'Refreshing…' : 'Refresh'}</button>
        </div>
        {data.alerts.length === 0 ? (
          <EmptyState title="Everything is reporting normally" description="Disconnected agents, synchronisation problems, unregistered devices and outdated agents appear here." />
        ) : (
          <ul className="divide-y divide-ink-100">
            {data.alerts.map((a, i) => (
              <li key={`${a.kind}-${a.employeeId}-${i}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="flex min-w-0 items-start gap-3">
                  <Badge tone={tone[a.severity]}>{KIND_LABEL[a.kind] ?? a.kind}</Badge>
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-ink-900">{a.employeeName} <span className="font-normal text-ink-500">· {a.employeeCode} · {a.locationCode ?? '—'}</span></div>
                    <div className="text-sm text-ink-600">{a.message}{a.since ? ` (since ${istDateTime(a.since)})` : ''}</div>
                  </div>
                </div>
                <Link to={`/activity-tracking/${a.employeeId}`} className="btn-ghost btn-sm">Open</Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <div className="border-b border-ink-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-ink-800">Alert history (open, and the last 7 days)</h2>
          <p className="text-xs text-ink-500">Raised automatically from recorded heartbeats, uploads and sessions; resolved automatically when the condition clears.</p>
        </div>
        {history.length === 0 ? (
          <EmptyState compact title="No tracking alerts recorded" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs uppercase tracking-wide text-ink-500">
                <tr><th className="px-4 py-2">Alert</th><th className="px-3 py-2">Employee</th><th className="px-3 py-2">Opened</th><th className="px-3 py-2">Resolved</th><th className="px-3 py-2">Acknowledged</th><th className="px-4 py-2 text-right">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="px-4 py-2.5"><Badge tone={h.resolvedAt ? 'neutral' : tone[h.severity]}>{KIND_LABEL[h.kind] ?? h.kind}</Badge><div className="mt-1 max-w-md text-xs text-ink-600">{h.message}</div></td>
                    <td className="px-3 py-2.5"><Link className="font-medium text-ink-900 hover:underline" to={`/activity-tracking/${h.employeeId}`}>{h.employeeName}</Link><div className="text-xs text-ink-500">{h.employeeCode} · {h.locationCode ?? '—'}</div></td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs">{istDateTime(h.openedAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs">{h.resolvedAt ? <><span className="font-mono">{istDateTime(h.resolvedAt)}</span><div className="text-ink-500">{h.resolution}</div></> : <Badge tone="warning">Open</Badge>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs">{h.acknowledgedAt ? <><span className="font-mono">{istDateTime(h.acknowledgedAt)}</span><div className="text-ink-500">{h.acknowledgedBy}</div></> : '—'}</td>
                    <td className="px-4 py-2.5 text-right">
                      {!h.acknowledgedAt && <button type="button" className="btn-ghost btn-sm" disabled={busy === h.id} onClick={() => void acknowledge(h.id)}>{busy === h.id ? 'Saving…' : 'Acknowledge'}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
