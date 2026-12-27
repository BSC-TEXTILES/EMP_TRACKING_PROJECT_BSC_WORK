import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';

interface Section { id: number; name: string; linked: boolean; floorId: number | null; floorName: string | null; people: number; heads: string | null; headList: { assignmentId: number; employeeId: number; name: string; canSignIn: boolean; canRemove: boolean }[] }
interface Person { employeeId: number; employeeCode: string; fullName: string; sectionId: number | null; sectionName: string | null }
interface Data { canAdd: boolean; floors: { id: number; name: string }[]; sections: Section[] }

/** The sections of the head's own department: add one, change its name, see who works there. */
export function SectionsStep({ unit, registerUrl }: { unit: { id: number; name: string }; registerUrl: string }) {
  const { toast } = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Section | 'new' | null>(null);
  const [filling, setFilling] = useState<Section | null>(null);
  const [choosing, setChoosing] = useState<Section | null>(null);
  const load = useCallback(async () => {
    try { setData(await api.get<Data>(`/my-unit/${unit.id}/sections`)); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [unit.id]);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('org:structure-updated', () => void load());

  if (error && !data) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>;
  if (!data) return <div className="card p-4"><Skeleton lines={5} /></div>;
  return (
    <>
      {data.canAdd && <button type="button" className="btn-primary min-h-12 w-full text-base" onClick={() => setEditing('new')}><Icon name="plus" size={20} /> Add a section</button>}
      {data.sections.length === 0 ? <div className="card"><EmptyState title="No sections yet" description="Add the counters and areas of your department." /></div> : (
        <ul className="card divide-y divide-ink-100">
          {data.sections.map((s) => (
            <li key={s.id} className="px-4 py-3">
              <Link to={`/my-section/team?section=${s.id}`} className="block min-w-0">
                <span className="block break-words text-base font-medium text-ink-900">{s.name}</span>
                <span className="block text-sm text-ink-600">{s.floorName ?? 'No floor'}</span>
                <span className="block text-sm text-ink-600">{s.people === 1 ? '1 person' : `${s.people} people`}</span>
              </Link>
              {s.headList.length === 0 ? <p className="text-sm text-ink-600">No section head yet</p> : s.headList.map((h) => (
                <p key={h.assignmentId} className="text-sm text-ink-800">Head: {h.name}{!h.canSignIn && <span className="block text-amber-800">Cannot sign in yet. An administrator gives access.</span>}</p>
              ))}
              {!s.linked ? <p className="mt-1 text-sm text-amber-800">Not linked to your department yet. An administrator can link it.</p> : <div className="mt-2 grid grid-cols-2 gap-2">
                {data.canAdd && <button type="button" className="btn-secondary col-span-2 min-h-11" aria-label={`Section head of ${s.name}`} onClick={() => setChoosing(s)}>{s.headList.length === 0 ? 'Choose the section head' : 'Change the section head'}</button>}
                {data.canAdd && <button type="button" className="btn-secondary min-h-11 flex-1" aria-label={`Add people to ${s.name}`} onClick={() => setFilling(s)}>Add people</button>}
                <button type="button" className="btn-secondary min-h-11 flex-1" aria-label={`Change the name of ${s.name}`} onClick={() => setEditing(s)}>Edit name</button>
              </div>}
            </li>
          ))}
        </ul>
      )}
      {data.canAdd && data.sections.some((s) => s.headList.length > 0) && <Link to="/heads-work" className="btn-secondary min-h-12 w-full justify-center text-base">See what the section heads do</Link>}
      {!data.canAdd && <p className="text-sm text-ink-600">The head of the whole department adds new sections.</p>}
      {filling && <AddPeople unitId={unit.id} section={filling} registerUrl={registerUrl} onClose={() => setFilling(null)} onSaved={(message) => { setFilling(null); toast(message, 'success'); void load(); }} />}
      {choosing && <ChooseHead unitId={unit.id} section={choosing} registerUrl={registerUrl} onClose={() => setChoosing(null)} onSaved={(message) => { setChoosing(null); toast(message, 'success'); void load(); }} />}
      {editing && <SectionForm unitId={unit.id} section={editing === 'new' ? null : editing} floors={data.floors} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); toast(message, 'success'); void load(); }} />}
    </>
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

function SectionForm({ unitId, section, floors, onClose, onSaved }: { unitId: number; section: Section | null; floors: Data['floors']; onClose: () => void; onSaved: (message: string) => void }) {
  const [name, setName] = useState(section?.name ?? '');
  const [floorId, setFloorId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (section) await api.patch(`/my-unit/${unitId}/sections/${section.id}`, { name: name.trim() });
      else await api.post(`/my-unit/${unitId}/sections`, { name: name.trim(), floorId: Number(floorId) });
      onSaved(section ? 'Name changed.' : 'Section added.');
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title={section ? 'Change the name' : 'Add a section'} description={section ? 'The people, stock and history of this section stay.' : undefined}>
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        <Field label="Name of the section" required><input className="input" required minLength={2} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {!section && (
          <Field label="Floor" required>
            <select className="input" required value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">Choose</option>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
        )}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
