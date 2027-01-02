import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { cx, formatDate } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useLocationScope } from '../contexts/LocationContext';
import { useRealtime, useSocketEvent } from '../contexts/RealtimeContext';
import { Badge, Card, EmptyState, SectionHeader, Skeleton, Tabs } from '../components/ui';
import { Icon } from '../components/icons';

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
import { AttendanceAlerts } from '../components/AttendanceAlerts';
import MyDay from './MyDay';

interface Counts {
  staff: number;
  atWork: number;
  half: number;
  absent: number;
  leave: number;
  off: number;
  notMarked: number;
  reportsIn: number;
  departments: number;
}

interface StoreDashboard {
  date: string;
  waiting: { key: string; label: string; count: number; to: string; urgent: boolean }[];
  total: Counts;
  stores: (Counts & { id: number; name: string; openIssues: number })[];
  openDepartments: {
    id: number;
    name: string;
    locationId: number;
    storeName: string;
    staff: number;
    notMarked: number;
    reportIn: boolean;
    headName: string | null;
  }[];
}

/** Managers start with their stores; their own check-in and tasks are the second tab. */
export default function Dashboard() {
  const { user, canAny } = useAuth();
  const [params, setParams] = useSearchParams();
  const manages = canAny('reports.review', 'admin.dashboard') || (user?.roleLevel ?? 0) >= 45;
  if (!manages) return <MyDay />;

  const view = params.get('view') === 'me' ? 'me' : 'stores';
  const tabs = (
    <Tabs
      ariaLabel="Dashboard"
      value={view}
      onChange={(v) => setParams(v === 'me' ? { view: 'me' } : {}, { replace: true })}
      tabs={[
        { value: 'stores', label: 'Stores today' },
        { value: 'me', label: 'My day' },
      ]}
    />
  );
  return view === 'me' ? <MyDay tabs={tabs} /> : <StoresToday tabs={tabs} />;
}

const SHOWN = 8;
const register = (filter: Record<string, string | number>) =>
  `/mall/attendance?${new URLSearchParams(Object.entries(filter).map(([k, v]) => [k, String(v)]))}`;

type StoreSortKey = 'name' | 'staff' | 'atWork' | 'notMarked' | 'openIssues';

