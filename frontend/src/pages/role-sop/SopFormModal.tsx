import { useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { cx } from '../../lib/format';
import MultiSelect from '../../components/MultiSelect';
import { Field, Modal } from '../../components/ui';
import { SHIFT_LABEL, TARGET_LABELS, type Audience, type AudienceOptions, type SopShift, type SopTemplate, type Target, type TargetType } from './types';

export type FormMode = 'new' | 'edit' | 'duplicate' | 'assign';
interface Person { id: number; name: string; code: string; roleName: string; locationName: string | null }
type Picks = Record<TargetType, number[]>;

const HEADINGS: Record<FormMode, string> = { new: 'New SOP', edit: 'Edit SOP', duplicate: 'Duplicate SOP', assign: 'Assign SOP' };

function startingPicks(source: SopTemplate | null, mode: FormMode, options: AudienceOptions): Picks {
  const picks: Picks = { location: [], floor: [], department: [], section: [], designation: [], role: [], employee: [] };
  const mine = new Set(options.locations.map((l) => l.id));
  for (const t of source?.targets ?? []) {
    // A copy made by a store manager keeps only what belongs to their own stores.
    if (mode === 'duplicate' && !options.canChooseEveryone && t.locationId !== null && !mine.has(t.locationId)) continue;
    picks[t.type].push(t.id);
  }
  if (!options.canChooseEveryone && options.locations.length === 1 && (mode === 'new' || mode === 'duplicate')) picks.location = [options.locations[0].id];
  return picks;
}

export default function SopFormModal({ mode, source, options, onClose, onSaved }: {
  mode: FormMode; source: SopTemplate | null; options: AudienceOptions; onClose: () => void; onSaved: (message: string) => void;
}) {
  const withDetails = mode !== 'assign';
  const [details, setDetails] = useState({
    title: source ? `${source.title}${mode === 'duplicate' ? ' (copy)' : ''}` : '',
    description: source?.description ?? '',
    category: source?.category ?? '',
    shift: (source?.shift ?? 'both') as SopShift,
    timeSlot: source?.timeSlot ?? '',
    deadlineTime: source?.deadlineTime?.slice(0, 5) ?? '',
  });
  const [audience, setAudience] = useState<Audience>(options.canChooseEveryone && source?.audience === 'everyone' ? 'everyone' : 'targeted');
  const [picks, setPicks] = useState<Picks>(() => startingPicks(source, mode, options));
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const storeName = useMemo(() => new Map(options.locations.map((l) => [l.id, l.name])), [options.locations]);
  const manyStores = options.locations.length > 1;
  const hint = (locationId: number | null) => (manyStores && locationId ? storeName.get(locationId) ?? null : null);
  const inStores = (locationId: number | null, stores = picks.location) => stores.length === 0 || locationId === null || stores.includes(locationId);

  // Keeps what is already chosen even if it was switched off since, so editing never drops it silently.
  const known = useMemo(() => new Map((source?.targets ?? []).map((t) => [`${t.type}:${t.id}`, t])), [source]);
  const withKnown = (type: TargetType, list: { id: number; label: string; hint?: string | null }[]) => {
    const ids = new Set(list.map((o) => o.id));
    return [...list, ...picks[type].filter((id) => !ids.has(id)).map((id) => ({ id, label: known.get(`${type}:${id}`)?.name ?? 'Removed', hint: 'not active' }))];
  };
  const lists = {
    location: withKnown('location', options.locations.map((l) => ({ id: l.id, label: l.name }))),
    department: withKnown('department', options.departments.filter((d) => inStores(d.locationId)).map((d) => ({ id: d.id, label: d.name, hint: hint(d.locationId) }))),
    section: withKnown('section', options.sections.filter((s) => inStores(s.locationId)).map((s) => ({ id: s.id, label: s.name, hint: hint(s.locationId) }))),
    role: withKnown('role', options.roles.map((r) => ({ id: r.id, label: r.name }))),
    employee: withKnown('employee', options.employees.filter((e) => inStores(e.locationId, picks.location)).map((e) => ({ id: e.id, label: e.name, hint: [e.code, hint(e.locationId)].filter(Boolean).join(' · ') }))),
  };

  const pick = (type: TargetType, ids: number[]) => setPicks((prev) => {
    const next = { ...prev, [type]: ids };
    if (type === 'location') {
      // Choices from a store that is no longer selected go with it.
      const keep = (rows: { id: number; locationId: number | null }[], chosen: number[]) => {
        const where = new Map(rows.map((r) => [r.id, r.locationId]));
        return chosen.filter((id) => !where.has(id) || inStores(where.get(id) ?? null, ids));
      };
      next.department = keep(options.departments, prev.department);
      next.section = keep(options.sections, prev.section);
      next.employee = keep(options.employees, prev.employee);
    }
    return next;
  });

  const targets = audience === 'everyone' ? [] : TARGET_LABELS.flatMap(([type]) => picks[type].map((id) => ({ type, id })));
  const groupTypes = TARGET_LABELS.filter(([type]) => type !== 'employee' && picks[type].length > 0).map(([, label]) => label.toLowerCase());
  const extra = (source?.targets ?? []).filter((t: Target) => (t.type === 'floor' || t.type === 'designation') && picks[t.type].includes(t.id));

  const check = async (e: React.FormEvent) => {
    e.preventDefault();
    if (audience === 'targeted' && targets.length === 0) { setError('Choose who should do this SOP, or choose Everyone.'); return; }
    setBusy(true);
    setError('');
    try {
      setPeople((await api.post<{ people: Person[] }>('/role-sop/preview', { audience, targets })).people);
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true);
    setError('');
    const body = {
      audience, targets,
      ...(withDetails ? {
        title: details.title, description: details.description.trim() || null, category: details.category, shift: details.shift,
        timeSlot: details.timeSlot.trim() || null, deadlineTime: details.deadlineTime || null,
      } : {}),
    };
    try {
      if (source && (mode === 'edit' || mode === 'assign')) await api.patch(`/role-sop/templates/${source.id}`, body);
      else await api.post('/role-sop/templates', body);
      onSaved(mode === 'assign' ? 'SOP assigned.' : 'SOP saved.');
    } catch (err) { setError(errorMessage(err)); setBusy(false); }
  };

  const set = (patch: Partial<typeof details>) => setDetails((d) => ({ ...d, ...patch }));
  const problem = error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>;

  if (people) {
    return (
      <Modal open className="touch" onClose={onClose} title={`This SOP will go to ${people.length} ${people.length === 1 ? 'person' : 'people'}`} description={source && mode === 'assign' ? source.title : details.title}
        footer={<>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => { setPeople(null); setError(''); }}>Back</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : mode === 'assign' ? 'Assign SOP' : 'Save SOP'}</button>
        </>}>
        <div className="space-y-3">
          {problem}
          {people.length === 0
            ? <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">Nobody matches these choices today. Go back to change them, or save it and it will reach people who match later.</p>
            : (
              <ul className="divide-y divide-ink-100 rounded-md border border-ink-200">
                {people.map((p) => (
                  <li key={p.id} className="px-3 py-2 text-sm">
                    <span className="font-medium text-ink-900">{p.name}</span> <span className="text-ink-500">{p.code}</span>
                    <span className="block text-xs text-ink-600">{p.roleName}{p.locationName ? ` · ${p.locationName}` : ''}</span>
                  </li>
                ))}
              </ul>
            )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal open className="touch" onClose={onClose} size="lg" title={HEADINGS[mode]} description={mode === 'assign' ? source?.title : undefined}
      footer={<>
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button type="submit" form="sop-form" className="btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Check who gets it'}</button>
      </>}>
      <form id="sop-form" className="space-y-5" onSubmit={(e) => void check(e)}>
        {withDetails && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2"><Field label="Title" required>
              <input className="input" required minLength={2} maxLength={200} value={details.title} onChange={(e) => set({ title: e.target.value })} placeholder="Evening cash audit" />
            </Field></div>
            <div className="sm:col-span-2"><Field label="Instructions">
              <textarea className="input" rows={3} maxLength={500} value={details.description} onChange={(e) => set({ description: e.target.value })} placeholder="What to do, step by step" />
            </Field></div>
            <Field label="Category" required>
              <input className="input" required minLength={2} maxLength={80} list="sop-categories" value={details.category} onChange={(e) => set({ category: e.target.value })} placeholder="Choose or type a new one" />
              <datalist id="sop-categories">{options.categories.map((c) => <option key={c} value={c} />)}</datalist>
            </Field>
            <Field label="Shift">
              <select className="input" value={details.shift} onChange={(e) => set({ shift: e.target.value as SopShift })}>
                {(Object.keys(SHIFT_LABEL) as SopShift[]).map((s) => <option key={s} value={s}>{SHIFT_LABEL[s]}</option>)}
              </select>
            </Field>
            <Field label="Time slot"><input className="input" maxLength={64} value={details.timeSlot} onChange={(e) => set({ timeSlot: e.target.value })} placeholder="09:30 - 10:30" /></Field>
            <Field label="Deadline"><input type="time" className="input" value={details.deadlineTime} onChange={(e) => set({ deadlineTime: e.target.value })} /></Field>
          </div>
        )}

        <fieldset className="space-y-4">
          <legend className="mb-2 text-sm font-semibold text-ink-900">Who should do this?</legend>
          {options.canChooseEveryone && (
            <div className="grid gap-2 sm:grid-cols-2">
              {([['targeted', 'Chosen people', 'By store, department, section, role or name'], ['everyone', 'Everyone', 'Every active employee in every store']] as const).map(([value, title, text]) => (
                <label key={value} className={cx('flex min-h-11 cursor-pointer items-start gap-2.5 rounded-md border p-3', audience === value ? 'border-brand-600 bg-brand-50' : 'border-ink-300')}>
                  <input type="radio" name="audience" className="mt-0.5 h-4 w-4 shrink-0" checked={audience === value} onChange={() => setAudience(value)} />
                  <span><span className="block text-sm font-medium text-ink-900">{title}</span><span className="block text-xs text-ink-600">{text}</span></span>
                </label>
              ))}
            </div>
          )}
          {audience === 'targeted' && (
            <>
              <div className="grid items-start gap-4 sm:grid-cols-2">
                <MultiSelect label="Stores" options={lists.location} value={picks.location} onChange={(v) => pick('location', v)} placeholder={options.canChooseEveryone ? 'Any store' : 'Choose your store'} />
                <MultiSelect label="Roles" options={lists.role} value={picks.role} onChange={(v) => pick('role', v)} placeholder="Any role" />
                <MultiSelect label="Departments" options={lists.department} value={picks.department} onChange={(v) => pick('department', v)} placeholder="Any department" />
                <MultiSelect label="Sections" options={lists.section} value={picks.section} onChange={(v) => pick('section', v)} placeholder="Any section" />
              </div>
              {extra.length > 0 && (
                <div>
                  <span className="label">Also limited to</span>
                  <div className="flex flex-wrap gap-1.5">
                    {extra.map((t) => (
                      <button key={`${t.type}:${t.id}`} type="button" className="btn-secondary btn-sm" onClick={() => pick(t.type, picks[t.type].filter((id) => id !== t.id))}>
                        {t.type === 'floor' ? 'Floor' : 'Designation'}: {t.name} (remove)
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <MultiSelect label="Named employees" options={lists.employee} value={picks.employee} onChange={(v) => pick('employee', v)} placeholder="Nobody by name"
                hint="People named here always get the SOP, whatever else is chosen." />
              {groupTypes.length > 1 && <p className="text-xs text-ink-600">A person must match the {groupTypes.slice(0, -1).join(', ')} and the {groupTypes[groupTypes.length - 1]} chosen above.</p>}
            </>
          )}
        </fieldset>
        {problem}
      </form>
    </Modal>
  );
}
