import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { cx, formatDate } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useLocationScope } from '../contexts/LocationContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Card, EmptyState, PageHeader, SectionHeader, Skeleton, StatCard, Tabs } from '../components/ui';
import { Icon } from '../components/icons';
import { AttendanceAlerts } from '../components/AttendanceAlerts';
import MyDay from './MyDay';

interface Counts { staff: number; atWork: number; half: number; absent: number; leave: number; off: number; notMarked: number; reportsIn: number; departments: number }
interface StoreDashboard {
  date: string;
  waiting: { key: string; label: string; count: number; to: string; urgent: boolean }[];
  total: Counts;
  stores: (Counts & { id: number; name: string; openIssues: number })[];
  openDepartments: { id: number; name: string; locationId: number; storeName: string; staff: number; notMarked: number; reportIn: boolean; headName: string | null }[];
}

/** Managers start with their stores; their own check-in and tasks are the second tab. */
export default function Dashboard() {
  const { user, canAny } = useAuth();
  const [params, setParams] = useSearchParams();
  const manages = canAny('reports.review', 'admin.dashboard') || (user?.roleLevel ?? 0) >= 45;
  if (!manages) return <MyDay />;

  const view = params.get('view') === 'me' ? 'me' : 'stores';
  const tabs = (
    <Tabs ariaLabel="Dashboard" value={view} onChange={(v) => setParams(v === 'me' ? { view: 'me' } : {}, { replace: true })}
      tabs={[{ value: 'stores', label: 'Stores today' }, { value: 'me', label: 'My day' }]} />
  );
  return view === 'me' ? <MyDay tabs={tabs} /> : <StoresToday tabs={tabs} />;
}

const SHOWN = 8;
const register = (filter: Record<string, string | number>) => `/mall/attendance?${new URLSearchParams(Object.entries(filter).map(([k, v]) => [k, String(v)]))}`;

