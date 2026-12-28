import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { ImageUpload } from '../../components/ImageUpload';
import { Icon } from '../../components/icons';
import { LeaveFor } from './LeaveFor';
import { EditEmployee } from './EditEmployee';
import { Avatar, EmptyState, Field, Modal, Skeleton, Tabs } from '../../components/ui';
import { EmployeeRequestList, useEmployeeRequests, type EmployeeRequest } from '../../components/EmployeeRequestList';

export interface TeamMemberRow { employeeId: number; employeeCode: string; fullName: string; photoUrl: string | null; designationTitle: string | null; shiftCode: string | null; sectionId: number | null; sectionName: string | null }
interface Person { id: number; fullName: string; employeeCode: string; photoUrl: string | null; designation: string | null; place: string | null; asked: 'mine' | 'other' | null }

/** The head's own people, and asking for somebody who works in another department or floor. */
export function TeamStep({ unit, registerUrl }: { unit: { id: number; name: string }; registerUrl: string }) {
  const [params, setParams] = useSearchParams();
  const view = ['ask', 'requests'].includes(params.get('show') ?? '') ? params.get('show')! : 'team';
  const { rows, error, load } = useEmployeeRequests();
  const waiting = rows?.filter((r) => r.status === 'pending').length;
  const show = (v: string) => setParams(v === 'team' ? {} : { show: v }, { replace: true });
  return (
    <>
      <div className="touch">
        <Tabs ariaLabel="My team" value={view} onChange={show} tabs={[{ value: 'team', label: 'My team' }, { value: 'ask', label: 'Ask for someone' }, { value: 'requests', label: 'Requests', count: waiting || undefined }]} />
      </div>
      {view === 'team' && <Team unit={unit} url={registerUrl} onAsk={() => show('ask')} open={(rows ?? []).filter((r) => r.status === 'pending' || (r.kind === 'resign' && r.status === 'approved' && !r.applied))} onSent={() => { void load(); show('requests'); }} />}
      {view === 'ask' && <Ask unit={unit} onSent={() => { void load(); show('requests'); }} />}
      {view === 'requests' && <EmployeeRequestList rows={rows} error={error} reload={load} empty={{ title: 'No requests yet', description: 'Requests for employees of other departments, and resignations you send, appear here.' }} />}
    </>
  );
}

