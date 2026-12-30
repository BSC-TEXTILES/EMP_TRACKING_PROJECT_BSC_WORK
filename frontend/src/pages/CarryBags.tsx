import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { USUAL_SIZES } from '../lib/carryBags';
import { useApi, useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { cx, formatDate, formatTime, shiftDate, weekday } from '../lib/format';
import { EmptyState, Modal, PageHeader, Skeleton } from '../components/ui';
import { Icon } from '../components/icons';

interface Size { id: number; name: string; inHand: number; active: boolean; countedOn: string | null }
interface Day { date: string; used: Record<number, number>; received: Record<number, number>; left: Record<number, number>; by: string | null; at: string | null }
interface Bags {
  stores: { id: number; name: string }[]; locationId: number; storeName: string; canEdit: boolean; today: string; firstDay: string; from: string; to: string;
  sizes: Size[]; recent: Record<string, Record<number, number>>; days: Day[];
}

const number = (n: number) => n.toLocaleString('en-IN');
const total = (list: Record<number, number>) => Object.values(list).reduce((sum, n) => sum + n, 0);

/** Carry bags by size: in hand now, used today, and every day before. */
export default function CarryBags() {
  useDocumentTitle('Carry Bags');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const query = new URLSearchParams([...params].filter(([k]) => ['locationId', 'from', 'to'].includes(k))).toString();
  const { data, error, reload } = useApi<Bags>(`/carry-bags${query ? `?${query}` : ''}`);
  const [sizesOpen, setSizesOpen] = useState(false);
  useSocketEvent('bags:updated', () => void reload());

  const change = (values: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) next.set(key, value);
    setParams(next, { replace: true });
  };
  const active = data?.sizes.filter((s) => s.active) ?? [];

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title="Carry Bags" description={data?.canEdit ? 'How many bags of each size are in hand, and how many are used every day.' : 'Bags in hand and bags used every day, by size, as the packing supervisor enters them.'}
        actions={<>
          {data?.canEdit && active.length > 0 && <button type="button" className="btn-secondary" onClick={() => setSizesOpen(true)}><Icon name="edit" size={16} /> Bag sizes</button>}
          {user?.packing ? <Link to="/support-requests?ask=bags" className="btn-primary"><Icon name="send" size={16} /> Ask for bags</Link> : <Link to="/support-requests" className="btn-secondary"><Icon name="send" size={16} /> Requests</Link>}
        </>} />
      {data && data.stores.length > 1 && (
        <label className="block text-sm font-medium text-ink-700 sm:w-64">Store
          <select className="input mt-1" value={data.locationId} onChange={(e) => change({ locationId: e.target.value })}>{data.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        </label>
      )}
      {error && !data && <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary" onClick={() => void reload()}>Try again</button></div>}
      {!data && !error && <div className="card p-4"><Skeleton lines={8} /></div>}
      {data && active.length === 0 && (data.canEdit
        ? <section className="card p-4"><h2 className="text-base font-semibold text-ink-900">Which bag sizes do you use?</h2><p className="mb-3 text-sm text-ink-600">Count the bags and write how many of each size are in hand now. You can change the names.</p><AddSizes key={data.locationId} locationId={data.locationId} start={USUAL_SIZES} onSaved={() => void reload()} /></section>
        : <div className="card"><EmptyState title="No bag sizes yet" description="They appear here when the packing supervisor adds them." /></div>)}
      {data && active.length > 0 && (
        <>
          <section aria-label="In hand now">
            <h2 className="mb-2 text-base font-semibold text-ink-900">In hand now</h2>
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {active.map((s) => (
                <li key={s.id} className="card px-4 py-3">
                  <span className="block break-words text-sm text-ink-600">{s.name}</span>
                  <span className={cx('block text-2xl font-semibold tabular-nums', s.inHand === 0 ? 'text-red-700' : 'text-ink-900')}>{number(s.inHand)}</span>
                  <span className="block text-xs text-ink-600">{s.countedOn ? `Counted ${s.countedOn === data.today ? 'today' : formatDate(s.countedOn)}` : 'Not counted yet'}</span>
                </li>
              ))}
            </ul>
          </section>
          {data.canEdit && <Entry key={data.locationId} data={data} sizes={active} onSaved={reload} />}
        </>
      )}
      {data && data.sizes.length > 0 && <DayByDay data={data} onPeriod={(from, to) => change({ from, to })} />}
      {data && sizesOpen && <SizesModal data={data} sizes={active} onClose={() => setSizesOpen(false)} onChanged={() => void reload()} />}
    </div>
  );
}

/** Used on a day and, for today, what is in hand. What is in hand follows the number used until it is counted. */
function Entry({ data, sizes, onSaved }: { data: Bags; sizes: Size[]; onSaved: () => Promise<void> }) {
  const { toast } = useToast();
  const [date, setDate] = useState(data.today);
  const [used, setUsed] = useState<Record<number, string>>({});
  const [hand, setHand] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isToday = date === data.today;
  const yesterday = shiftDate(data.today, -1);
  useEffect(() => { setUsed({}); setHand({}); setError(''); }, [date]);

  const saved = (id: number): number | null => data.recent[date]?.[id] ?? null;
  const usedOf = (id: number) => used[id] ?? (saved(id) === null ? '' : String(saved(id)));
  const after = (s: Size) => Math.max(0, s.inHand - (Number(usedOf(s.id)) || 0) + (saved(s.id) ?? 0));
  const lines = sizes.map((s) => ({
    id: s.id,
    used: used[s.id] !== undefined && used[s.id] !== '' && Number(used[s.id]) !== saved(s.id) ? Number(used[s.id]) : null,
    inHand: isToday && hand[s.id] !== undefined && hand[s.id] !== '' ? Number(hand[s.id]) : null,
  })).filter((l) => l.used !== null || l.inHand !== null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/carry-bags', { locationId: data.locationId, date, lines });
      await onSaved();
      setUsed({}); setHand({});
      toast('Saved.', 'success');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const field = 'input w-full text-right tabular-nums';
  return (
    <section className="card p-4" aria-label="Enter bags">
      <h2 className="text-base font-semibold text-ink-900">Bags used</h2>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:flex sm:items-center">
        {([[data.today, 'Today'], [yesterday, 'Yesterday']] as const).map(([d, label]) => (
          <button key={d} type="button" aria-pressed={date === d} onClick={() => setDate(d)} className={cx('min-h-11 rounded-lg border px-4 text-sm font-medium', date === d ? 'border-brand-600 bg-brand-50 text-brand-900' : 'border-ink-300 text-ink-700')}>{label}</button>
        ))}
        <input type="date" className="input col-span-2 h-11 sm:w-44" aria-label="Another day" min={data.firstDay} max={data.today} value={date} onChange={(e) => e.target.value && e.target.value >= data.firstDay && e.target.value <= data.today && setDate(e.target.value)} />
      </div>
      {!isToday && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">You are filling in {formatDate(date)}.</p>}
      <form className="mt-3 max-w-xl space-y-3" onSubmit={(e) => void save(e)}>
        <div className={cx('grid items-center gap-x-3 gap-y-2', isToday ? 'grid-cols-[minmax(0,1fr)_6.5rem_6.5rem]' : 'grid-cols-[minmax(0,1fr)_6.5rem]')}>
          <span className="text-xs font-medium text-ink-600">Size</span><span className="text-right text-xs font-medium text-ink-600">Used</span>{isToday && <span className="text-right text-xs font-medium text-ink-600">In hand</span>}
          {sizes.map((s) => (
            <div key={s.id} className="contents">
              <span className="min-w-0 break-words text-base font-medium text-ink-900">{s.name}</span>
              <input className={field} type="number" inputMode="numeric" min={0} max={999999} placeholder="0" aria-label={`${s.name} used`} value={usedOf(s.id)} onChange={(e) => setUsed((n) => ({ ...n, [s.id]: e.target.value }))} />
              {isToday && <input className={field} type="number" inputMode="numeric" min={0} max={999999} aria-label={`${s.name} in hand`} value={hand[s.id] ?? String(after(s))} onChange={(e) => setHand((n) => ({ ...n, [s.id]: e.target.value }))} />}
            </div>
          ))}
        </div>
        {isToday && <p className="text-sm text-ink-600">Bags in hand go down by themselves when you enter what was used. If you count a different number, write it over.</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button type="submit" className="btn-primary min-h-11 w-full sm:w-auto" disabled={busy || lines.length === 0}>{busy ? 'Saving…' : 'Save'}</button>
      </form>
    </section>
  );
}

function DayByDay({ data, onPeriod }: { data: Bags; onPeriod: (from: string, to: string) => void }) {
  const month = `${data.today.slice(0, 7)}-01`;
  const lastEnd = shiftDate(month, -1);
  const presets = [
    { label: 'Last 7 days', from: shiftDate(data.today, -6), to: data.today }, { label: 'This month', from: month, to: data.today }, { label: 'Last month', from: `${lastEnd.slice(0, 7)}-01`, to: lastEnd },
  ];
  const sum = (key: 'used' | 'received', id: number) => data.days.reduce((n, d) => n + (d[key][id] ?? 0), 0);
  const allUsed = data.days.reduce((n, d) => n + total(d.used), 0);
  const cell = (d: Day, s: Size) => (
    <>
      <span className={cx('block tabular-nums', d.used[s.id] === undefined ? 'text-ink-400' : 'font-semibold text-ink-900')} title={d.used[s.id] === undefined ? 'Not entered' : undefined}>{d.used[s.id] === undefined ? '–' : number(d.used[s.id])}</span>
      {d.received[s.id] !== undefined && <span className="block text-xs text-emerald-800">{number(d.received[s.id])} received</span>}
      {d.left[s.id] !== undefined && <span className="block text-xs text-ink-600">{number(d.left[s.id])} left</span>}
    </>
  );
  return (
    <section className="card overflow-hidden" aria-label="Day by day">
      <div className="space-y-3 border-b border-ink-100 p-4">
        <h2 className="text-base font-semibold text-ink-900">Day by day</h2>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {presets.map((p) => { const on = p.from === data.from && p.to === data.to; return <button key={p.label} type="button" aria-pressed={on} onClick={() => onPeriod(p.from, p.to)} className={cx('min-h-10 shrink-0 whitespace-nowrap rounded-lg border px-3 text-sm font-medium', on ? 'border-brand-600 bg-brand-50 text-brand-900' : 'border-ink-300 text-ink-700')}>{p.label}</button>; })}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <label className="flex min-w-0 flex-col text-xs font-medium text-ink-600">From<input type="date" className="input mt-1 sm:w-40" value={data.from} max={data.to} onChange={(e) => e.target.value && onPeriod(e.target.value, e.target.value > data.to ? e.target.value : data.to)} /></label>
          <label className="flex min-w-0 flex-col text-xs font-medium text-ink-600">To<input type="date" className="input mt-1 sm:w-40" value={data.to} min={data.from} max={data.today} onChange={(e) => e.target.value && onPeriod(data.from, e.target.value)} /></label>
        </div>
      </div>
      {data.days.length === 0 ? <EmptyState title="Nothing was entered in these days" description="Choose other days to look further back." /> : (
        <>
          <ul className="divide-y divide-ink-100 md:hidden">
            {data.days.length > 1 && <li className="bg-ink-50 px-4 py-3"><p className="text-sm font-semibold text-ink-900">Used in these days: {number(allUsed)}</p><p className="text-sm text-ink-700">{data.sizes.map((s) => `${s.name} ${number(sum('used', s.id))}`).join(', ')}</p></li>}
            {data.days.map((d) => (
              <li key={d.date} className="px-4 py-3">
                <p className="flex items-baseline justify-between gap-3 text-sm"><strong className="font-semibold text-ink-900">{formatDate(d.date)}</strong><span className="text-ink-700">{number(total(d.used))} used</span></p>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">{data.sizes.map((s) => <div key={s.id}><dt className="break-words text-xs text-ink-600">{s.name}</dt><dd>{cell(d, s)}</dd></div>)}</dl>
                {d.by && <p className="mt-2 text-xs text-ink-600">{d.by}{d.at ? `, ${formatTime(d.at)}` : ''}</p>}
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-ink-50 text-left text-xs font-semibold text-ink-700"><tr><th className="px-4 py-2.5">Date</th>{data.sizes.map((s) => <th key={s.id} className="px-3 py-2.5 text-right">{s.name}</th>)}<th className="px-3 py-2.5 text-right">Total used</th><th className="px-4 py-2.5">Entered by</th></tr></thead>
              <tbody className="divide-y divide-ink-100">
                {data.days.map((d) => (
                  <tr key={d.date} className="align-top hover:bg-ink-50">
                    <td className="whitespace-nowrap px-4 py-2.5 font-medium text-ink-900">{formatDate(d.date)}<span className="block text-xs font-normal text-ink-600">{weekday(d.date)}</span></td>
                    {data.sizes.map((s) => <td key={s.id} className="px-3 py-2.5 text-right">{cell(d, s)}</td>)}
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-ink-900">{number(total(d.used))}</td>
                    <td className="px-4 py-2.5 text-ink-700">{d.by ?? ''}{d.at && <span className="block text-xs text-ink-600">{formatTime(d.at)}</span>}</td>
                  </tr>
                ))}
              </tbody>
              {data.days.length > 1 && <tfoot className="border-t border-ink-300 bg-ink-50 font-semibold text-ink-900"><tr className="align-top"><td className="px-4 py-2.5">Total</td>{data.sizes.map((s) => <td key={s.id} className="px-3 py-2.5 text-right tabular-nums">{number(sum('used', s.id))}{sum('received', s.id) > 0 && <span className="block text-xs font-normal text-emerald-800">{number(sum('received', s.id))} received</span>}</td>)}<td className="px-3 py-2.5 text-right tabular-nums">{number(allUsed)}</td><td /></tr></tfoot>}
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function AddSizes({ locationId, start, onSaved }: { locationId: number; start: string[]; onSaved: () => void }) {
  const [rows, setRows] = useState(() => start.map((name) => ({ name, inHand: '' })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const line = (i: number, next: Partial<{ name: string; inHand: string }>) => setRows((list) => list.map((x, n) => (n === i ? { ...x, ...next } : x)));
  const named = rows.filter((r) => r.name.trim());
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/carry-bags/sizes', { locationId, sizes: named.map((r) => ({ name: r.name.trim(), inHand: Number(r.inHand) || 0 })) });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="touch max-w-xl space-y-2" onSubmit={(e) => void save(e)}>
      {rows.map((r, i) => (
        <div key={i} className="flex gap-2">
          <input className="input min-w-0 flex-1" maxLength={40} placeholder="Size, for example Medium" aria-label={`Size ${i + 1}`} value={r.name} onChange={(e) => line(i, { name: e.target.value })} />
          <input className="input w-24 shrink-0 text-right" type="number" inputMode="numeric" min={0} max={999999} placeholder="In hand" aria-label={`Size ${i + 1} in hand`} value={r.inHand} onChange={(e) => line(i, { inHand: e.target.value })} />
          <button type="button" className="btn-ghost shrink-0 px-2" aria-label={`Remove size ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows((list) => list.filter((_, n) => n !== i))}><Icon name="close" size={18} /></button>
        </div>
      ))}
      <button type="button" className="btn-ghost -ml-2" onClick={() => setRows((list) => [...list, { name: '', inHand: '' }])}><Icon name="plus" size={18} /> Add another size</button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" className="btn-primary w-full sm:w-auto" disabled={busy || named.length === 0}>{busy ? 'Saving…' : 'Save sizes'}</button>
    </form>
  );
}

function SizesModal({ data, sizes, onClose, onChanged }: { data: Bags; sizes: Size[]; onClose: () => void; onChanged: () => void }) {
  const [removing, setRemoving] = useState<Size | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try { await api.del(`/carry-bags/sizes/${removing.id}`); setRemoving(null); setError(''); onChanged(); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open size="sm" onClose={onClose} title="Bag sizes" description={data.storeName}>
      <div className="touch space-y-4">
        <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
          {sizes.map((s) => <li key={s.id} className="flex min-h-14 items-center gap-2 px-3 py-1.5"><span className="min-w-0 flex-1 break-words text-sm font-medium text-ink-900">{s.name}</span><span className="text-sm tabular-nums text-ink-600">{number(s.inHand)}</span><button type="button" className="btn-ghost shrink-0 px-2" aria-label={`Take ${s.name} off the list`} onClick={() => setRemoving(s)}><Icon name="close" size={18} /></button></li>)}
        </ul>
        {removing && (
          <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <p>Take {removing.name} off the list? The days it was used on stay.</p>
            <div className="flex gap-2"><button type="button" className="btn-secondary" onClick={() => setRemoving(null)}>Back</button><button type="button" className="btn-primary" disabled={busy} onClick={() => void remove()}>Take off</button></div>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <h3 className="text-sm font-semibold text-ink-900">Add a size</h3>
        <AddSizes key={sizes.length} locationId={data.locationId} start={['']} onSaved={onChanged} />
      </div>
    </Modal>
  );
}
