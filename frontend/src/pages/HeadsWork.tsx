import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { cx, formatTime, todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { Avatar, Badge, EmptyState, Modal, PageHeader, Skeleton, Tabs } from '../components/ui';
import { AllWork } from './heads-work/AllWork';

interface Count { done: number; all: number }
interface Head {
  id: number; name: string; employeeCode: string; photoUrl: string | null; role: string; store: string | null; canSignIn: boolean; kind: 'department' | 'section' | 'junior_admin' | 'supervisor'; units: { scope: string; name: string }[];
  checkInAt: string | null; checkOutAt: string | null; dayStatus: string | null; team: { all: number; marked: number; present: number; submittedAt: string | null; submittedBy: string | null } | null; marked: number;
  checklist: (Count & { submittedAt: string | null }) | null; sops: Count; tasks: Count; eodAt: string | null; eodBy: string | null; lastAt: string | null;
}
type Result = 'done' | 'wip' | 'not_done' | 'na' | 'open';
interface Detail {
  person: Head;
  submissions: { at: string | null; by: string | null; remarks: string | null }[];
  checklist: { id: number; title: string; label: string | null; result: Result; note: string | null; at: string | null }[];
  sops: { id: number; title: string; status: string; remarks: string | null; at: string | null }[];
  tasks: { id: number; title: string; status: string; at: string | null }[];
  steps: { at: string; what: string; about: string | null }[];
}

const KIND = { department: 'Department head', section: 'Section head', junior_admin: 'Junior Admin Manager', supervisor: 'Supervisor without a section' } as const;
const SOP_WORD: Record<string, string> = { completed: 'Done', not_completed: 'Could not do', not_applicable: 'NA', pending: 'Not done yet' };
const isDone = (status: string) => ['completed', 'verified', 'approved', 'pending_approval'].includes(status);

/** The parts of a head's day: what is finished is green, what was started amber, what is missing plain. */
function partsOf(h: Head) {
  const parts: { label: string; value: string; tone: 'good' | 'part' | 'none' }[] = [];
  // With two heads, what one of them sent counts for both.
  const by = (name: string | null) => (name ? ` by ${name}` : '');
  const count = (label: string, c: Count, sent?: string | null, who: string | null = null) => { if (c.all > 0) parts.push({ label, value: sent ? `Sent ${formatTime(sent)}${by(who)}` : `${c.done} of ${c.all}`, tone: sent || c.done >= c.all ? 'good' : c.done > 0 ? 'part' : 'none' }); };
  if (h.team) count('Team attendance', { done: h.team.marked, all: h.team.all }, h.team.submittedAt, h.team.submittedBy);
  else parts.push({ label: 'Attendance marked', value: h.marked === 1 ? '1 person' : `${h.marked} people`, tone: h.marked > 0 ? 'good' : 'none' });
  if (h.checklist) count('Checklist', h.checklist, h.checklist.submittedAt);
  if (h.checklist?.all === 0) parts.push({ label: 'Checklist', value: 'No list yet', tone: 'none' });
  count('Daily SOPs', h.sops);
  count('Tasks', h.tasks);
  if (h.team) parts.push({ label: 'End-of-day report', value: h.eodAt ? `Sent ${formatTime(h.eodAt)}${by(h.eodBy)}` : 'Not sent', tone: h.eodAt ? 'good' : 'none' });
  return parts;
}
const PART_TONE = { good: 'text-emerald-800', part: 'text-amber-800', none: 'text-ink-700' };

/** What the section heads, department heads and Junior Admin Managers did on a day. */
export default function HeadsWork() {
  useDocumentTitle('Heads at Work');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [date, setDate] = useState(todayDateString);
  const [people, setPeople] = useState<Head[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const open = Number(params.get('person')) || null;
  // The message about a report opens the day of that report, also when it is read later.
  const asked = params.get('date');
  useEffect(() => { if (asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= todayDateString()) setDate(asked); }, [asked]);
  const view = params.get('view') === 'people' ? 'people' : 'work';
  const go = (next: { view?: string; person?: number | null }) => {
    const v = next.view ?? view;
    setParams({ ...(v === 'people' ? { view: v } : {}), ...(next.person ? { person: String(next.person) } : {}) });
  };
  const load = useCallback(async () => {
    try { setPeople((await api.get<{ people: Head[] }>(`/heads-work?date=${date}`)).people); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [date]);
  useEffect(() => { if (view !== 'people') return undefined; void load(); const t = window.setInterval(() => void load(), 120_000); return () => window.clearInterval(t); }, [load, view]);

  const kinds = [...new Set((people ?? []).map((p) => p.kind))];
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (people ?? []).filter((p) => (!kind || p.kind === kind) && (!q || [p.name, p.employeeCode, p.store ?? '', ...p.units.map((u) => u.name)].some((v) => v.toLowerCase().includes(q))));
  }, [people, search, kind]);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title="Heads at Work" description={user?.headView ? 'Everything the section heads of your department did, from the morning on.' : 'Everything the section heads, department heads and Junior Admin Managers did, from the morning on.'} />
      <div className="touch"><Tabs ariaLabel="Heads at Work" value={view} onChange={(v) => go({ view: v })} tabs={[{ value: 'work', label: 'All work' }, { value: 'people', label: 'Person by person' }]} /></div>
      <div className="touch flex flex-wrap gap-2">
        <input type="date" className="input w-auto" aria-label="Date" max={todayDateString()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        {view === 'people' && kinds.length > 1 && (
          <select className="input w-auto max-w-full" aria-label="Which heads" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Everybody</option>{kinds.map((k) => <option key={k} value={k}>{k === 'supervisor' ? 'Without a section' : `${KIND[k]}s`}</option>)}
          </select>
        )}
        {view === 'people' && (people?.length ?? 0) > 5 && <input type="search" className="input min-w-0 flex-1 basis-48" placeholder="Find by name, ID or section" aria-label="Find heads" value={search} onChange={(e) => setSearch(e.target.value)} />}
      </div>
      {view === 'work' && <AllWork date={date} onPerson={(id) => go({ person: id })} />}
      {view === 'people' && <>
      {error && <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary min-h-11" onClick={() => void load()}>Try again</button></div>}
      {!people && !error && <div className="card p-4"><Skeleton lines={8} /></div>}
      {people?.length === 0 && (
        <div className="card"><EmptyState title={user?.headView ? 'No section heads yet' : 'No heads yet'} description={user?.headView ? 'Choose a head for each of your sections. Then you see here what they do.' : 'Assign heads in Floors & Sections, under Heads.'}
          action={user?.headView ? <Link to="/my-section/sections" className="btn-primary min-h-12">Choose section heads</Link> : undefined} /></div>
      )}
      {people !== null && people.length > 0 && shown.length === 0 && <div className="card"><EmptyState title="Nobody found" description="Change the search or the filter." /></div>}
      <ul className="grid gap-3 md:grid-cols-2">
        {shown.map((h) => (
          <li key={h.id}>
            <button type="button" className="card row-tap block h-full w-full p-4 text-left" onClick={() => go({ person: h.id })}>
              <span className="flex items-start gap-3">
                <Avatar name={h.name} src={h.photoUrl} size={42} />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-base font-semibold text-ink-900">{h.name}</span>
                  <span className="block text-sm text-ink-600">{KIND[h.kind]}{h.units.length > 0 ? `, ${h.units.map((u) => u.name).join(', ')}` : ''}</span>
                  {!user?.headView && h.store && <span className="block text-sm text-ink-600">{h.store}</span>}
                </span>
                <OnDuty head={h} />
              </span>
              {h.canSignIn ? (
                <span className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-ink-100 pt-3">
                  {partsOf(h).map((p) => <span key={p.label} className="min-w-0"><span className="block text-xs text-ink-600">{p.label}</span><span className={cx('block text-sm font-semibold', PART_TONE[p.tone])}>{p.value}</span></span>)}
                </span>
              ) : <span className="mt-3 block border-t border-ink-100 pt-3 text-sm text-amber-800">Cannot sign in yet. An administrator gives access under User Access.</span>}
              {h.lastAt && <span className="mt-2 block text-xs text-ink-600">Last action {formatTime(h.lastAt)}</span>}
            </button>
          </li>
        ))}
      </ul>
      </>}
      {open !== null && <HeadDay id={open} date={date} onClose={() => go({ person: null })} />}
    </div>
  );
}

function OnDuty({ head }: { head: Head }) {
  if (head.checkOutAt) return <Badge tone="neutral">{`Left ${formatTime(head.checkOutAt)}`}</Badge>;
  if (head.checkInAt) return <Badge tone="success">{`In ${formatTime(head.checkInAt)}`}</Badge>;
  return <Badge tone="neutral">{head.dayStatus && ['present', 'late', 'half_day', 'on_duty'].includes(head.dayStatus) ? 'At work' : head.dayStatus === 'absent' ? 'Absent' : head.dayStatus ? 'Off today' : 'Not checked in'}</Badge>;
}

function HeadDay({ id, date, onClose }: { id: number; date: string; onClose: () => void }) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { setData(null); api.get<Detail>(`/heads-work/${id}?date=${date}`).then((r) => { setData(r); setError(''); }).catch((err) => setError(errorMessage(err))); }, [id, date]);
  const p = data?.person;
  return (
    <Modal open size="lg" onClose={onClose} title={p?.name ?? 'Day'} description={p ? `${KIND[p.kind]}${p.units.length > 0 ? `, ${p.units.map((u) => u.name).join(', ')}` : ''}` : undefined}>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : !data || !p ? <Skeleton lines={8} /> : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            <span><span className="block text-xs text-ink-600">Check in and out</span><span className="block text-sm font-semibold text-ink-900">{p.checkInAt ? `${formatTime(p.checkInAt)} to ${p.checkOutAt ? formatTime(p.checkOutAt) : 'now'}` : 'Not checked in'}</span></span>
            {partsOf(p).map((x) => <span key={x.label}><span className="block text-xs text-ink-600">{x.label}</span><span className={cx('block text-sm font-semibold', PART_TONE[x.tone])}>{x.value}</span></span>)}
          </div>
          {data.submissions.map((s, n) => (
            <section key={n} className="space-y-1 rounded-lg border border-ink-200 px-3 py-2.5 text-sm text-ink-800">
              <p><strong className="font-semibold text-emerald-800">Checklist sent</strong> {s.at && formatTime(s.at)}{s.by && `, ${s.by}`}</p>
              {n === 0 && <p>{([['completed', 'done'], ['WIP', 'wip'], ['not completed', 'not_done'], ['NA', 'na'], ['not answered', 'open']] as const).map(([label, result]) => [label, data.checklist.filter((c) => c.result === result).length] as const).filter(([, count]) => count > 0).map(([label, count]) => `${count} ${label}`).join(', ')}</p>}
              {s.remarks && <p className="whitespace-pre-line break-words"><span className="block text-xs text-ink-600">Remarks, issues and follow-up</span>{s.remarks}</p>}
            </section>
          ))}
          <Lines title="Checklist" rows={data.checklist.map((c) => ({ id: c.id, title: c.title, value: c.label ?? 'Not answered', note: c.note, tone: c.result === 'done' ? 'good' : c.result === 'wip' ? 'part' : c.result === 'not_done' ? 'bad' : 'none' }))} />
          <Lines title="Daily SOPs" rows={data.sops.map((s) => ({ id: s.id, title: s.title, value: SOP_WORD[s.status] ?? s.status, note: s.remarks, tone: s.status === 'completed' ? 'good' : s.status === 'not_completed' ? 'bad' : 'none' }))} />
          <Lines title="Tasks" rows={data.tasks.map((t) => ({ id: t.id, title: t.title, value: isDone(t.status) ? 'Done' : 'Open', note: null, tone: isDone(t.status) ? 'good' : 'none' }))} />
          <section>
            <h3 className="mb-1 text-base font-semibold text-ink-900">What they did</h3>
            {data.steps.length === 0 ? <p className="text-sm text-ink-600">Nothing was recorded on this day.</p> : (
              <ol className="divide-y divide-ink-100 rounded-lg border border-ink-200">
                {data.steps.map((s, n) => (
                  <li key={n} className="flex gap-3 px-3 py-2 text-sm"><span className="w-16 shrink-0 tabular-nums text-ink-600">{formatTime(s.at)}</span><span className="min-w-0 break-words text-ink-900">{s.what}{s.about && <span className="text-ink-600">: {s.about}</span>}</span></li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

function Lines({ title, rows }: { title: string; rows: { id: number; title: string; value: string; note: string | null; tone: 'good' | 'part' | 'bad' | 'none' }[] }) {
  if (rows.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1 text-base font-semibold text-ink-900">{title}</h3>
      <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
            <span className="min-w-0 break-words text-ink-900">{r.title}{r.note && <span className="block text-ink-600">{r.note}</span>}</span>
            <span className={cx('max-w-[45%] shrink-0 break-words text-right font-semibold', r.tone === 'good' ? 'text-emerald-800' : r.tone === 'part' ? 'text-amber-800' : r.tone === 'bad' ? 'text-red-700' : 'text-ink-700')}>{r.value}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