function Team({ unit, url, onAsk, open, onSent }: { unit: { id: number; name: string }; url: string; onAsk: () => void; open: EmployeeRequest[]; onSent: () => void }) {
  const { user } = useAuth();
  const [chosen, setChosen] = useState<{ person: TeamMemberRow; what: 'menu' | 'resigned' } | null>(null);
  const close = () => setChosen(null);
  const [team, setTeam] = useState<TeamMemberRow[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('name_asc');
  const [job, setJob] = useState('');
  const [params, setParams] = useSearchParams();
  const section = params.get('section') ?? '';
  const load = useCallback(async () => {
    try { setTeam((await api.get<{ records: TeamMemberRow[] }>(url)).records); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [url]);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('employees:updated', () => void load());
  // "Left the company" in the pop-up about long absences opens the resignation of that person.
  const resigned = Number(params.get('resigned')) || null;
  useEffect(() => {
    const person = resigned && team?.find((m) => m.employeeId === resigned);
    if (!person) return;
    setChosen({ person, what: open.some((r) => r.employeeId === resigned) ? 'menu' : 'resigned' });
    setParams({}, { replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resigned, team]);
  if (error && !team) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>;
  if (!team) return <div className="card p-4"><Skeleton lines={6} /></div>;
  const request = (m: TeamMemberRow) => open.find((r) => r.employeeId === m.employeeId);
  const q = search.trim().toLowerCase();
  const sections = [...new Map(team.map((m) => [String(m.sectionId ?? 'none'), m.sectionName ?? 'No section'])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const jobs = [...new Set(team.map((m) => m.designationTitle).filter((d): d is string => Boolean(d)))].sort((a, b) => a.localeCompare(b));
  const compare: Record<string, (a: TeamMemberRow, b: TeamMemberRow) => number> = {
    name_asc: (a, b) => a.fullName.localeCompare(b.fullName),
    name_desc: (a, b) => b.fullName.localeCompare(a.fullName),
    code: (a, b) => a.employeeCode.localeCompare(b.employeeCode, undefined, { numeric: true }),
    section: (a, b) => (a.sectionName ?? '~').localeCompare(b.sectionName ?? '~') || a.fullName.localeCompare(b.fullName),
    job: (a, b) => (a.designationTitle ?? '~').localeCompare(b.designationTitle ?? '~') || a.fullName.localeCompare(b.fullName),
  };
  const shown = team
    .filter((m) => !section || String(m.sectionId ?? 'none') === section)
    .filter((m) => !job || m.designationTitle === job)
    .filter((m) => !q || m.fullName.toLowerCase().includes(q) || m.employeeCode.toLowerCase().includes(q))
    .sort(compare[sort] ?? compare.name_asc);
  const filtersShown = team.length > 1 || Boolean(section);
  return (
    <>
      <p className="text-sm text-ink-700"><strong className="font-semibold text-ink-900">{team.length} {team.length === 1 ? 'person works' : 'people work'}</strong> in {unit.name}. Tap a name to change information, photo or leave.</p>
      {team.length > 8 && <input type="search" className="input h-11 text-base" placeholder="Find by name or ID" aria-label="Find in my team" value={search} onChange={(e) => setSearch(e.target.value)} />}
      {filtersShown && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(sections.length > 1 || section) && (
            <select className="input h-11 text-base" aria-label="Section" value={section} onChange={(e) => setParams(e.target.value ? { section: e.target.value } : {}, { replace: true })}>
              <option value="">All sections</option>
              {section && !sections.some(([id]) => id === section) && <option value={section}>Section without people</option>}
              {sections.map(([id, label]) => <option key={id} value={id}>{label} ({team.filter((m) => String(m.sectionId ?? 'none') === id).length})</option>)}
            </select>
          )}
          {jobs.length > 1 && (
            <select className="input h-11 text-base" aria-label="Job" value={job} onChange={(e) => setJob(e.target.value)}>
              <option value="">All jobs</option>
              {jobs.map((d) => <option key={d} value={d}>{d} ({team.filter((m) => m.designationTitle === d).length})</option>)}
            </select>
          )}
          <select className="input h-11 text-base" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name_asc">Name A–Z</option>
            <option value="name_desc">Name Z–A</option>
            <option value="code">Employee ID</option>
            {sections.length > 1 && <option value="section">Section</option>}
            {jobs.length > 1 && <option value="job">Job</option>}
          </select>
        </div>
      )}
      {(section || job || q) && <p className="text-sm text-ink-600"><span>{`Showing ${shown.length} of ${team.length}.`}</span> <button type="button" className="min-h-11 px-2 font-medium text-brand-700 underline" onClick={() => { setParams({}, { replace: true }); setJob(''); setSearch(''); }}>Clear filters</button></p>}
      {shown.length === 0
        ? <div className="card"><EmptyState title={q || section || job ? 'Nobody matches that' : 'Nobody is in your team yet'} description={q || section || job ? 'Try another name or filter.' : 'Ask for an employee, or ask your administrator to add them.'} /></div>
        : (
          <ul className="card divide-y divide-ink-100">
            {shown.map((m) => (
              <li key={m.employeeId}>
                <button type="button" disabled={m.employeeId === user?.id} className="row-tap flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left" aria-label={`Open ${m.fullName}`} onClick={() => setChosen({ person: m, what: 'menu' })}>
                <Avatar name={m.fullName} src={m.photoUrl} size={42} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-medium text-ink-900">{m.fullName}</p>
                  <p className="truncate text-sm text-ink-600">{[m.employeeCode, m.designationTitle, m.shiftCode].filter(Boolean).join(' · ')}</p>
                  {sections.length > 1 && !section && <p className="truncate text-sm text-ink-600">{m.sectionName ?? 'No section'}</p>}
                </div>
                {request(m) && <span className="shrink-0 text-sm text-amber-800">{request(m)!.kind === 'resign' ? 'Resignation sent' : 'Asked for'}</span>}
                {m.employeeId === user?.id ? <span className="shrink-0 text-sm text-ink-600">You</span> : <Icon name="chevronRight" size={18} className="shrink-0 text-ink-400" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      {chosen && <PersonActions unitId={unit.id} person={chosen.person} start={chosen.what} asked={Boolean(request(chosen.person))} onClose={close} onChanged={() => void load()} onSent={onSent} />}
      <Link to="/my-section/sections" className="btn-secondary min-h-12 w-full text-base">Sections of my department</Link>
      <Link to="/leave?tab=team" className="btn-secondary min-h-12 w-full text-base">Leave of my team</Link>
      <button type="button" className="btn-secondary min-h-12 w-full text-base" onClick={onAsk}>Ask for someone from another department</button>
    </>
  );
}

/** What a head can do for one of their own people: photo, information, leave, documents, resignation. */
export function PersonActions({ unitId, person, start = 'menu', asked, onClose, onChanged, onSent }: { unitId: number; person: TeamMemberRow; start?: 'menu' | 'resigned'; asked: boolean; onClose: () => void; onChanged: () => void; onSent: () => void }) {
  const { user } = useAuth();
  const [what, setWhat] = useState<'menu' | 'edit' | 'leave' | 'resigned'>(start);
  const [photoUrl, setPhotoUrl] = useState(person.photoUrl);
  if (what === 'edit') return <EditEmployee employeeId={person.employeeId} name={person.fullName} onClose={onClose} onSaved={() => { onClose(); onChanged(); }} />;
  if (what === 'leave') return <LeaveFor employeeId={person.employeeId} name={person.fullName} onClose={onClose} onDone={onClose} />;
  if (what === 'resigned') return <Resignation unitId={unitId} person={person} onClose={onClose} onSent={onSent} />;
  return (
    <Modal open size="sm" onClose={onClose} title={person.fullName} description={[person.employeeCode, person.designationTitle].filter(Boolean).join(' · ')}>
      <div className="touch space-y-4">
        <ImageUpload employeeId={person.employeeId} name={person.fullName} photoUrl={photoUrl} size={80} onUploaded={(url) => { setPhotoUrl(url); onChanged(); }} onRemoved={() => { setPhotoUrl(null); onChanged(); }} />
        <div className="grid gap-2">
          <button type="button" className="btn-secondary min-h-12 justify-start text-base" onClick={() => setWhat('edit')}><Icon name="edit" size={20} /> Edit information</button>
          {user?.roleSlug !== 'junior_admin_manager' && <button type="button" className="btn-secondary min-h-12 justify-start text-base" onClick={() => setWhat('leave')}><Icon name="leave" size={20} /> Apply for leave</button>}
          <Link to="/my-section/documents" className="btn-secondary min-h-12 justify-start text-base"><Icon name="file" size={20} /> Documents</Link>
          {!asked && <button type="button" className="btn-secondary min-h-12 justify-start text-base text-red-700" onClick={() => setWhat('resigned')}><Icon name="logout" size={20} /> Resigned</button>}
        </div>
      </div>
    </Modal>
  );
}

/** Tells the Data Analyst and the Super Admin that somebody resigned; they accept it. */
function Resignation({ unitId, person, onClose, onSent }: { unitId: number; person: TeamMemberRow; onClose: () => void; onSent: () => void }) {
  const { toast } = useToast();
  const [lastDay, setLastDay] = useState(todayDateString());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/employee-requests/resignation', { unitId, employeeId: person.employeeId, lastDay, reason: reason.trim() || null });
      toast('Sent. You are told when it is accepted.', 'success');
      onSent();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title={`${person.fullName} resigned?`} description="The store managers, the Data Analyst or the Super Admin accept it. Until then nothing changes.">
      <form className="touch space-y-4" onSubmit={(e) => void send(e)}>
        <Field label="Last working day" required><input type="date" className="input" required value={lastDay} onChange={(e) => setLastDay(e.target.value)} /></Field>
        <Field label="Reason (optional)"><input className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || !lastDay}>{busy ? 'Sending…' : 'Send request'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Ask({ unit, onSent }: { unit: { id: number; name: string }; onSent: () => void }) {
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState<Person | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const t = window.setTimeout(async () => {
      try {
        const res = await api.get<{ people: Person[] }>(`/employee-requests/people?unitId=${unit.id}&search=${encodeURIComponent(search.trim())}`);
        if (live) { setPeople(res.people); setError(''); }
      } catch (err) { if (live) setError(errorMessage(err)); }
    }, search ? 250 : 0);
    return () => { live = false; window.clearTimeout(t); };
  }, [search, unit.id]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosen) return;
    setBusy(true);
    try {
      await api.post('/employee-requests', { unitId: unit.id, employeeId: chosen.id, reason: reason.trim() || null });
      toast('Request sent. You are told when it is decided.', 'success');
      onSent();
    } catch (err) {
      toast(errorMessage(err), 'error');
      setBusy(false);
    }
  };

  return (
    <>
      <p className="text-sm text-ink-700">Choose an employee of your store. The store managers, the Data Analyst or the Super Admin decide, and after approval they move to {unit.name}.</p>
      <input type="search" className="input h-11 text-base" placeholder="Name, ID, department or section" aria-label="Find an employee of the store" value={search} onChange={(e) => setSearch(e.target.value)} />
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!people ? !error && <div className="card p-4"><Skeleton lines={6} /></div> : people.length === 0
        ? <div className="card"><EmptyState title="Nobody found" description="Managers, other heads and people already in your team are not listed." /></div>
        : (
          <ul className="card divide-y divide-ink-100">
            {people.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                <Avatar name={p.fullName} src={p.photoUrl} size={38} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-medium text-ink-900">{p.fullName}</p>
                  <p className="text-sm text-ink-600">{[p.employeeCode, p.designation].filter(Boolean).join(' · ')}</p>
                  <p className="text-sm text-ink-600">{p.place ?? 'No department yet'}</p>
                </div>
                {p.asked ? <span className="shrink-0 text-sm text-amber-800">{p.asked === 'mine' ? 'Asked' : 'Asked by another head'}</span>
                  : <button type="button" className="btn-primary min-h-11 shrink-0" aria-label={`Ask for ${p.fullName}`} onClick={() => { setChosen(p); setReason(''); }}>Ask</button>}
              </li>
            ))}
          </ul>
        )}
      {people && people.length === 50 && <p className="text-sm text-ink-600">Only the first 50 are shown. Type a name to find others.</p>}
      {chosen && (
        <Modal open size="sm" onClose={() => setChosen(null)} title={`Ask for ${chosen.fullName}`} description={`From ${chosen.place ?? 'no department'} to ${unit.name}.`}>
          <form className="touch space-y-4" onSubmit={(e) => void send(e)}>
            <Field label="Why do you need them? (optional)"><textarea className="input min-h-24 text-base" maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setChosen(null)}>Back</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