function StoresToday({ tabs }: { tabs: React.ReactNode }) {
  useDocumentTitle('Dashboard');
  const { user } = useAuth();
  const { selectedLocationId, selectedLocation } = useLocationScope();
  const [data, setData] = useState<StoreDashboard | null>(null);
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [longAbsent, setLongAbsent] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await api.get<StoreDashboard>('/me/store-dashboard');
      if (mine === seq.current) { setData(res); setError(''); }
    } catch (err) {
      if (mine === seq.current) setError(errorMessage(err));
    }
  }, []);
  // The store chosen in the top bar decides what the server counts.
  useEffect(() => { void load(); }, [load, selectedLocationId]);

  /** Marking a whole team sends many events; one reload is enough. */
  const soon = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void load(), 1500);
  }, [load]);
  useEffect(() => {
    window.addEventListener('app:refresh', soon);
    return () => { window.removeEventListener('app:refresh', soon); window.clearTimeout(timer.current); };
  }, [soon]);
  useSocketEvent('mall:updated', soon);
  useSocketEvent('task:updated', soon);

  const header = (
    <>
      <PageHeader title={`Hello, ${user?.fullName.split(' ')[0] ?? ''}`} description={`${selectedLocation?.name ?? 'All stores'}, ${data ? formatDate(data.date) : 'today'}`} />
      {tabs}
    </>
  );
  if (!data) {
    return (
      <div className="touch space-y-5">
        {header}
        {error
          ? <Card className="card-pad"><EmptyState title="The dashboard could not load" description={error} action={<button type="button" className="btn-primary" onClick={() => void load()}>Try again</button>} /></Card>
          : <Card className="card-pad"><Skeleton lines={8} /></Card>}
      </div>
    );
  }

  const t = data.total;
  const departments = showAll ? data.openDepartments : data.openDepartments.slice(0, SHOWN);
  const reports = (c: Counts) => (c.departments ? `${c.reportsIn} of ${c.departments}` : '—');

  return (
    <div className="touch space-y-5">
      {header}
      {error && <p role="alert" className="text-sm text-red-700">These numbers may be old. {error}</p>}
      {user?.roleSlug === 'super_admin' && !user.mfaEnabled && (
        <Link to="/profile?tab=security#sign-in-code" className="card flex min-h-14 items-center gap-3 border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <Icon name="shield" size={20} className="shrink-0" /><span className="flex-1"><strong className="font-semibold">Protect your account.</strong> Anybody who learns your password can open everything. Add a code from your phone; it takes two minutes.</span><Icon name="chevronRight" size={18} className="shrink-0" />
        </Link>
      )}

      <AttendanceAlerts onLong={setLongAbsent} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7">
        <StatCard label="Present" value={t.atWork} hint={`of ${t.staff} employees`} tone="success" to={register({})} />
        <StatCard label="Absent" value={t.absent} tone="danger" to={register({ status: 'absent' })} />
        <StatCard label="Half day" value={t.half} hint="also counted as present" to={register({ status: 'half_day' })} />
        <StatCard label="Long absent" value={longAbsent ?? '—'} hint="a week or more" tone={longAbsent ? 'danger' : 'neutral'} to="/attendance-report" />
        <StatCard label="On leave" value={t.leave} hint={`${t.off} on holiday or weekly off`} to={register({ status: 'on_leave' })} />
        <StatCard label="Attendance not marked" value={t.notMarked} tone={t.notMarked ? 'warning' : 'neutral'} to={register({ status: 'not_marked' })} />
        <StatCard label="End-of-day reports in" value={reports(t)} hint="departments with employees" to="/consolidated-eod" />
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card className="overflow-hidden">
          <div className="px-4 pb-3 pt-4"><SectionHeader title="Waiting for you" /></div>
          {data.waiting.length === 0 ? <EmptyState title="Nothing is waiting" description="Requests, questions and late work appear here." /> : (
            <ul className="divide-y divide-ink-100 border-t border-ink-100">
              {data.waiting.map((w) => (
                <li key={w.key}>
                  <Link to={w.to} className="flex min-h-12 items-center gap-3 px-4 py-2.5 hover:bg-ink-50">
                    <span className={cx('min-w-6 shrink-0 text-lg font-semibold tabular-nums', w.urgent ? 'text-red-700' : 'text-ink-900')}>{w.count}</span>
                    <span className="flex-1 text-sm text-ink-800">{w.label}</span>
                    <Icon name="chevronRight" size={16} className="text-ink-400" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="overflow-hidden">
          <div className="px-4 pb-3 pt-4"><SectionHeader title="Each store today" /></div>
          {data.stores.length === 0 ? <EmptyState title="No employees in this store yet" /> : (
            <>
              <ul className="divide-y divide-ink-100 border-t border-ink-100 md:hidden">
                {data.stores.map((s) => (
                  <li key={s.id}>
                    <Link to={register({ locationId: s.id })} className="block px-4 py-3 active:bg-ink-50">
                      <span className="flex justify-between gap-3 text-base font-medium text-ink-900">{s.name}<span className="tabular-nums">{s.atWork} of {s.staff} at work</span></span>
                      <span className="block text-sm text-ink-600">{s.absent} absent, {s.leave} on leave, {s.off} off. Reports in: {reports(s)}.{s.openIssues ? ` ${s.openIssues} open issues.` : ''}</span>
                      {s.notMarked > 0 && <span className="block text-sm font-medium text-amber-800">{s.notMarked} not marked</span>}
                    </Link>
                  </li>
                ))}
              </ul>
              <table className="table-base hidden md:table">
                <thead><tr><th>Store</th><th className="text-right">Employees</th><th className="text-right">At work</th><th className="text-right">Absent</th><th className="text-right">Leave</th><th className="text-right">Off</th><th className="text-right">Not marked</th><th className="text-right">Reports in</th><th className="text-right">Open issues</th></tr></thead>
                <tbody>
                  {data.stores.map((s) => (
                    <tr key={s.id} className="tabular-nums">
                      <td><Link to={register({ locationId: s.id })} className="font-medium text-brand-700 hover:underline">{s.name}</Link></td>
                      <td className="text-right">{s.staff}</td>
                      <td className="text-right font-medium text-ink-900">{s.atWork}</td>
                      <td className={cx('text-right', s.absent > 0 && 'text-red-700')}>{s.absent}</td>
                      <td className="text-right">{s.leave}</td>
                      <td className="text-right">{s.off}</td>
                      <td className={cx('text-right', s.notMarked > 0 && 'font-medium text-amber-800')}>{s.notMarked}</td>
                      <td className="text-right">{reports(s)}</td>
                      <td className="text-right">{s.openIssues}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="px-4 pb-3 pt-4"><SectionHeader title="Departments not finished today" description="Attendance still to mark, or no end-of-day report yet" /></div>
        {departments.length === 0 ? <EmptyState title="Every department is finished" /> : (
          <ul className="divide-y divide-ink-100 border-t border-ink-100">
            {departments.map((d) => (
              <li key={d.id}>
                <Link to={d.notMarked > 0 ? register({ locationId: d.locationId, departmentId: d.id, status: 'not_marked' }) : '/consolidated-eod'} className="grid min-h-12 items-center gap-x-4 px-4 py-2.5 hover:bg-ink-50 sm:grid-cols-[2fr_1.5fr_1.5fr]">
                  <span className="text-sm"><span className="font-medium text-ink-900">{d.name}</span> <span className="text-ink-600">{d.storeName}</span></span>
                  <span className="text-sm text-ink-600">{d.headName ? `Head: ${d.headName}` : 'No department head'}</span>
                  <span className="text-sm sm:text-right">
                    {d.notMarked > 0 && <span className="font-medium text-amber-800">{d.notMarked} of {d.staff} not marked</span>}
                    {d.notMarked > 0 && !d.reportIn && <span className="text-ink-600">, </span>}
                    {!d.reportIn && <span className="text-ink-700">{d.notMarked > 0 ? 'no report' : 'No report'}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {data.openDepartments.length > SHOWN && (
          <div className="border-t border-ink-100 px-4 py-2"><button type="button" className="btn-ghost" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${data.openDepartments.length}`}</button></div>
        )}
      </Card>
    </div>
  );
}
