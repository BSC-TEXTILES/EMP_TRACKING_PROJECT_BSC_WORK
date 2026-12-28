import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { cx, formatDate } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { useEmployeeRequests } from '../../components/EmployeeRequestList';
import { choiceLabel } from '../../components/attendance/attendanceShared';
import { PersonActions, type TeamMemberRow } from './TeamStep';

interface Section {
  id: number; name: string; locationId: number; locationName: string; floorId: number | null; floorName: string | null;
  main: boolean; chosen: boolean; unitId: number | null; departmentName: string | null; people: number; others: number;
  headList: { assignmentId: number; employeeId: number; name: string; canSignIn: boolean; canRemove: boolean }[];
}
interface Department { unitId: number; departmentId: number; name: string; locationId: number; locationName: string; floorId: number | null; floors: { id: number; name: string }[] }
interface Data { canChoose: boolean; departments: Department[]; sections: Section[] }
interface Person { employeeId: number; employeeCode: string; fullName: string; sectionId: number | null; sectionName: string | null }
interface Member extends TeamMemberRow { phone: string | null; joiningDate: string | null; departmentName: string | null; unitId: number | null; status: string | null }

const peopleText = (n: number) => (n === 1 ? '1 person' : `${n} people`);

/** All sections of the head in one list, whichever department they belong to. Choosing one shows who works there. */
export function SectionsStep({ registerUrl }: { registerUrl: (d: { locationId: number; departmentId: number }) => string }) {
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ what: 'add' | 'choose' } | { what: 'name' | 'fill' | 'head'; section: Section } | null>(null);
  const load = useCallback(async () => {
    try { setData(await api.get<Data>('/my-unit/main-sections')); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('org:structure-updated', () => void load());
  useSocketEvent('employees:updated', () => void load());

  if (error && !data) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>;
  if (!data) return <div className="card p-4"><Skeleton lines={6} /></div>;
  const main = data.sections.filter((s) => s.main);
  const wanted = Number(params.get('section')) || null;
  const section = data.sections.find((s) => s.id === wanted) ?? null;
  const listed = section && !section.main ? [...main, section] : main;
  const stores = new Set(data.sections.map((s) => s.locationId)).size;
  const floorOf = (s: Section) => [s.floorName ?? 'No floor', stores > 1 && s.locationName].filter(Boolean).join(', ');
  const floors = [...new Set(listed.map(floorOf))];
  const choose = (id: number | null) => setParams(id ? { section: String(id) } : {});
  const done = (message: string) => { setOpen(null); toast(message, 'success'); void load(); };
  const department = section && data.departments.find((d) => d.unitId === section.unitId);
  return (
    <>
      <select className="input h-11 text-base" aria-label="Main section" value={section?.id ?? ''} onChange={(e) => choose(Number(e.target.value) || null)}>
        <option value="">All main sections ({main.length})</option>
        {floors.map((f) => (
          <optgroup key={f} label={f}>
            {listed.filter((s) => floorOf(s) === f).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.people})</option>)}
          </optgroup>
        ))}
      </select>

      {!section && (
        <>
          {main.length === 0 ? <div className="card"><EmptyState title="No sections yet" description="Add the counters and areas of your department." /></div> : (
            <ul className="card divide-y divide-ink-100" aria-label="Main sections">
              {main.map((s) => (
                <li key={s.id}>
                  <button type="button" className="row-tap flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left" onClick={() => choose(s.id)}>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-base font-medium text-ink-900">{s.name}</span>
                      <span className="block text-sm text-ink-600">{floorOf(s)}</span>
                      <span className="block text-sm text-ink-600">{s.headList.length > 0 ? `Head: ${s.headList.map((h) => h.name).join(', ')}` : 'No section head yet'}</span>
                    </span>
                    <span className="shrink-0 text-sm font-medium text-ink-800">{peopleText(s.people)}</span>
                    <Icon name="chevronRight" size={18} className="shrink-0 text-ink-400" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {data.canChoose ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <button type="button" className="btn-primary min-h-12 text-base" onClick={() => setOpen({ what: 'add' })}><Icon name="plus" size={20} /> Add sections</button>
              <button type="button" className="btn-secondary min-h-12 text-base" onClick={() => setOpen({ what: 'choose' })}><Icon name="check" size={20} /> Choose main sections</button>
            </div>
          ) : <p className="text-sm text-ink-600">The head of the whole department adds new sections.</p>}
          {data.canChoose && data.sections.some((s) => s.unitId && s.headList.length > 0) && <Link to="/heads-work" className="btn-secondary min-h-12 w-full justify-center text-base">See what the section heads do</Link>}
        </>
      )}

      {section && (
        <>
          <section className="card space-y-3 p-4" aria-label={section.name}>
            <div>
              <h2 className="break-words text-lg font-semibold text-ink-900">{section.name}</h2>
              <p className="text-sm text-ink-600">{[floorOf(section), section.departmentName].filter(Boolean).join(' · ')}</p>
              {section.headList.length === 0 ? <p className="text-sm text-ink-600">No section head yet</p> : section.headList.map((h) => (
                <p key={h.assignmentId} className="text-sm text-ink-800">Head: {h.name}{section.unitId && !h.canSignIn && <span className="block text-amber-800">Cannot sign in yet. An administrator gives access.</span>}</p>
              ))}
            </div>
            {!section.unitId && <p className="text-sm text-amber-800">{section.departmentName ? `This section belongs to ${section.departmentName}. An administrator can move it to your department.` : 'Not linked to your department yet. An administrator can link it.'}</p>}
            {section.unitId && (
              <div className="grid grid-cols-2 gap-2">
                {department && <button type="button" className="btn-secondary col-span-2 min-h-11" onClick={() => setOpen({ what: 'head', section })}>{section.headList.length === 0 ? 'Choose the section head' : 'Change the section head'}</button>}
                {department && <button type="button" className="btn-secondary min-h-11" onClick={() => setOpen({ what: 'fill', section })}>Add people</button>}
                <button type="button" className={cx('btn-secondary min-h-11', !department && 'col-span-2')} onClick={() => setOpen({ what: 'name', section })}>Edit name</button>
              </div>
            )}
          </section>
          <SectionPeople key={section.id} section={section} />
          <button type="button" className="btn-secondary min-h-12 w-full text-base" onClick={() => choose(null)}>All main sections</button>
        </>
      )}

      {open?.what === 'add' && <AddSections departments={data.departments} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.what === 'choose' && <ChooseMain sections={data.sections} floorOf={floorOf} onClose={() => setOpen(null)} onSaved={(next, message) => { setData(next); setOpen(null); toast(message, 'success'); }} />}
      {open?.what === 'name' && <RenameSection section={open.section} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.what === 'fill' && department && <AddPeople unitId={department.unitId} section={open.section} registerUrl={registerUrl(department)} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.what === 'head' && department && <ChooseHead unitId={department.unitId} section={open.section} registerUrl={registerUrl(department)} onClose={() => setOpen(null)} onSaved={done} />}
    </>
  );
}

/** Who works in the chosen section: number to call, job, shift and today's attendance. A tap opens what the head can do. */
function SectionPeople({ section }: { section: Section }) {
  const { user } = useAuth();
  const { rows: requests, load: loadRequests } = useEmployeeRequests();
  const [people, setPeople] = useState<Member[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Member | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await api.get<{ people: Member[] }>(`/my-unit/main-sections/${section.id}/people`);
      if (mine === seq.current) { setPeople(res.people); setError(''); }
    } catch (err) { if (mine === seq.current) setError(errorMessage(err)); }
  }, [section.id]);
  // The number of people changes when somebody is moved in or out.
  useEffect(() => { void load(); }, [load, section.people]);
  useSocketEvent('employees:updated', () => void load());
  useSocketEvent('mall:updated', () => void load());
  const request = (id: number) => (requests ?? []).find((r) => r.employeeId === id && (r.status === 'pending' || (r.kind === 'resign' && r.status === 'approved' && !r.applied)));
  if (error && !people) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>;
  if (!people) return <div className="card p-4"><Skeleton lines={5} /></div>;
  const q = search.trim().toLowerCase();
  const shown = people.filter((p) => !q || [p.fullName, p.employeeCode, p.phone ?? ''].some((t) => t.toLowerCase().includes(q)));
  return (
    <section className="space-y-2" aria-label="Employees">
      <h2 className="text-base font-semibold text-ink-900">Employees ({people.length})</h2>
      {people.length > 8 && <input type="search" className="input h-11 text-base" placeholder="Find by name, ID or phone" aria-label="Find in this section" value={search} onChange={(e) => setSearch(e.target.value)} />}
      {shown.length === 0 ? <div className="card"><EmptyState title={q ? 'Nobody matches that' : 'Nobody of your team works here'} description={q ? 'Try another name.' : section.unitId ? 'Use "Add people" to put people into this section.' : 'Only employees of your own departments are shown.'} /></div> : (
        <ul className="card divide-y divide-ink-100">
          {shown.map((p) => (
            <li key={p.employeeId} className="flex items-stretch">
              <button type="button" disabled={p.employeeId === user?.id || !p.unitId} className="row-tap flex min-h-16 min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left" aria-label={`Open ${p.fullName}`} onClick={() => setChosen(p)}>
                <Avatar name={p.fullName} src={p.photoUrl} size={42} />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-base font-medium text-ink-900">{p.fullName}{p.employeeId === user?.id && <span className="font-normal text-ink-600"> (You)</span>}</span>
                  <span className="block text-sm text-ink-600">{[p.employeeCode, p.designationTitle, p.shiftCode].filter(Boolean).join(' · ')}</span>
                  <span className="block text-sm text-ink-600">{[p.phone, p.joiningDate && `joined ${formatDate(p.joiningDate)}`].filter(Boolean).join(' · ')}</span>
                  {p.status && <span className={cx('block text-sm', p.status === 'absent' ? 'text-red-700' : p.status === 'not_marked' ? 'text-amber-800' : 'text-ink-800')}><span>Today:</span> <span>{choiceLabel(p.status as Parameters<typeof choiceLabel>[0])}</span></span>}
                  {request(p.employeeId) && <span className="block text-sm text-amber-800">{request(p.employeeId)!.kind === 'resign' ? 'Resignation sent' : 'Asked for'}</span>}
                </span>
              </button>
              {p.phone && <a href={`tel:${p.phone}`} className="flex w-14 shrink-0 items-center justify-center text-brand-700 active:bg-ink-50" aria-label={`Call ${p.fullName}`}><Icon name="phone" size={20} /></a>}
            </li>
          ))}
        </ul>
      )}
      {section.others > 0 && <p className="text-sm text-ink-600">{section.others === 1 ? '1 more person works' : `${section.others} more people work`} here in a department you do not look after.</p>}
      {chosen?.unitId && <PersonActions unitId={chosen.unitId} person={chosen} asked={Boolean(request(chosen.employeeId))} onClose={() => setChosen(null)} onChanged={() => void load()} onSent={() => { setChosen(null); void loadRequests(); }} />}
    </section>
  );
}

/** Tick the sections that belong in the list of main sections. */
function ChooseMain({ sections, floorOf, onClose, onSaved }: { sections: Section[]; floorOf: (s: Section) => string; onClose: () => void; onSaved: (next: Data, message: string) => void }) {
  const [ids, setIds] = useState<number[]>(() => sections.filter((s) => s.main).map((s) => s.id));
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const q = search.trim().toLowerCase();
  const shown = sections.filter((s) => !q || s.name.toLowerCase().includes(q));
  const save = async () => {
    setBusy(true);
    try {
      onSaved(await api.put<Data>('/my-unit/main-sections', { sectionIds: ids }), `${ids.length} main ${ids.length === 1 ? 'section' : 'sections'} saved.`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="md" onClose={onClose} title="Choose main sections" description="Ticked sections are in the list. The others stay as they are and can be added again. Heads of the same floor share this list."
      footer={<><button type="button" className="btn-secondary min-h-11" onClick={onClose}>Cancel</button><button type="button" className="btn-primary min-h-11" disabled={busy || ids.length === 0} onClick={() => void save()}>{busy ? 'Saving…' : `Save ${ids.length}`}</button></>}>
      <div className="touch space-y-3">
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {sections.length > 8 && <input type="search" className="input" placeholder="Find a section" aria-label="Find a section" value={search} onChange={(e) => setSearch(e.target.value)} />}
        <div className="flex gap-2">
          <button type="button" className="btn-secondary min-h-11 flex-1" onClick={() => setIds((c) => [...new Set([...c, ...shown.map((s) => s.id)])])}>Tick all</button>
          <button type="button" className="btn-secondary min-h-11 flex-1" onClick={() => setIds((c) => c.filter((id) => !shown.some((s) => s.id === id)))}>Untick all</button>
        </div>
        <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
          {shown.map((s) => (
            <li key={s.id}>
              <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2">
                <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-700" checked={ids.includes(s.id)} onChange={(e) => setIds((c) => (e.target.checked ? [...c, s.id] : c.filter((id) => id !== s.id)))} />
                <span className="min-w-0"><span className="block break-words text-base font-medium text-ink-900">{s.name}</span><span className="block text-sm text-ink-600">{[floorOf(s), s.departmentName].filter(Boolean).join(' · ')}</span></span>
              </label>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/** One or many new sections, one name on each line. */
function AddSections({ departments, onClose, onSaved }: { departments: Department[]; onClose: () => void; onSaved: (message: string) => void }) {
  const [unitId, setUnitId] = useState(departments.length === 1 ? String(departments[0].unitId) : '');
  const chosen = departments.find((d) => String(d.unitId) === unitId);
  const [floorId, setFloorId] = useState(departments.length === 1 ? String(departments[0].floorId ?? '') : '');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const names = [...new Map(text.split('\n').map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean).map((n) => [n.toLowerCase(), n])).values()];
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const failed: { name: string; why: string }[] = [];
    for (const name of names) {
      try { await api.post(`/my-unit/${unitId}/sections`, { name, floorId: Number(floorId) }); } catch (err) { failed.push({ name, why: errorMessage(err) }); }
    }
    const added = names.length - failed.length;
    if (failed.length === 0) return onSaved(added === 1 ? 'Section added.' : `${added} sections added.`);
    // Only those that were not saved stay in the box.
    setText(failed.map((f) => f.name).join('\n'));
    setError(`${added > 0 ? `${added} added. ` : ''}Not added: ${failed.map((f) => `${f.name} (${f.why})`).join(' ')}`);
    setBusy(false);
  };
  return (
    <Modal open size="sm" onClose={onClose} title="Add sections">
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        {departments.length > 1 && (
          <Field label="Department" required>
            <select className="input" required value={unitId} onChange={(e) => { const d = departments.find((x) => String(x.unitId) === e.target.value); setUnitId(e.target.value); setFloorId(String(d?.floorId ?? '')); }}>
              <option value="">Choose</option>
              {departments.map((d) => <option key={d.unitId} value={d.unitId}>{d.name}, {d.locationName}</option>)}
            </select>
          </Field>
        )}
        <Field label="Floor" required>
          <select className="input" required value={floorId} onChange={(e) => setFloorId(e.target.value)}>
            <option value="">Choose</option>
            {(chosen?.floors ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </Field>
        <Field label="Names, one on each line" required><textarea className="input min-h-32 text-base" required maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || names.length === 0 || !unitId || !floorId}>{busy ? 'Saving…' : names.length > 1 ? `Add ${names.length} sections` : 'Add section'}</button>
        </div>
      </form>
    </Modal>
  );
}

function RenameSection({ section, onClose, onSaved }: { section: Section; onClose: () => void; onSaved: (message: string) => void }) {
  const [name, setName] = useState(section.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.patch(`/my-unit/${section.unitId}/sections/${section.id}`, { name: name.trim() });
      onSaved('Name changed.');
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title="Change the name" description="The people, stock and history of this section stay.">
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        <Field label="Name of the section" required><input className="input" required minLength={2} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** One person of the department becomes head of this section; a head chosen here can be taken back here. */
function ChooseHead({ unitId, section, registerUrl, onClose, onSaved }: { unitId: number; section: Section; registerUrl: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [chosen, setChosen] = useState<Person | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heads = section.headList;
  useEffect(() => { api.get<{ records: Person[] }>(registerUrl).then((r) => setPeople(r.records.filter((p) => !heads.some((h) => h.employeeId === p.employeeId)))).catch((err) => setError(errorMessage(err))); }, [registerUrl, heads]);
  const q = search.trim().toLowerCase();
  // People of the section itself first.
  const shown = (people ?? []).filter((p) => !q || p.fullName.toLowerCase().includes(q) || p.employeeCode.toLowerCase().includes(q)).sort((a, b) => Number(b.sectionId === section.id) - Number(a.sectionId === section.id));
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    try { onSaved(await work()); } catch (err) { setError(errorMessage(err)); setBusy(false); }
  };
  const url = `/my-unit/${unitId}/sections/${section.id}/head`;
  const save = () => run(async () => {
    const { canSignIn } = await api.post<{ canSignIn: boolean }>(url, { employeeId: chosen!.employeeId });
    return `${chosen!.fullName} is now head of ${section.name}.${canSignIn ? '' : ' The administrators were told to give them access.'}`;
  });
  return (
    <Modal open size="md" onClose={onClose} title={`Head of ${section.name}`} description="The section head marks attendance, the checklist and the SOPs of this section. You see what they do under Heads at Work."
      footer={<><button type="button" className="btn-secondary min-h-11" onClick={onClose}>Cancel</button><button type="button" className="btn-primary min-h-11" disabled={busy || !chosen} onClick={() => void save()}>{busy ? 'Saving…' : 'Make section head'}</button></>}>
      <div className="touch space-y-3">
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {heads.map((h) => (
          <div key={h.assignmentId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-200 px-3 py-2">
            <p className="min-w-0 break-words text-base text-ink-900">{h.name}<span className="block text-sm text-ink-600">{h.canRemove ? 'Head now' : 'Head now. Chosen by an administrator'}</span></p>
            {h.canRemove && <button type="button" className="btn-secondary min-h-11 text-red-700" disabled={busy} onClick={() => void run(async () => { await api.del(`${url}/${h.assignmentId}`); return `${h.name} is no longer head of ${section.name}.`; })}>Take back</button>}
          </div>
        ))}
        {!people ? !error && <Skeleton lines={6} /> : people.length === 0 ? <EmptyState title="Nobody to choose" description="Add people to your department first." /> : (
          <>
            <input type="search" className="input" placeholder="Find by name or ID" aria-label="Find people" value={search} onChange={(e) => setSearch(e.target.value)} />
            <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
              {shown.map((p) => (
                <li key={p.employeeId}>
                  <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2">
                    <input type="radio" name="section-head" className="h-5 w-5 shrink-0 accent-brand-700" checked={chosen?.employeeId === p.employeeId} onChange={() => setChosen(p)} />
                    <span className="min-w-0"><span className="block break-words text-base font-medium text-ink-900">{p.fullName}</span><span className="block text-sm text-ink-600">{p.employeeCode} · <span>{p.sectionName ?? 'No section'}</span></span></span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Tick the people of the department who work in this section. */
function AddPeople({ unitId, section, registerUrl, onClose, onSaved }: { unitId: number; section: Section; registerUrl: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [chosen, setChosen] = useState<number[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get<{ records: Person[] }>(registerUrl).then((r) => setPeople(r.records.filter((p) => p.sectionId !== section.id))).catch((err) => setError(errorMessage(err))); }, [registerUrl, section.id]);
  const q = search.trim().toLowerCase();
  const shown = (people ?? []).filter((p) => !q || p.fullName.toLowerCase().includes(q) || p.employeeCode.toLowerCase().includes(q));
  const save = async () => {
    setBusy(true);
    try {
      const { moved, refused } = await api.post<{ moved: number; refused: string[] }>(`/my-unit/${unitId}/sections/${section.id}/people`, { employeeIds: chosen });
      if (moved === 0 && refused.length > 0) throw new Error(`${refused.join(', ')}: heads and managers are moved by an administrator.`);
      onSaved(`${moved} ${moved === 1 ? 'person' : 'people'} added.${refused.length ? ` Not moved: ${refused.join(', ')}. An administrator moves heads and managers.` : ''}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="md" onClose={onClose} title={`Add people to ${section.name}`} description="They leave the section they are in now."
      footer={<><button type="button" className="btn-secondary min-h-11" onClick={onClose}>Cancel</button><button type="button" className="btn-primary min-h-11" disabled={busy || chosen.length === 0} onClick={() => void save()}>{busy ? 'Saving…' : `Add ${chosen.length || ''}`.trim()}</button></>}>
      <div className="touch space-y-3">
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {!people ? !error && <Skeleton lines={6} /> : people.length === 0 ? <EmptyState title="Everybody of your department is already here" /> : (
          <>
            <input type="search" className="input" placeholder="Find by name or ID" aria-label="Find people" value={search} onChange={(e) => setSearch(e.target.value)} />
            <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
              {shown.map((p) => (
                <li key={p.employeeId}>
                  <label className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2">
                    <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-700" checked={chosen.includes(p.employeeId)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, p.employeeId] : c.filter((id) => id !== p.employeeId)))} />
                    <span className="min-w-0"><span className="block break-words text-base font-medium text-ink-900">{p.fullName}</span><span className="block text-sm text-ink-600">{p.employeeCode} · <span>{p.sectionName ?? 'No section'}</span></span></span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}
