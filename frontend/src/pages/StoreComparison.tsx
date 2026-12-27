import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDate } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { Card, EmptyState, Field, PageHeader, SectionHeader, Skeleton } from '../components/ui';

interface Week { start: string; attendance: number | null; grooming: number | null; damaged: number; received: number; sentOut: number; openIssues: number }
interface Store { id: number; name: string; weeks: Week[] }
interface Comparison { weeks: string[]; stores: Store[] }
type Metric = 'attendance' | 'grooming' | 'damaged' | 'openIssues';

const CHARTS: { key: Metric; title: string; hint: string; unit: string }[] = [
  { key: 'attendance', title: 'Attendance', hint: 'Came to work, of everybody who was marked. Weekly offs and holidays are left out.', unit: '%' },
  { key: 'grooming', title: 'Grooming checked', hint: 'People at work whose grooming was checked that day.', unit: '%' },
  { key: 'damaged', title: 'Damaged stock', hint: 'Pieces entered as damaged in the week.', unit: '' },
  { key: 'openIssues', title: 'Open issues', hint: 'Issues not solved at the end of the week.', unit: '' },
];
const color = (i: number) => `var(--series-${(i % 8) + 1})`;
const value = (v: number | null, unit: string) => (v === null ? 'No data' : `${v.toLocaleString('en-IN')}${unit}`);
const short = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** A clean top for the scale: 1, 2 or 5 times a power of ten. */
function niceMax(max: number): number {
  if (max <= 4) return 4;
  const base = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 5, 10].map((m) => m * base).find((m) => m >= max)!;
}

function Lines({ data, metric, unit, title }: { data: Comparison; metric: Metric; unit: string; title: string }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(320);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const height = 190;
  const pad = { top: 10, right: 14, bottom: 26, left: 40 };
  const all = data.stores.flatMap((s) => s.weeks.map((w) => w[metric])).filter((v): v is number => v !== null);
  if (all.length === 0) return <div ref={box}><EmptyState title="No data in these weeks" /></div>;
  const max = unit === '%' ? 100 : niceMax(Math.max(...all));
  const n = data.weeks.length;
  const x = (i: number) => pad.left + (i * (width - pad.left - pad.right)) / Math.max(1, n - 1);
  const y = (v: number) => pad.top + (1 - v / max) * (height - pad.top - pad.bottom);
  const every = Math.ceil(n / Math.max(2, Math.floor((width - pad.left) / 58)));
  const path = (s: Store) => s.weeks.reduce((d, w, i) => (w[metric] === null ? d : `${d}${d && s.weeks[i - 1]?.[metric] !== null ? 'L' : 'M'}${x(i).toFixed(1)},${y(w[metric]!).toFixed(1)}`), '');
  const move = (clientX: number) => {
    const left = box.current!.getBoundingClientRect().left;
    setAt(Math.min(n - 1, Math.max(0, Math.round(((clientX - left - pad.left) / (width - pad.left - pad.right)) * (n - 1)))));
  };
  return (
    <div ref={box} className="relative" onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setAt(null)}>
      <svg width={width} height={height} role="img" aria-label={`${title}, ${n} weeks, one line for each store. The numbers are in the table below.`} className="block touch-pan-y">
        {[0, 0.25, 0.5, 0.75, 1].map((r) => (
          <g key={r}>
            <line x1={pad.left} x2={width - pad.right} y1={y(max * r)} y2={y(max * r)} stroke="var(--color-ink-200)" strokeWidth="1" />
            <text x={pad.left - 6} y={y(max * r) + 4} fontSize="11" textAnchor="end" fill="var(--color-ink-600)">{(max * r).toLocaleString('en-IN')}{unit}</text>
          </g>
        ))}
        {data.weeks.map((w, i) => (n - 1 - i) % every === 0 && <text key={w} x={Math.min(x(i), width - 18)} y={height - 8} fontSize="11" textAnchor="middle" fill="var(--color-ink-600)">{short(w)}</text>)}
        {at !== null && <line x1={x(at)} x2={x(at)} y1={pad.top} y2={height - pad.bottom} stroke="var(--color-ink-400)" strokeWidth="1" />}
        {data.stores.map((s, i) => <path key={s.id} d={path(s)} fill="none" stroke={color(i)} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}
        {data.stores.map((s, i) => s.weeks.map((w, k) => w[metric] !== null && (k === n - 1 || k === at) && (
          <circle key={`${s.id}-${w.start}`} cx={x(k)} cy={y(w[metric]!)} r="4.5" fill={color(i)} stroke="var(--color-surface)" strokeWidth="2" />
        )))}
      </svg>
      {at !== null && (
        <div className="pointer-events-none absolute top-1 z-10 w-44 rounded-lg border border-ink-200 bg-surface p-2 text-xs shadow-lg" style={x(at) > width / 2 ? { right: width - x(at) + 10 } : { left: x(at) + 10 }}>
          <p className="mb-1 text-ink-600">Week of {short(data.weeks[at])}</p>
          {data.stores.map((s, i) => (
            <p key={s.id} className="flex items-center gap-1.5 text-ink-800"><span className="h-0.5 w-3 shrink-0 rounded" style={{ background: color(i) }} /><span className="min-w-0 flex-1 truncate">{s.name}</span><strong className="font-semibold text-ink-900">{value(s.weeks[at][metric], unit)}</strong></p>
          ))}
        </div>
      )}
    </div>
  );
}

