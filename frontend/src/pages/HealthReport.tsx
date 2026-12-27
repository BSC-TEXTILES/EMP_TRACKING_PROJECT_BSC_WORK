import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../lib/api';
import { cx, formatDate, todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useLocationScope } from '../contexts/LocationContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, EmptyState, Field, PageHeader, ProgressBar, Skeleton, Tabs } from '../components/ui';
import { Icon } from '../components/icons';

type Group = 'store' | 'floor' | 'department' | 'section';
type Measure = 'attendance' | 'sops' | 'tasks' | 'checklist' | 'audit';
interface Row extends Record<Measure, number | null> { name: string; employees: number; score: number | null; level: string; notMarked: number; issues: number; repairs: number }
interface Report { groupBy: Group; groups: Group[]; day: string | null; month: string; from: string; to: string; total: Row; rows: Row[] }

const NAMES: Record<Group, string> = { store: 'Store', floor: 'Floor', department: 'Department', section: 'Section' };
const MEASURES: [Measure, string][] = [['attendance', 'Attendance'], ['sops', 'SOPs'], ['tasks', 'Tasks'], ['checklist', 'Checklist'], ['audit', 'Store audit']];
const toneOf = (n: number | null) => (n === null ? 'neutral' : n >= 80 ? 'success' : n >= 50 ? 'warning' : 'danger');

function HealthCard({ row, whole }: { row: Row; whole?: boolean }) {
  return (
    <li className="card space-y-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-words text-base font-semibold text-ink-900">{whole ? 'All together' : row.name}</h2>
          <p className="text-sm text-ink-600">{row.employees} {row.employees === 1 ? 'employee' : 'employees'}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-2xl font-semibold tabular-nums text-ink-900">{row.score === null ? '-' : `${row.score}%`}</p>
          <Badge tone={toneOf(row.score)}>{row.level}</Badge>
        </div>
      </div>
      <div className="space-y-2.5">
        {MEASURES.filter(([key]) => row[key] !== null).map(([key, label]) => <ProgressBar key={key} value={row[key]!} tone={toneOf(row[key]) as 'success' | 'warning' | 'danger'} label={label} />)}
      </div>
      {row.notMarked + row.issues + row.repairs > 0 && (
        <p className="text-sm text-ink-700">{[row.issues > 0 && `Open issues: ${row.issues}`, row.repairs > 0 && `Open repairs: ${row.repairs}`, row.notMarked > 0 && `Attendance not marked: ${row.notMarked}`].filter(Boolean).join('. ')}</p>
      )}
    </li>
  );
}

/** How well each store, floor, department or section is doing; on screen, as PDF and as Excel. */
export default function HealthReport() {
  useDocumentTitle('Health report');
  const { toast } = useToast();
  const { selectedLocationId } = useLocationScope();
  const [params, setParams] = useSearchParams();
  const today = todayDateString();
  const by = params.get('by') ?? '';
  const day = params.get('date');
  const month = params.get('month') ?? today.slice(0, 7);
  const set = (next: Record<string, string>) => setParams({ ...(by ? { by } : {}), ...(day ? { date: day } : { month }), ...next }, { replace: true });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const query = new URLSearchParams({ ...(by ? { groupBy: by } : {}), ...(day ? { date: day } : { month }) }).toString();

  const load = useCallback(async () => {
    setReport(null);
    try { setReport(await api.get<Report>(`/health-reports?${query}`)); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [query]);
  useEffect(() => { void load(); }, [load, selectedLocationId]);

  const download = async (format: 'pdf' | 'xlsx') => {
    setBusy(format);
    try { await downloadFile(`/health-reports/export?${query}&format=${format}`, `health.${format}`); } catch (err) { toast(errorMessage(err), 'error'); } finally { setBusy(''); }
  };

  return (
    <div className="touch mx-auto max-w-5xl space-y-4">
      <PageHeader title="Health report" description={report ? (report.day ? formatDate(report.day) : `${formatDate(report.from)} to ${formatDate(report.to)}`) : 'How each part of the store is doing'}
        actions={(
          <div className="flex w-full gap-2 sm:w-auto">
            <button type="button" className="btn-primary flex-1" disabled={!report?.rows.length || Boolean(busy)} onClick={() => void download('pdf')}><Icon name="download" size={18} /> {busy === 'pdf' ? 'Making…' : 'PDF'}</button>
            <button type="button" className="btn-secondary flex-1" disabled={!report?.rows.length || Boolean(busy)} onClick={() => void download('xlsx')}><Icon name="download" size={18} /> {busy === 'xlsx' ? 'Making…' : 'Excel'}</button>
          </div>
        )} />
      {report && report.groups.length > 1 && <Tabs ariaLabel="Group by" value={report.groupBy} onChange={(v) => set({ by: v })} tabs={report.groups.map((g) => ({ value: g, label: NAMES[g] }))} />}
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Field label="Period">
          <select className="input" value={day ? 'day' : 'month'} onChange={(e) => setParams({ ...(by ? { by } : {}), ...(e.target.value === 'day' ? { date: today } : { month: today.slice(0, 7) }) }, { replace: true })}>
            <option value="month">Month to date</option>
            <option value="day">One day</option>
          </select>
        </Field>
        {day
          ? <Field label="Date"><input type="date" className="input" max={today} value={day} onChange={(e) => e.target.value && set({ date: e.target.value })} /></Field>
          : <Field label="Month"><input type="month" className="input" max={today.slice(0, 7)} value={month} onChange={(e) => e.target.value && set({ month: e.target.value })} /></Field>}
      </div>
      {error && <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary" onClick={() => void load()}>Try again</button></div>}
      {!report && !error && <div className="card p-4"><Skeleton lines={8} /></div>}
      {report && report.rows.length === 0 && <div className="card"><EmptyState title="No figures yet" description="There is nothing for this time." /></div>}
      {report && report.rows.length > 0 && (
        <>
          <ul className={cx('grid gap-3', report.rows.length > 1 && 'md:grid-cols-2')}>
            {report.rows.length > 1 && <HealthCard row={report.total} whole />}
            {report.rows.map((r) => <HealthCard key={r.name} row={r} />)}
          </ul>
          <p className="text-sm text-ink-600">Health is the average of the figures shown. Good from 80%, needs attention from 50%, poor below. Days nobody marked are not counted in the attendance.</p>
        </>
      )}
    </div>
  );
}
