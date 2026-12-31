import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { downloadFile, errorMessage } from '../lib/api';
import { useApi, useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { cx, formatDate, formatTime, shiftDate, todayDateString, weekday } from '../lib/format';
import { Avatar, EmptyState, Modal, PageHeader, Skeleton } from '../components/ui';
import { Icon } from '../components/icons';
import { TaskPhotos } from '../components/TaskPhotos';

interface Cell { taskId: number; value: number | null; status: string; at: string | null; note: string | null; photoIds: number[] }
interface Row { date: string; employeeId: number; name: string; photoUrl: string | null; store: string | null; cells: Record<string, Cell> }
interface FigureSet { name: string; columns: { label: string; unit: string | null; adds: boolean }[]; rows: Row[]; totals: Record<string, number> }
interface Figures { from: string; to: string; sets: FigureSet[]; people: { id: number; name: string }[] }

const HANDED_IN = ['completed', 'verified', 'approved', 'pending_approval'];
const number = (n: number) => n.toLocaleString('en-IN');
/** The unit, unless the label says it already ("Exchange bills", bills). */
const unitOf = (c: { label: string; unit: string | null }) => (c.unit && !c.label.toLowerCase().includes(c.unit.toLowerCase()) ? c.unit : null);
const photosOf = (row: Row) => Object.values(row.cells).flatMap((c) => c.photoIds);
const notesOf = (row: Row) => Object.entries(row.cells).filter(([, c]) => c.note).map(([label, c]) => ({ label, note: c.note! }));
/** The last time anything of this day was handed in. */
const lastOf = (row: Row) => Object.values(row.cells).map((c) => c.at).filter(Boolean).sort().pop() ?? null;

function periods() {
  const today = todayDateString();
  const yesterday = shiftDate(today, -1);
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = shiftDate(firstOfMonth, -1);
  return [
    { label: 'Today', from: today, to: today }, { label: 'Yesterday', from: yesterday, to: yesterday }, { label: 'Last 7 days', from: shiftDate(today, -6), to: today },
    { label: 'This month', from: firstOfMonth, to: today }, { label: 'Last month', from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
  ];
}

/** The numbers written into the daily tasks (bills, pending packs, exchanges and so on), by date. */
export default function DailyFigures() {
  useDocumentTitle('Daily Figures');
  const { user, canAny } = useAuth();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const presets = periods();
  const from = params.get('from') ?? presets[2].from;
  const to = params.get('to') ?? presets[2].to;
  const locationId = params.get('location') ?? '';
  const employeeId = params.get('person') ?? '';
  const seesOthers = canAny('tasks.view.team', 'tasks.view.all');
  const stores = useApi<{ locations: { id: number; code: string; name: string }[] }>(seesOthers ? '/employees/allowed-locations' : null);
  const query = new URLSearchParams({ from, to, ...(locationId ? { locationId } : {}), ...(employeeId ? { employeeId } : {}) }).toString();
  const { data, error, reload } = useApi<Figures>(from <= to ? `/tasks/figures?${query}` : null, [query]);
  useSocketEvent('task:updated', () => void reload());
  const [detail, setDetail] = useState<{ row: Row; set: FigureSet } | null>(null);
  const [saving, setSaving] = useState(false);

  const change = (values: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) { if (value) next.set(key, value); else next.delete(key); }
    setParams(next, { replace: true });
  };
  const exportExcel = async () => {
    setSaving(true);
    try { await downloadFile(`/tasks/figures/export?${query}`, 'daily-figures.xlsx'); } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  };
  const shops = (stores.data?.locations ?? []).filter((l) => l.code !== 'ALL');
  const people = data?.people ?? [];
  const empty = data !== null && data !== undefined && data.sets.every((s) => s.rows.length === 0);

  return (
    <div className="space-y-4">
      <PageHeader title="Daily Figures" description={seesOthers ? 'Bills, pending packs, exchanges and every other number people enter in their daily tasks, by date.' : 'Everything you entered in your daily tasks, by date.'}
        actions={<button type="button" className="btn-secondary" disabled={saving || !data || empty} onClick={() => void exportExcel()}><Icon name="download" size={16} /> {saving ? 'Preparing…' : 'Excel'}</button>} />

      <section className="card flex flex-col gap-3 p-3 sm:p-4" aria-label="Choose the days">
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {presets.map((p) => {
            const on = p.from === from && p.to === to;
            return <button key={p.label} type="button" aria-pressed={on} onClick={() => change({ from: p.from, to: p.to })} className={cx('min-h-10 shrink-0 whitespace-nowrap rounded-lg border px-3 text-sm font-medium', on ? 'border-brand-600 bg-brand-50 text-brand-900' : 'border-ink-300 text-ink-700 hover:bg-ink-50')}>{p.label}</button>;
          })}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
          <label className="flex min-w-0 flex-col text-xs font-medium text-ink-600">From<input type="date" className="input mt-1 h-11 sm:h-10 sm:w-40" value={from} max={to} onChange={(e) => e.target.value && change({ from: e.target.value, to: e.target.value > to ? e.target.value : to })} /></label>
          <label className="flex min-w-0 flex-col text-xs font-medium text-ink-600">To<input type="date" className="input mt-1 h-11 sm:h-10 sm:w-40" value={to} min={from} max={todayDateString()} onChange={(e) => e.target.value && change({ to: e.target.value, from: e.target.value < from ? e.target.value : from })} /></label>
          {shops.length > 1 && <label className="flex min-w-0 flex-col text-xs font-medium text-ink-600">Store<select className="input mt-1 h-11 sm:h-10 sm:w-48" value={locationId} onChange={(e) => change({ location: e.target.value, person: '' })}><option value="">All stores</option>{shops.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
          {seesOthers && (people.length > 1 || employeeId) && <label className="flex min-w-0 flex-col text-xs font-medium text-ink-600">Person<select className="input mt-1 h-11 sm:h-10 sm:w-56" value={employeeId} onChange={(e) => change({ person: e.target.value })}><option value="">Everyone</option>{employeeId && !people.some((p) => String(p.id) === employeeId) && <option value={employeeId}>Chosen person</option>}{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        </div>
      </section>

      {error && !data ? <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4"><p className="text-sm text-red-700">{error}</p><button type="button" className="btn-secondary" onClick={() => void reload()}>Try again</button></div>
        : !data ? <div className="card p-4"><Skeleton lines={8} /></div>
        : empty ? <div className="card"><EmptyState title="Nothing was entered in these days" description="Figures appear here when a task that asks for a number is finished. Choose other days to look further back." /></div>
        : data.sets.map((set) => <SetTable key={set.name} set={set} showStore={shops.length > 1 && !locationId} showPerson={seesOthers} onOpen={(row) => setDetail({ row, set })} />)}

      {detail && (
        <Modal open size="md" className="touch" onClose={() => setDetail(null)} title={formatDate(detail.row.date)} description={detail.row.employeeId === user?.id ? undefined : [detail.row.name, detail.row.store].filter(Boolean).join(' · ')}>
          <ul className="divide-y divide-ink-100">
            {detail.set.columns.filter((c) => detail.row.cells[c.label]).map((c) => {
              const cell = detail.row.cells[c.label];
              return (
                <li key={c.label} className="py-3">
                  <p className="flex items-baseline justify-between gap-3 text-sm text-ink-700"><span className="min-w-0 break-words">{c.label}</span><strong className={cx('shrink-0 text-base font-semibold tabular-nums', cell.value === null ? 'text-ink-500' : 'text-ink-900')}>{cell.value === null ? 'Not entered' : `${number(cell.value)}${unitOf(c) ? ` ${unitOf(c)}` : ''}`}</strong></p>
                  <p className="text-xs text-ink-600">{HANDED_IN.includes(cell.status) ? `Done${cell.at ? ` at ${formatTime(cell.at)}` : ''}${cell.status === 'pending_approval' ? ', waiting to be checked' : ''}` : cell.status === 'rejected' ? 'Sent back' : 'Not done yet'}</p>
                  {cell.note && <p className="mt-1 break-words text-sm text-ink-800">{cell.note}</p>}
                  {cell.photoIds.length > 0 && <div className="mt-2"><TaskPhotos ids={cell.photoIds} title={c.label} about={`${detail.row.name}, ${formatDate(detail.row.date)}`} /></div>}
                </li>
              );
            })}
          </ul>
        </Modal>
      )}
    </div>
  );
}

function SetTable({ set, showStore, showPerson, onOpen }: { set: FigureSet; showStore: boolean; showPerson: boolean; onOpen: (row: Row) => void }) {
  const value = (row: Row, label: string) => row.cells[label]?.value ?? null;
  const extras = set.rows.some((r) => photosOf(r).length > 0 || notesOf(r).length > 0);
  const many = set.rows.length > 1;
  return (
    <section className="card overflow-hidden" aria-label={set.name}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-ink-900">{set.name}</h2>
        <p className="text-xs text-ink-600">{set.rows.length} {set.rows.length === 1 ? 'entry' : 'entries'}</p>
      </div>

      {/* Phone: one card per day and person */}
      <ul className="divide-y divide-ink-100 md:hidden">
        {many && Object.keys(set.totals).length > 0 && (
          <li className="bg-ink-50 px-4 py-3">
            <p className="text-sm font-semibold text-ink-900">Total of these days</p>
            <dl className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1.5">{set.columns.filter((c) => c.adds).map((c) => <div key={c.label} className="flex flex-col"><dt className="break-words text-xs text-ink-600">{c.label}</dt><dd className="text-sm font-semibold tabular-nums text-ink-900">{number(set.totals[c.label] ?? 0)}</dd></div>)}</dl>
          </li>
        )}
        {set.rows.map((row) => (
          <li key={`${row.date}-${row.employeeId}`}>
            <button type="button" className="w-full px-4 py-3 text-left active:bg-ink-50" onClick={() => onOpen(row)}>
              <span className="flex items-center justify-between gap-3"><span className="text-sm font-semibold text-ink-900">{formatDate(row.date)}</span><Icon name="chevronRight" size={16} className="shrink-0 text-ink-400" /></span>
              {showPerson && <span className="block truncate text-xs text-ink-600">{[row.name, showStore ? row.store : null].filter(Boolean).join(' · ')}</span>}
              <span className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">{set.columns.filter((c) => row.cells[c.label]).map((c) => <span key={c.label} className="flex flex-col"><span className="break-words text-xs text-ink-600">{c.label}</span><span className={cx('text-base tabular-nums', value(row, c.label) === null ? 'text-ink-500' : 'font-semibold text-ink-900')}>{value(row, c.label) === null ? 'Not entered' : number(value(row, c.label)!)}</span></span>)}</span>
              {photosOf(row).length > 0 && <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-brand-700"><Icon name="camera" size={14} /> {photosOf(row).length} photo{photosOf(row).length === 1 ? '' : 's'}</span>}
            </button>
          </li>
        ))}
      </ul>

      {/* Computer: the days below each other, the numbers next to each other */}
      <div className="relative hidden overflow-x-auto md:block">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-ink-50 text-left text-xs font-semibold text-ink-700">
            <tr>
              <th className="sticky left-0 z-10 whitespace-nowrap bg-ink-50 px-4 py-2.5">Date</th>
              {showPerson && <th className="px-3 py-2.5">Person</th>}
              {set.columns.map((c) => <th key={c.label} className="min-w-24 max-w-40 px-3 py-2.5 text-right align-bottom">{c.label}{unitOf(c) && <span className="font-normal text-ink-600"> ({c.unit})</span>}</th>)}
              {extras && <th className="px-3 py-2.5">Photos and notes</th>}
              <th className="px-3 py-2.5"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100">
            {set.rows.map((row) => {
              const notes = notesOf(row);
              return (
                <tr key={`${row.date}-${row.employeeId}`} className="group hover:bg-ink-50">
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-surface px-4 py-2.5 font-medium text-ink-900 group-hover:bg-ink-50">{formatDate(row.date)}<span className="block text-xs font-normal text-ink-600">{weekday(row.date)}</span></td>
                  {showPerson && <td className="px-3 py-2.5"><span className="flex items-center gap-2"><Avatar name={row.name} src={row.photoUrl} size={28} /><span className="min-w-0"><span className="block whitespace-nowrap font-medium text-ink-900">{row.name}</span>{showStore && <span className="block text-xs text-ink-600">{row.store}</span>}</span></span></td>}
                  {set.columns.map((c) => { const v = value(row, c.label); return <td key={c.label} className={cx('px-3 py-2.5 text-right tabular-nums', v === null ? 'text-ink-400' : 'font-medium text-ink-900')} title={v === null ? 'Not entered' : undefined}>{v === null ? '–' : number(v)}</td>; })}
                  {extras && <td className="max-w-64 px-3 py-2.5"><TaskPhotos ids={photosOf(row)} title={`${row.name}, ${formatDate(row.date)}`} size="sm" limit={3} />{notes.length > 0 && <p className="mt-1 truncate text-xs text-ink-600" title={notes.map((n) => `${n.label}: ${n.note}`).join('\n')}>{notes.map((n) => n.note).join('; ')}</p>}</td>}
                  <td className="px-3 py-2.5 text-right"><button type="button" className="btn-ghost btn-sm" aria-label={`Details of ${row.name}, ${formatDate(row.date)}`} title={lastOf(row) ? `Last entry at ${formatTime(lastOf(row))}` : undefined} onClick={() => onOpen(row)}>Details</button></td>
                </tr>
              );
            })}
          </tbody>
          {many && (
            <tfoot className="border-t border-ink-300 bg-ink-50 font-semibold text-ink-900">
              <tr>
                <td className="sticky left-0 z-10 bg-ink-50 px-4 py-2.5">Total</td>
                {showPerson && <td />}
                {set.columns.map((c) => <td key={c.label} className="px-3 py-2.5 text-right tabular-nums">{c.adds ? number(set.totals[c.label] ?? 0) : ''}</td>)}
                {extras && <td />}<td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}
