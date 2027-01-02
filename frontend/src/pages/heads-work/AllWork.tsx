import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage, fileUrl } from '../../lib/api';
import { cx, formatTime } from '../../lib/format';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Badge, EmptyState, ProgressBar, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';

type State = 'done' | 'wip' | 'not_done' | 'na' | 'open';
type Kind = 'task' | 'sop' | 'checklist';
interface Item { kind: Kind; id: number; title: string; people: number[]; state: State; at: string | null; late: boolean; due: string | null; value: string | null; note: string | null; photoId: number | null; photoIsImage: boolean; photoIds: number[]; checkedBy: string | null; toCheck: boolean }
interface Person { id: number; name: string; photoUrl: string | null; kind: string; role: string; store: string | null; units: { scope: string; name: string; department: string | null }[] }
interface Work { people: Person[]; items: Item[] }
type Show = '' | 'done' | 'wip' | 'open' | 'late' | 'not_done' | 'check';

const KIND: Record<Kind, string> = { task: 'Task', sop: 'Daily SOP', checklist: 'Checklist' };
const SHOW: [Show, string, (i: Item) => boolean][] = [
  ['', 'Everything', () => true], ['done', 'Done', (i) => i.state === 'done'], ['wip', 'WIP', (i) => i.state === 'wip'], ['open', 'Not done yet', (i) => i.state === 'open'], ['late', 'Late', (i) => i.late],
  ['not_done', 'Could not do', (i) => i.state === 'not_done'], ['check', 'To check', (i) => i.toCheck],
];
const PARTS: [string, number, number][] = [['Evening', 16, 24], ['Afternoon', 12, 16], ['Morning', 0, 12]];
const STEP = 40;
const hourIn = (iso: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(new Date(iso))) % 24;