function KpiTile({
  label,
  value,
  hint,
  icon,
  tone = 'neutral',
  to,
  progress,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon: ComponentProps<typeof Icon>['name'];
  tone?: 'neutral' | 'success' | 'danger' | 'warning' | 'brand';
  to: string;
  progress?: number;
}) {
  const toneStyles: Record<string, { ring: string; iconBg: string; bar: string; valueText: string }> = {
    neutral: {
      ring: 'border-ink-200 hover:border-ink-300',
      iconBg: 'bg-ink-100 text-ink-700',
      bar: 'bg-ink-500',
      valueText: 'text-ink-900',
    },
    success: {
      ring: 'border-emerald-200/80 hover:border-emerald-300',
      iconBg: 'bg-emerald-50 text-emerald-700',
      bar: 'bg-emerald-600',
      valueText: 'text-emerald-800',
    },
    danger: {
      ring: 'border-rose-200/80 hover:border-rose-300',
      iconBg: 'bg-rose-50 text-rose-700',
      bar: 'bg-rose-600',
      valueText: 'text-rose-700',
    },
    warning: {
      ring: 'border-amber-200/80 hover:border-amber-300',
      iconBg: 'bg-amber-50 text-amber-700',
      bar: 'bg-amber-500',
      valueText: 'text-amber-800',
    },
    brand: {
      ring: 'border-brand-200/80 hover:border-brand-300',
      iconBg: 'bg-brand-50 text-brand-700',
      bar: 'bg-brand-600',
      valueText: 'text-brand-800',
    },
  };
  const s = toneStyles[tone] ?? toneStyles.neutral;

  return (
    <Link
      to={to}
      className={cx(
        'group flex flex-col justify-between rounded-xl border bg-surface p-3.5 shadow-xs transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md',
        s.ring,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-ink-600 leading-snug">{label}</span>
        <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', s.iconBg)}>
          <Icon name={icon} size={15} />
        </span>
      </div>
      <div className="mt-2">
        <div className={cx('text-2xl font-bold tracking-tight tabular-nums', s.valueText)}>{value}</div>
        {hint && <p className="mt-0.5 text-[11px] text-ink-500 leading-tight">{hint}</p>}
      </div>
      {progress !== undefined && (
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
          <div className={cx('h-full rounded-full transition-all duration-300', s.bar)} style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />
        </div>
      )}
    </Link>
  );
}

function StoresToday({ tabs }: { tabs: React.ReactNode }) {
  useDocumentTitle('Dashboard');
  const { user } = useAuth();
  const { selectedLocationId, selectedLocation } = useLocationScope();
  const { status: socketStatus, syncVersion, retry: retrySocket } = useRealtime();

  const [data, setData] = useState<StoreDashboard | null>(null);
  const [error, setError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [showAll, setShowAll] = useState(false);
  const [longAbsent, setLongAbsent] = useState<number | null>(null);

  // Store-wise filters & sorting
  const [storeSearch, setStoreSearch] = useState('');
  const [storeSort, setStoreSort] = useState<StoreSortKey>('name');

  // Unfinished departments filters
  const [deptStoreFilter, setDeptStoreFilter] = useState('');
  const [deptStatusFilter, setDeptStatusFilter] = useState<'all' | 'attendance' | 'report'>('all');
  const [deptSearch, setDeptSearch] = useState('');

  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setRefreshing(true);
    try {
      const res = await api.get<StoreDashboard>('/me/store-dashboard');
      if (mine === seq.current) {
        setData(res);
        setError('');
        setLastSyncedAt(new Date());
      }
    } catch (err) {
      if (mine === seq.current) setError(errorMessage(err));
    } finally {
      if (mine === seq.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, selectedLocationId, syncVersion]);

  const soon = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void load(), 1200);
  }, [load]);

  useEffect(() => {
    window.addEventListener('app:refresh', soon);
    return () => {
      window.removeEventListener('app:refresh', soon);
      window.clearTimeout(timer.current);
    };
  }, [soon]);
  useSocketEvent('mall:updated', soon);
  useSocketEvent('task:updated', soon);
  useSocketEvent('leave:updated', soon);

  const filteredStores = useMemo(() => {
    if (!data) return [];
    const q = storeSearch.trim().toLowerCase();
    return [...data.stores]
      .filter((s) => !q || s.name.toLowerCase().includes(q))
      .sort((a, b) => {
        if (storeSort === 'staff') return b.staff - a.staff;
        if (storeSort === 'atWork') return b.atWork - a.atWork;
        if (storeSort === 'notMarked') return b.notMarked - a.notMarked;
        if (storeSort === 'openIssues') return b.openIssues - a.openIssues;
        return a.name.localeCompare(b.name);
      });
  }, [data, storeSearch, storeSort]);

  const filteredDepartments = useMemo(() => {
    if (!data) return [];
    const q = deptSearch.trim().toLowerCase();
    return data.openDepartments.filter((d) => {
      if (deptStoreFilter && String(d.locationId) !== deptStoreFilter) return false;
      if (deptStatusFilter === 'attendance' && d.notMarked <= 0) return false;
      if (deptStatusFilter === 'report' && d.reportIn) return false;
      if (q && !d.name.toLowerCase().includes(q) && !d.storeName.toLowerCase().includes(q) && !(d.headName ?? '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [data, deptStoreFilter, deptStatusFilter, deptSearch]);

  const departments = showAll ? filteredDepartments : filteredDepartments.slice(0, SHOWN);
  const reports = (c: Counts) => (c.departments ? `${c.reportsIn} of ${c.departments}` : '—');
  const firstName = user?.fullName.split(' ')[0] ?? 'Manager';

  const heroHeader = (
    <div className="space-y-3">
      <div className="rounded-2xl border border-ink-200 bg-surface p-4 sm:p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-800 border border-brand-200">
                <Icon name="mapPin" size={12} />
                {selectedLocation?.name ?? 'All Permitted Stores'}
              </span>
              <span className="text-xs text-ink-500">{data ? formatDate(data.date) : 'Today'}</span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-ink-900 sm:text-2xl">
              {getGreeting()}, {firstName}
            </h1>
            <p className="text-xs text-ink-600 sm:text-sm">
              {[user?.departmentName, user?.roleName].filter(Boolean).join(' · ')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link to="/mall/overview" className="btn-secondary btn-sm">
              <Icon name="building" size={14} />
              Store Overview
            </Link>
            <button
              type="button"
              onClick={() => void load()}
              disabled={refreshing}
              className="btn-secondary btn-sm"
              title="Refresh live dashboard data"
            >
              <Icon name="refresh" size={14} className={refreshing ? 'animate-spin' : ''} />
              {refreshing ? 'Syncing…' : 'Sync'}
            </button>
            <button
              type="button"
              onClick={() => {
                if (socketStatus === 'offline') retrySocket();
              }}
              className={cx(
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium',
                socketStatus === 'online'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : socketStatus === 'connecting'
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-rose-200 bg-rose-50 text-rose-700 cursor-pointer',
              )}
              title={lastSyncedAt ? `Last synced ${lastSyncedAt.toLocaleTimeString()}` : 'Real-time connection status'}
            >
              <span
                className={cx(
                  'h-2 w-2 rounded-full',
                  socketStatus === 'online' ? 'bg-emerald-500' : socketStatus === 'connecting' ? 'bg-amber-500' : 'bg-rose-500',
                )}
              />
              {socketStatus === 'online'
                ? `Live${lastSyncedAt ? ` · ${lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`
                : socketStatus === 'connecting'
                  ? 'Connecting…'
                  : 'Offline (Retry)'}
            </button>
          </div>
        </div>
      </div>
      {tabs}
    </div>
  );

  if (!data) {
    return (
      <div className="touch space-y-5">
        {heroHeader}
        {error ? (
          <Card className="card-pad">
            <EmptyState
              title="The dashboard could not load"
              description={error}
              action={
                <button type="button" className="btn-primary" onClick={() => void load()}>
                  Try again
                </button>
              }
            />
          </Card>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7">
              {Array.from({ length: 7 }).map((_, idx) => (
                <Card key={idx} className="card-pad">
                  <Skeleton lines={3} />
                </Card>
              ))}
            </div>
            <Card className="card-pad">
              <Skeleton lines={8} />
            </Card>
          </div>
        )}
      </div>
    );
  }

  const t = data.total;
  const presentPct = t.staff > 0 ? Math.round((t.atWork / t.staff) * 100) : 0;
  const reportsPct = t.departments > 0 ? Math.round((t.reportsIn / t.departments) * 100) : 0;

  return (
    <div className="touch space-y-5">
      {heroHeader}

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800 flex items-center justify-between gap-3">
          <span>These numbers may be stale: {error}</span>
          <button type="button" className="btn-secondary btn-xs" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {user?.roleSlug === 'super_admin' && !user.mfaEnabled && (
        <Link to="/profile?tab=security#sign-in-code" className="card flex min-h-14 items-center gap-3 border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <Icon name="shield" size={20} className="shrink-0" />
          <span className="flex-1">
            <strong className="font-semibold">Protect your account.</strong> Add two-factor authentication from your security settings.
          </span>
          <Icon name="chevronRight" size={18} className="shrink-0" />
        </Link>
      )}

      <AttendanceAlerts onLong={setLongAbsent} />

      {/* 7 Live Attendance & Reporting KPI Cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7">
        <KpiTile
          label="Present"
          value={t.atWork}
          hint={`of ${t.staff} eligible (${presentPct}%)`}
          icon="userCheck"
          tone="success"
          to={register({})}
          progress={presentPct}
        />
        <KpiTile
          label="Absent"
          value={t.absent}
          hint={t.staff > 0 ? `${Math.round((t.absent / t.staff) * 100)}% of staff` : 'Marked absent'}
          icon="x"
          tone="danger"
          to={register({ status: 'absent' })}
        />
        <KpiTile
          label="Half Day"
          value={t.half}
          hint="Also counted in Present total"
          icon="clock"
          tone="brand"
          to={register({ status: 'half_day' })}
        />
        <KpiTile
          label="Long Absent"
          value={longAbsent ?? '—'}
          hint="Absent 7+ consecutive days"
          icon="alertTriangle"
          tone={longAbsent ? 'danger' : 'neutral'}
          to="/attendance-report"
        />
        <KpiTile
          label="On Leave"
          value={t.leave}
          hint={`${t.off} on holiday or weekly off`}
          icon="leave"
          tone="neutral"
          to={register({ status: 'on_leave' })}
        />
        <KpiTile
          label="Not Marked"
          value={t.notMarked}
          hint={t.notMarked > 0 ? 'Pending attendance entry' : 'All staff marked'}
          icon="clock"
          tone={t.notMarked > 0 ? 'warning' : 'success'}
          to={register({ status: 'not_marked' })}
        />
        <KpiTile
          label="EOD Reports In"
          value={reports(t)}
          hint={`${reportsPct}% departments submitted`}
          icon="report"
          tone={reportsPct === 100 ? 'success' : 'brand'}
          to="/consolidated-eod"
          progress={reportsPct}
        />
      </div>

      {/* Waiting for You + Store-wise Attendance Overview */}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between px-4 pb-3 pt-4">
            <SectionHeader title="Waiting for you" description="Pending approvals, issues, and reviews" />
            {data.waiting.length > 0 && (
              <Badge tone="warning">{data.waiting.reduce((s, w) => s + w.count, 0)} open</Badge>
            )}
          </div>
          {data.waiting.length === 0 ? (
            <EmptyState title="Nothing is waiting" description="Requests, questions, and pending reviews appear here." />
          ) : (
            <ul className="divide-y divide-ink-100 border-t border-ink-100">
              {data.waiting.map((w) => (
                <li key={w.key}>
                  <Link to={w.to} className="flex min-h-12 items-center gap-3 px-4 py-2.5 transition hover:bg-ink-50">
                    <span
                      className={cx(
                        'inline-flex min-w-8 items-center justify-center rounded-lg px-2 py-0.5 text-sm font-bold tabular-nums',
                        w.urgent ? 'bg-rose-50 text-rose-700' : 'bg-ink-100 text-ink-900',
                      )}
                    >
                      {w.count}
                    </span>
                    <span className="flex-1 text-sm font-medium text-ink-800">{w.label}</span>
                    <Icon name="chevronRight" size={16} className="text-ink-400" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3 pt-4">
            <SectionHeader title="Store-wise attendance today" description="Click any store to open its attendance register" />
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                className="input h-8 w-36 text-xs"
                placeholder="Filter store..."
                value={storeSearch}
                onChange={(e) => setStoreSearch(e.target.value)}
              />
              <select
                className="input h-8 text-xs"
                aria-label="Sort stores"
                value={storeSort}
                onChange={(e) => setStoreSort(e.target.value as StoreSortKey)}
              >
                <option value="name">Sort: Store Name</option>
                <option value="staff">Sort: Employees</option>
                <option value="atWork">Sort: At Work</option>
                <option value="notMarked">Sort: Not Marked</option>
                <option value="openIssues">Sort: Open Issues</option>
              </select>
            </div>
          </div>

          {filteredStores.length === 0 ? (
            <EmptyState title="No matching stores" description="Adjust your store filter or check location permissions." />
          ) : (
            <>
              <ul className="divide-y divide-ink-100 border-t border-ink-100 md:hidden">
                {filteredStores.map((s) => (
                  <li key={s.id}>
                    <Link to={register({ locationId: s.id })} className="block px-4 py-3 active:bg-ink-50">
                      <span className="flex justify-between gap-3 text-base font-semibold text-ink-900">
                        {s.name}
                        <span className="tabular-nums text-emerald-700">{s.atWork}/{s.staff} at work</span>
                      </span>
                      <span className="mt-0.5 block text-xs text-ink-600">
                        {s.absent} absent · {s.leave} leave · {s.off} off · Reports: {reports(s)}
                        {s.openIssues ? ` · ${s.openIssues} issues` : ''}
                      </span>
                      {s.notMarked > 0 && (
                        <span className="mt-1 inline-block text-xs font-semibold text-amber-700">{s.notMarked} not marked</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Store</th>
                      <th className="text-right">Employees</th>
                      <th className="text-right">At Work</th>
                      <th className="text-right">Absent</th>
                      <th className="text-right">Leave</th>
                      <th className="text-right">Off</th>
                      <th className="text-right">Not Marked</th>
                      <th className="text-right">Reports In</th>
                      <th className="text-right">Open Issues</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStores.map((s) => {
                      const pct = s.staff > 0 ? Math.round((s.atWork / s.staff) * 100) : 0;
                      return (
                        <tr key={s.id} className="tabular-nums hover:bg-ink-50/70">
                          <td>
                            <Link to={register({ locationId: s.id })} className="font-semibold text-brand-700 hover:underline">
                              {s.name}
                            </Link>
                            <div className="mt-1 h-1 w-20 overflow-hidden rounded-full bg-ink-100">
                              <div className="h-full rounded-full bg-emerald-600" style={{ width: `${pct}%` }} />
                            </div>
                          </td>
                          <td className="text-right font-medium">{s.staff}</td>
                          <td className="text-right font-semibold text-emerald-700">{s.atWork}</td>
                          <td className={cx('text-right', s.absent > 0 && 'font-medium text-rose-700')}>{s.absent}</td>
                          <td className="text-right">{s.leave}</td>
                          <td className="text-right">{s.off}</td>
                          <td className={cx('text-right', s.notMarked > 0 && 'font-semibold text-amber-700')}>{s.notMarked}</td>
                          <td className="text-right">{reports(s)}</td>
                          <td className={cx('text-right', s.openIssues > 0 && 'font-semibold text-rose-700')}>{s.openIssues}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      </div>

      {/* Departments Not Finished Today */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-3 pt-4">
          <SectionHeader
            title="Departments not finished today"
            description="Departments with attendance still to mark or an end-of-day report pending"
          />
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              className="input h-8 w-44 text-xs"
              placeholder="Search department or head..."
              value={deptSearch}
              onChange={(e) => setDeptSearch(e.target.value)}
            />
            <select
              className="input h-8 text-xs"
              aria-label="Filter by store"
              value={deptStoreFilter}
              onChange={(e) => setDeptStoreFilter(e.target.value)}
            >
              <option value="">All Stores</option>
              {data.stores.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              className="input h-8 text-xs"
              aria-label="Filter by status"
              value={deptStatusFilter}
              onChange={(e) => setDeptStatusFilter(e.target.value as 'all' | 'attendance' | 'report')}
            >
              <option value="all">All Pending</option>
              <option value="attendance">Attendance Pending</option>
              <option value="report">EOD Report Missing</option>
            </select>
          </div>
        </div>

        {departments.length === 0 ? (
          <EmptyState
            title="Every matching department is finished"
            description={data.openDepartments.length > 0 ? 'Try clearing the department filters above.' : 'All active departments have completed attendance and EOD reporting.'}
          />
        ) : (
          <ul className="divide-y divide-ink-100 border-t border-ink-100">
            {departments.map((d) => (
              <li key={d.id}>
                <Link
                  to={d.notMarked > 0 ? register({ locationId: d.locationId, departmentId: d.id, status: 'not_marked' }) : '/consolidated-eod'}
                  className="grid min-h-12 items-center gap-2 px-4 py-2.5 transition hover:bg-ink-50 sm:grid-cols-[2fr_1.3fr_1.7fr]"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-ink-900">{d.name}</span>
                    <span className="ml-2 text-xs text-ink-500">{d.storeName} · {d.staff} staff</span>
                  </div>
                  <div className="text-xs text-ink-600 truncate">
                    {d.headName ? `Head: ${d.headName}` : 'No department head assigned'}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                    {d.notMarked > 0 ? (
                      <Badge tone="warning">{d.notMarked} of {d.staff} not marked</Badge>
                    ) : (
                      <Badge tone="success">Attendance complete</Badge>
                    )}
                    {!d.reportIn && <Badge tone="danger">EOD report missing</Badge>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {filteredDepartments.length > SHOWN && (
          <div className="border-t border-ink-100 px-4 py-2.5">
            <button type="button" className="btn-ghost btn-sm" onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show fewer' : `Show all ${filteredDepartments.length} unfinished departments`}
            </button>
          </div>
        )}
      </Card>
    </div>
  );
}
