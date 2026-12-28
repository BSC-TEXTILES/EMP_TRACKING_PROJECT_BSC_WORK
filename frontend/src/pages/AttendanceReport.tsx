import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../lib/api';
import { cx, formatDate, todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { showList } from '../lib/motion';
import { reportPictures, savePictures } from '../lib/reportPicture';
import { useLocationScope } from '../contexts/LocationContext';
import { useToast } from '../contexts/ToastContext';
import { EmptyState, Field, Modal, PageHeader, Skeleton, StatCard, Tabs } from '../components/ui';
import { Icon } from '../components/icons';

interface Totals { present: number; half: number; absent: number; leave: number; off: number; notMarked: number }
interface Report {
  groupBy: string; day: string | null; month: string; from: string; to: string; total: Totals; employees: number;
  groups: { name: string; totals: Totals; people: { id: number; code: string; name: string; designation: string; totals: Totals; share: number | null; days: string[] | null; status: string | null }[] }[];
}
const COLUMNS: [keyof Totals, string][] = [['present', 'Present'], ['half', 'Half day'], ['absent', 'Absent'], ['leave', 'Leave'], ['off', 'Off'], ['notMarked', 'Not marked']];
const GROUPS = [{ value: 'section', label: 'Section' }, { value: 'floor', label: 'Floor' }, { value: 'department', label: 'Department' }];
type Person = Report['groups'][number]['people'][number];
/** What each mark of the day-by-day sheet means, and its colour. */
const MARKS: Record<string, [string, string]> = {
  P: ['Present', 'bg-emerald-50 text-emerald-800'], HP: ['Present on a holiday', 'bg-emerald-50 text-emerald-800'], OD: ['On duty', 'bg-emerald-50 text-emerald-800'],
  MH: ['Half day, morning', 'bg-amber-50 text-amber-900'], AH: ['Half day, afternoon', 'bg-amber-50 text-amber-900'], A: ['Absent', 'bg-red-50 text-red-700'], L: ['Leave', 'bg-blue-50 text-blue-800'],
  WO: ['Weekly off', 'bg-ink-100 text-ink-700'], GH: ['Holiday', 'bg-ink-100 text-ink-700'], CH: ['Holiday', 'bg-ink-100 text-ink-700'], NM: ['Not marked', 'border border-dashed border-ink-300 text-ink-600'], '-': ['Before joining', 'text-ink-500'],
};
const line = (t: Totals) => COLUMNS.filter(([k]) => t[k] > 0).map(([k, label]) => `${label} ${t[k]}`).join(', ') || 'Nothing marked';

/** One day, or the month up to today, by section, floor or department; on screen, as PDF and as Excel. */
export default function AttendanceReport() {
  useDocumentTitle('Attendance report');
  const { toast } = useToast();
  const { selectedLocationId } = useLocationScope();
  const [params, setParams] = useSearchParams();
  const today = todayDateString();
  const groupBy = GROUPS.some((g) => g.value === params.get('by')) ? params.get('by')! : 'section';
  const day = params.get('date');
  const month = params.get('month') ?? today.slice(0, 7);
  const set = (next: Record<string, string>) => setParams({ by: groupBy, ...(day ? { date: day } : { month }), ...next }, { replace: true });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [person, setPerson] = useState<Person | null>(null);
  const [only, setOnly] = useState<keyof Totals | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const query = new URLSearchParams({ groupBy, ...(day ? { date: day } : { month }) }).toString();

  const load = useCallback(async () => {
    setReport(null);
    try {
      setReport(await api.get<Report>(`/attendance-reports?${query}`));
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [query]);
  useEffect(() => { void load(); }, [load, selectedLocationId]);

  // A card shows the people who have at least one such day; the files always hold everybody.
  const tap = (k: keyof Totals | null) => { setOnly((o) => (o === k ? null : k)); window.requestAnimationFrame(() => showList(listRef.current)); };
  const groups = (report?.groups ?? []).map((g) => ({ ...g, people: only ? g.people.filter((p) => p.totals[only] > 0) : g.people })).filter((g) => g.people.length > 0);
  const found = groups.reduce((n, g) => n + g.people.length, 0);
  const download = async (format: 'pdf' | 'xlsx') => {
    setBusy(format);
    try {
      await downloadFile(`/attendance-reports/export?${query}&format=${format}`, `attendance.${format}`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy('');
    }
  };

  const picture = async () => {
    if (!report) return;
    setBusy('jpg');
    try {
      await savePictures(await reportPictures({
        title: `BSC Textiles, attendance by ${report.groupBy}`,
        period: report.day ? formatDate(report.day) : `${formatDate(report.from)} to ${formatDate(report.to)}`,
        summary: `${report.employees} employees. ${line(report.total)}`,
        headings: ['No.', 'Emp ID', 'Name', 'Designation', ...(report.day ? ['Status'] : ['Present', 'Half', 'Absent', 'Leave', 'Off', 'Unmarked'])],
        groups: report.groups.map((g) => ({ name: g.name, summary: line(g.totals), rows: g.people.map((p, i) => [String(i + 1), p.code, p.name, p.designation, ...(report.day ? [p.status ?? ''] : COLUMNS.map(([k]) => String(p.totals[k])))]) })),
      }), `BSC-attendance-${report.groupBy}-${report.day ?? report.month}`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="touch mx-auto max-w-5xl space-y-4">
      <PageHeader title="Attendance report" description={report ? `${report.day ? formatDate(report.day) : `${formatDate(report.from)} to ${formatDate(report.to)}`}, ${report.employees} employees` : 'By section, floor or department'}
        actions={(
          <div className="flex w-full gap-2 sm:w-auto">
            <button type="button" className="btn-primary flex-1" disabled={!report?.employees || Boolean(busy)} onClick={() => void download('pdf')}><Icon name="download" size={18} /> {busy === 'pdf' ? 'Making…' : 'PDF'}</button>
            <button type="button" className="btn-secondary flex-1" disabled={!report?.employees || Boolean(busy)} onClick={() => void picture()}><Icon name="image" size={18} /> {busy === 'jpg' ? 'Making…' : 'JPEG'}</button>
            <button type="button" className="btn-secondary flex-1" disabled={!report?.employees || Boolean(busy)} onClick={() => void download('xlsx')}><Icon name="download" size={18} /> {busy === 'xlsx' ? 'Making…' : 'Excel'}</button>
          </div>
        )} />
      <Tabs ariaLabel="Group by" value={groupBy} onChange={(by) => set({ by })} tabs={GROUPS} />
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Field label="Period">
          <select className="input" value={day ? 'day' : 'month'} onChange={(e) => setParams(e.target.value === 'day' ? { by: groupBy, date: today } : { by: groupBy, month: today.slice(0, 7) }, { replace: true })}>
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
      {report && report.employees === 0 && <div className="card"><EmptyState title="No employees here" description="Nobody is allocated to you in this store." /></div>}
      {report && report.employees > 0 && (
        <>
          <div className="grid grid-cols-3 gap-2 lg:grid-cols-6">
            {COLUMNS.map(([k, label]) => <StatCard key={k} label={label} value={report.total[k]} hint={report.day ? undefined : 'days'} tone={k === 'present' ? 'success' : k === 'absent' && report.total[k] ? 'danger' : k === 'notMarked' && report.total[k] ? 'warning' : 'neutral'} active={only === k} onClick={() => tap(k)} />)}
          </div>
          <div ref={listRef} className="scroll-mt-20 space-y-4">
          {only && (
            <div role="status" className="card flex flex-wrap items-center justify-between gap-x-3 px-4 py-2 text-sm text-ink-800">
              <span>Showing only: <strong className="font-semibold text-ink-900">{COLUMNS.find(([k]) => k === only)![1]}</strong> ({found === 1 ? '1 person' : `${found} people`})</span>
              <button type="button" className="btn-ghost btn-sm" onClick={() => tap(null)}>Show everyone</button>
            </div>
          )}
          {groups.map((g) => (
            <details key={`${report.groupBy}-${g.name}-${only ?? ''}`} className="group card overflow-hidden" open={groups.length <= 2 || Boolean(only)}>
              <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-base font-semibold text-ink-900">{g.name} <span className="font-normal text-ink-600">({g.people.length})</span></span>
                  <span className="block text-sm text-ink-600">{line(g.totals)}</span>
                </span>
                <Icon name="chevronDown" size={18} className="shrink-0 text-ink-400 transition-transform group-open:rotate-180" />
              </summary>
              <ul className="divide-y divide-ink-100 border-t border-ink-100 md:hidden">
                {g.people.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left enabled:active:bg-ink-50" disabled={!p.days} onClick={() => setPerson(p)}>
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium text-ink-900">{p.name}</span>
                        <span className="block text-xs text-ink-600">{[p.code, p.designation].filter(Boolean).join(' · ')}</span>
                        <span className="block text-sm text-ink-800">{p.status ?? line(p.totals)}</span>
                      </span>
                      {p.share !== null && p.days && <span className="shrink-0 text-sm font-semibold tabular-nums text-ink-900">{p.share}%</span>}
                      {p.days && <Icon name="chevronRight" size={18} className="shrink-0 text-ink-400" />}
                    </button>
                  </li>
                ))}
              </ul>
              <table className="table-base hidden md:table">
                <thead><tr><th>Emp ID</th><th>Name</th><th>Designation</th>{report.day ? <th>Status</th> : COLUMNS.map(([k, label]) => <th key={k} className="text-right">{label}</th>)}{!report.day && <><th className="text-right">Attendance</th><th><span className="sr-only">Day by day</span></th></>}</tr></thead>
                <tbody>
                  {g.people.map((p) => (
                    <tr key={p.id} className="tabular-nums">
                      <td>{p.code}</td><td className="font-medium text-ink-900">{p.name}</td><td>{p.designation}</td>
                      {report.day ? <td>{p.status}</td> : COLUMNS.map(([k]) => <td key={k} className={`text-right ${k === 'absent' && p.totals[k] > 4 ? 'font-semibold text-red-700' : ''}`}>{p.totals[k]}</td>)}
                      {p.days && <><td className="text-right font-medium">{p.share === null ? '-' : `${p.share}%`}</td><td><button type="button" className="btn-ghost btn-sm" aria-label={`Every day of ${p.name}`} onClick={() => setPerson(p)}>Every day</button></td></>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ))}
          </div>
        </>
      )}
      {person && report && <PersonMonth person={person} month={report.month} onClose={() => setPerson(null)} />}
    </div>
  );
}

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** One employee's month as a calendar, up to today. */
function PersonMonth({ person, month, onClose }: { person: Person; month: string; onClose: () => void }) {
  const days = person.days ?? [];
  const before = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7;
  const used = [...new Set(days.map((d) => MARKS[d]?.[0] ?? d))].map((label) => ({ label, codes: [...new Set(days)].filter((c) => (MARKS[c]?.[0] ?? c) === label) }));
  return (
    <Modal open size="sm" onClose={onClose} title={person.name} description={[person.code, person.designation].filter(Boolean).join(', ')}>
      <div className="space-y-4">
        <p className="text-sm text-ink-800">{person.share !== null && <strong className="font-semibold">{person.share}% attendance. </strong>}{line(person.totals)}</p>
        <div className="grid grid-cols-7 gap-1 text-center">
          {WEEK.map((d) => <span key={d} className="pb-1 text-xs font-medium text-ink-600">{d}</span>)}
          {Array.from({ length: before }, (_, i) => <span key={`x${i}`} />)}
          {days.map((code, i) => (
            <span key={i} className={cx('flex min-h-12 flex-col items-center justify-center rounded-md', MARKS[code]?.[1])} aria-label={`${formatDate(`${month}-${String(i + 1).padStart(2, '0')}`)}: ${MARKS[code]?.[0] ?? code}`}>
              <span className="text-xs tabular-nums">{i + 1}</span><span className="text-sm font-semibold">{code}</span>
            </span>
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-700">{used.map((u) => <li key={u.label}><strong className="font-semibold">{u.codes.join(', ')}</strong> {u.label}</li>)}</ul>
      </div>
    </Modal>
  );
}