/** All stores side by side for the Super Admin. */
export default function StoreComparison() {
  useDocumentTitle('Compare Stores');
  const [weeks, setWeeks] = useState(8);
  const [data, setData] = useState<Comparison | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setData(await api.get<Comparison>(`/me/store-comparison?weeks=${weeks}`)); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [weeks]);
  useEffect(() => { void load(); }, [load]);

  const last = data ? data.weeks.length - 1 : 0;
  const columns: [string, (w: Week) => string][] = [
    ['Attendance', (w) => value(w.attendance, '%')], ['Grooming checked', (w) => value(w.grooming, '%')], ['Pieces received', (w) => value(w.received, '')],
    ['Pieces sent out', (w) => value(w.sentOut, '')], ['Damaged', (w) => value(w.damaged, '')], ['Open issues', (w) => value(w.openIssues, '')],
  ];
  return (
    <div className="space-y-4">
      <PageHeader title="Compare Stores" description="All stores side by side, week by week. A week starts on Monday; the last one is not over yet." />
      <div className="touch max-w-48"><Field label="Weeks"><select className="input" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>{[4, 8, 13, 26].map((n) => <option key={n} value={n}>Last {n} weeks</option>)}</select></Field></div>
      {error && <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary min-h-11" onClick={() => void load()}>Try again</button></div>}
      {!data && !error && <Card className="card-pad"><Skeleton lines={8} /></Card>}
      {data && (
        <>
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-800" aria-label="Stores">
            {data.stores.map((s, i) => <li key={s.id} className="flex items-center gap-2"><span className="h-3 w-3 rounded-full" style={{ background: color(i) }} />{s.name}</li>)}
          </ul>
          <div className="grid gap-4 md:grid-cols-2">
            {CHARTS.map((c) => <Card key={c.key} className="min-w-0 p-4"><h2 className="text-sm font-semibold text-ink-900">{c.title}</h2><p className="mb-2 text-xs text-ink-600">{c.hint}</p><Lines data={data} metric={c.key} unit={c.unit} title={c.title} /></Card>)}
          </div>
          <Card className="overflow-hidden">
            <div className="px-4 pb-3 pt-4"><SectionHeader title="The numbers" /></div>
            <ul className="divide-y divide-ink-100 border-t border-ink-100 md:hidden">
              {[...data.weeks.keys()].reverse().map((k) => (
                <li key={k} className="px-4 py-3">
                  <p className="text-sm font-semibold text-ink-900">{k === last ? 'This week' : `Week of ${formatDate(data.weeks[k])}`}</p>
                  {data.stores.map((s) => <p key={s.id} className="mt-1 text-sm text-ink-700"><strong className="font-medium text-ink-900">{s.name}</strong>: {columns.map(([label, get]) => `${label.toLowerCase()} ${get(s.weeks[k]).toLowerCase()}`).join(', ')}</p>)}
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="table-base">
                <thead><tr><th>Week</th><th>Store</th>{columns.map(([label]) => <th key={label} className="text-right">{label}</th>)}</tr></thead>
                <tbody>
                  {[...data.weeks.keys()].reverse().flatMap((k) => data.stores.map((s, i) => (
                    <tr key={`${k}-${s.id}`}><td className="font-medium text-ink-900">{i === 0 ? k === last ? 'This week' : formatDate(data.weeks[k]) : ''}</td><td>{s.name}</td>{columns.map(([label, get]) => <td key={label} className="text-right">{get(s.weeks[k])}</td>)}</tr>
                  )))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
