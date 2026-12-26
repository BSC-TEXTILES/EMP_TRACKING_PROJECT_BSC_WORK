import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { cx, formatTime, relativeTime, todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, Badge, EmptyState, Field, Modal, PageHeader, Skeleton, StatCard } from '../components/ui';
import { MapEmbed } from '../components/MapEmbed';

type State = 'in_store' | 'away' | 'store_unknown' | 'no_recent' | 'on_break' | 'not_on_duty' | 'turned_off' | 'not_started';
interface Place { latitude: number; longitude: number; accuracyM: number | null; distanceM: number | null; insideStore: boolean | null; at: string }
interface HeadPlace { employeeId: number; fullName: string; employeeCode: string; photoUrl: string | null; storeName: string; storeKnown: boolean; units: string; state: State; place: Place | null }

const WORD: Record<State, { label: string; tone: string }> = {
  in_store: { label: 'In the store', tone: 'success' }, away: { label: 'Away from the store', tone: 'danger' }, store_unknown: { label: 'On duty', tone: 'info' },
  no_recent: { label: 'No recent location', tone: 'warning' }, on_break: { label: 'On a break', tone: 'neutral' }, not_on_duty: { label: 'Not checked in', tone: 'neutral' },
  turned_off: { label: 'Location turned off', tone: 'warning' }, not_started: { label: 'Not turned on yet', tone: 'neutral' },
};
const ORDER: State[] = ['away', 'no_recent', 'turned_off', 'store_unknown', 'in_store', 'on_break', 'not_started', 'not_on_duty'];
const far = (m: number) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);
const where = (p: Place) => (p.distanceM === null ? null : p.insideStore ? 'at the store' : `${far(p.distanceM)} from the store`);

/** Where the section and department heads are while they are on duty. */
export default function HeadLocations() {
  useDocumentTitle('Head Locations');
  const [heads, setHeads] = useState<HeadPlace[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState('');
  const [open, setOpen] = useState<HeadPlace | null>(null);

  const load = useCallback(async () => {
    try { setHeads((await api.get<{ heads: HeadPlace[] }>('/head-location')).heads); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, []);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 60_000); return () => window.clearInterval(t); }, [load]);
  useSocketEvent('head-location:updated', () => void load());

  const count = (...states: State[]) => heads?.filter((h) => states.includes(h.state)).length ?? 0;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (heads ?? []).filter((h) => (!only || h.state === only) && (!q || [h.fullName, h.employeeCode, h.units, h.storeName].some((v) => v.toLowerCase().includes(q))))
      .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.fullName.localeCompare(b.fullName));
  }, [heads, search, only]);
  const unset = [...new Set((heads ?? []).filter((h) => !h.storeKnown).map((h) => h.storeName))];

  return (
    <div className="space-y-4">
      <PageHeader title="Head Locations" description="Where section and department heads are while they are checked in. Each head turns this on from their own phone, and it is sent while the app is open." />
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}<button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>Try again</button></div>}
      {!heads ? !error && <div className="card p-4"><Skeleton lines={7} /></div> : heads.length === 0 ? <div className="card"><EmptyState title="No heads yet" description="Assign heads in Floors & Sections, under Heads." /></div> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="In the store" value={count('in_store')} tone="success" />
            <StatCard label="Away from the store" value={count('away')} tone={count('away') ? 'danger' : 'neutral'} />
            <StatCard label="On duty, no location" value={count('no_recent', 'turned_off', 'not_started')} tone={count('no_recent', 'turned_off') ? 'warning' : 'neutral'} />
            <StatCard label="Not checked in" value={count('not_on_duty')} />
          </div>
          {unset.length > 0 && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {unset.join(' and ')} {unset.length === 1 ? 'has' : 'have'} no map position yet, so the page cannot tell whether heads are in the store. Set latitude, longitude and radius under <Link className="font-medium underline" to="/organization">Organisation</Link>.
            </p>
          )}
          <div className="touch grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
            <Field label="Search"><input type="search" className="input" placeholder="Name, ID, department or store" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
            <Field label="Show"><select className="input" value={only} onChange={(e) => setOnly(e.target.value)}><option value="">Everyone</option>{ORDER.map((s) => <option key={s} value={s}>{WORD[s].label}</option>)}</select></Field>
          </div>
          {shown.length === 0 ? <div className="card"><EmptyState title="Nobody matches that" description="Change the search or the filter." /></div> : (
            <ul className="card divide-y divide-ink-100">
              {shown.map((h) => (
                <li key={h.employeeId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Avatar name={h.fullName} src={h.photoUrl} size={40} />
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="text-sm font-medium text-ink-900">{h.fullName} <span className="font-normal text-ink-500">{h.employeeCode}</span></p>
                    <p className="text-sm text-ink-600">{h.units}, {h.storeName}</p>
                    {h.place && <p className="text-sm text-ink-700">{[where(h.place), relativeTime(h.place.at)].filter(Boolean).join(', ')}</p>}
                  </div>
                  <Badge tone={WORD[h.state].tone}>{WORD[h.state].label}</Badge>
                  <button type="button" className="btn-secondary max-sm:min-h-11 max-sm:w-full" onClick={() => setOpen(h)}>See the day</button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {open && <Day head={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Day({ head, onClose }: { head: HeadPlace; onClose: () => void }) {
  const [date, setDate] = useState(todayDateString);
  const [points, setPoints] = useState<Place[] | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setPoints(null); setAt(null); setError('');
    api.get<{ points: Place[] }>(`/head-location/${head.employeeId}/day?date=${date}`)
      .then((r) => { if (live) setPoints([...r.points].reverse()); }).catch((e) => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
  }, [head.employeeId, date]);
  const point = points?.find((p) => p.at === at) ?? points?.[0] ?? null;
  return (
    <Modal open onClose={onClose} size="lg" title={head.fullName} description={`${head.units}, ${head.storeName}`}>
      <div className="touch space-y-3">
        <Field label="Date"><input type="date" className="input" max={todayDateString()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {!points ? !error && <Skeleton lines={5} /> : !point ? <EmptyState title="No locations on this day" description="A location is kept only while the head is checked in, has turned it on and has the app open." /> : (
          <>
            <MapEmbed latitude={point.latitude} longitude={point.longitude} accuracyM={point.accuracyM} title={`Location of ${head.fullName} at ${formatTime(point.at)}`} />
            <ul className="max-h-60 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
              {points.map((p) => (
                <li key={p.at}>
                  <button type="button" aria-pressed={p.at === point.at} onClick={() => setAt(p.at)} className={cx('flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm', p.at === point.at ? 'bg-brand-50' : 'hover:bg-ink-50')}>
                    <span className="font-medium text-ink-900">{formatTime(p.at)}</span>
                    <span className={p.insideStore === false ? 'font-medium text-red-700' : 'text-ink-600'}>{where(p) ?? (p.accuracyM !== null ? `within ${far(p.accuracyM)}` : '')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}