/** Every task, SOP and checklist question of the heads on one day, with the time, the person and the photo. */
export function AllWork({ date, onPerson }: { date: string; onPerson: (id: number) => void }) {
  const [data, setData] = useState<Work | null>(null);
  const [error, setError] = useState('');
  const [show, setShow] = useState<Show>('');
  const [kind, setKind] = useState<Kind | ''>('');
  const [department, setDepartment] = useState('');
  const [person, setPerson] = useState('');
  const [search, setSearch] = useState('');
  const [byPerson, setByPerson] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api.get<Work>(`/heads-work/all?date=${date}`)); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [date]);
  useEffect(() => { setData(null); void load(); const t = window.setInterval(() => void load(), 120_000); return () => window.clearInterval(t); }, [load]);
  useSocketEvent('task:updated', () => void load());

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data]);
  const departments = useMemo(() => [...new Set((data?.people ?? []).flatMap((p) => p.units.map((u) => u.department ?? u.name)))].filter(Boolean).sort(), [data]);
  const inDepartment = useCallback((id: number) => !department || Boolean(people.get(id)?.units.some((u) => (u.department ?? u.name) === department)), [department, people]);
  /** After every filter except done or not done, so the numbers on those buttons are right. */
  const found = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.items ?? []).filter((i) => (!kind || i.kind === kind) && i.people.some((id) => inDepartment(id) && (!person || id === Number(person)))
      && (!q || i.title.toLowerCase().includes(q) || i.people.some((id) => { const p = people.get(id); return p && [p.name, ...p.units.map((u) => u.name)].some((v) => v.toLowerCase().includes(q)); })));
  }, [data, kind, person, search, inDepartment, people]);
  const shown = found.filter(SHOW.find(([key]) => key === show)![2]);

  if (error && !data) return <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary min-h-11" onClick={() => void load()}>Try again</button></div>;
  if (!data) return <div className="card p-4"><Skeleton lines={8} /></div>;
  if (data.people.length === 0) return <div className="card"><EmptyState title="No heads yet" description="Assign heads in Floors & Sections, under Heads." /></div>;

  const counted = found.filter((i) => i.state !== 'na');
  const done = counted.filter((i) => i.state === 'done').length;
  const groups = byPerson
    ? data.people.map((p) => ({ key: String(p.id), title: p.name, person: p, rows: shown.filter((i) => i.people.includes(p.id)) }))
    : [
      ...PARTS.map(([title, from, to]) => ({ key: title, title, person: null, rows: shown.filter((i) => i.at && hourIn(i.at) >= from && hourIn(i.at) < to) })),
      { key: 'open', title: 'Not done yet', person: null, rows: shown.filter((i) => !i.at && i.state === 'open') },
      { key: 'none', title: 'Without a time', person: null, rows: shown.filter((i) => !i.at && i.state !== 'open') },
    ];

  return (
    <div className="touch space-y-4">
      <section className="card space-y-3 p-4">
        <p className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="text-base font-semibold text-ink-900"><span className="text-2xl tabular-nums">{done}</span> of <span className="tabular-nums">{counted.length}</span> done</span>
          <span className="text-sm text-ink-600">{data.people.length} {data.people.length === 1 ? 'person' : 'people'}</span></p>
        <ProgressBar value={counted.length ? (done / counted.length) * 100 : 0} tone="success" />
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {SHOW.map(([key, label, test]) => {
            const n = found.filter(test).length;
            if (key && n === 0 && show !== key) return null;
            return (
              <button key={label} type="button" aria-pressed={show === key} onClick={() => setShow(key)}
                className={cx('min-h-11 rounded-full border px-3.5 text-sm font-medium', show === key ? 'border-brand-700 bg-brand-700 text-white' : key === 'late' || key === 'not_done' ? 'border-red-200 bg-surface text-red-700' : 'border-ink-300 bg-surface text-ink-800')}>
                {label} <span className="tabular-nums">{n}</span>
              </button>
            );
          })}
        </div>
      </section>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <select className="input min-h-11 min-w-0" aria-label="Kind of work" value={kind} onChange={(e) => setKind(e.target.value as Kind | '')}>
          <option value="">All work</option><option value="task">Tasks</option><option value="sop">Daily SOPs</option><option value="checklist">Checklist</option>
        </select>
        <select className="input min-h-11 min-w-0" aria-label="Department" value={department} onChange={(e) => { setDepartment(e.target.value); setPerson(''); }}>
          <option value="">All departments</option>{departments.map((d) => <option key={d}>{d}</option>)}
        </select>
        <select className="input min-h-11 min-w-0" aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Everybody</option>{data.people.filter((p) => inDepartment(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select className="input min-h-11 min-w-0" aria-label="Order" value={byPerson ? 'person' : 'time'} onChange={(e) => setByPerson(e.target.value === 'person')}>
          <option value="time">By time</option><option value="person">By person</option>
        </select>
        <input type="search" className="input col-span-2 min-h-11 min-w-0 sm:col-span-4" placeholder="Find work, a person or a section" aria-label="Find work" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {shown.length === 0 && <div className="card"><EmptyState title={data.items.length === 0 ? 'No work was planned for this day' : 'Nothing found'} description={data.items.length === 0 ? 'Tasks, daily SOPs and checklists of the heads appear here.' : 'Change the filters above.'} /></div>}
      {groups.filter((g) => g.rows.length > 0).map((g) => <Group key={g.key} title={g.title} person={g.person} rows={g.rows} people={people} onPerson={onPerson} />)}
    </div>
  );
}

function Group({ title, person, rows, people, onPerson }: { title: string; person: Person | null; rows: Item[]; people: Map<number, Person>; onPerson: (id: number) => void }) {
  const [limit, setLimit] = useState(STEP);
  const done = rows.filter((r) => r.state === 'done').length;
  return (
    <section className="card overflow-hidden">
      <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ink-200 bg-ink-50 px-4 py-3">
        {person && <Avatar name={person.name} src={person.photoUrl} size={36} />}
        <span className="min-w-0 flex-1">
          <span className="block break-words text-base font-semibold text-ink-900">{title}</span>
          {person && <span className="block text-sm text-ink-600">{person.units.map((u) => u.name).join(', ') || person.role}</span>}
        </span>
        <span className="text-sm tabular-nums text-ink-700">{person ? `${done} of ${rows.length} done` : rows.length}</span>
      </h2>
      <ul className="divide-y divide-ink-100">
        {rows.slice(0, limit).map((i) => <Row key={`${i.kind}-${i.id}-${i.people[0]}`} item={i} people={person ? [] : i.people.flatMap((id) => people.get(id) ?? [])} onPerson={onPerson} />)}
      </ul>
      {rows.length > limit && <button type="button" className="min-h-12 w-full border-t border-ink-100 text-sm font-medium text-brand-700" onClick={() => setLimit((n) => n + STEP * 2)}>Show more ({rows.length - limit})</button>}
    </section>
  );
}

function Row({ item: i, people, onPerson }: { item: Item; people: Person[]; onPerson: (id: number) => void }) {
  return (
    <li className="flex gap-3 px-4 py-3">
      <span className="w-12 shrink-0 pt-0.5 text-sm tabular-nums text-ink-700">{i.at ? formatTime(i.at).slice(0, 5) : i.due ?? ''}</span>
      <span className={cx('mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full', i.state === 'done' ? 'bg-emerald-100 text-emerald-700' : i.state === 'wip' ? 'bg-amber-100 text-amber-800' : i.state === 'not_done' || i.late ? 'bg-red-100 text-red-700' : 'bg-ink-100 text-ink-500')}>
        <Icon name={i.state === 'done' ? 'check' : i.state === 'not_done' ? 'close' : i.state === 'na' ? 'minus' : 'clock'} size={14} />
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="break-words text-sm font-medium text-ink-900">{i.title}</p>
        {people.map((p) => (
          <button key={p.id} type="button" className="-my-1 mr-3 inline-flex min-h-11 max-w-full items-center text-left text-sm text-ink-700" onClick={() => onPerson(p.id)}>
            <span className="min-w-0 break-words"><strong className="font-semibold">{p.name}</strong>{p.units.length > 0 && `, ${p.units.map((u) => u.name).join(', ')}`}</span>
          </button>
        ))}
        {i.value && <p className="break-words text-sm text-ink-900">{i.value}</p>}
        {i.note && <p className="break-words text-sm text-ink-600">{i.note}</p>}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-600">
          {KIND[i.kind]}
          {i.late && <Badge tone="danger">Late</Badge>}
          {i.state === 'not_done' && <Badge tone="danger">Could not do</Badge>}
          {i.state === 'na' && <Badge>NA</Badge>}
          {i.toCheck ? <Link to={`/tasks?task=${i.id}`} className="inline-flex min-h-11 items-center font-medium text-brand-700 underline">Check this task</Link> : i.checkedBy && <span>Checked by {i.checkedBy}</span>}
          {i.photoId && !i.photoIsImage && <a href={fileUrl(i.photoId)} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-medium text-brand-700 underline">Open the paper</a>}
        </p>
        {i.photoIds.length > 1 && (
          <ul className="flex flex-wrap gap-2 pt-1">
            {i.photoIds.map((id, n) => <li key={id}><a href={fileUrl(id)} target="_blank" rel="noreferrer" aria-label={`Open photo ${n + 1} of ${i.title}`}><img src={fileUrl(id)} alt={`Photo ${n + 1} of ${i.title}`} loading="lazy" className="h-16 w-16 rounded-lg border border-ink-200 object-cover" /></a></li>)}
          </ul>
        )}
      </div>
      {i.photoId && i.photoIsImage && i.photoIds.length < 2 && (
        <a href={fileUrl(i.photoId)} target="_blank" rel="noreferrer" className="shrink-0" aria-label={`Open the photo of ${i.title}`}>
          <img src={fileUrl(i.photoId)} alt={`Photo of ${i.title}`} loading="lazy" className="h-16 w-16 rounded-lg border border-ink-200 object-cover" />
        </a>
      )}
    </li>
  );
}
