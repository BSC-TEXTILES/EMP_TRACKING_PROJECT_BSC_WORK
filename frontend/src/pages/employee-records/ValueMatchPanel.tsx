import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { cx } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog, Field, Modal } from '../../components/ui';
import type { Options } from './types';

/**
 * Values of the file that are not in the store's own lists: choose the record each one
 * means, or create it. A value that is left alone is saved as "missing", never guessed.
 */

export type MatchField = 'location' | 'floor' | 'section' | 'department' | 'designation';
export type Matches = Partial<Record<MatchField, Record<string, number>>>;
export interface UnmatchedValue {
  field: MatchField; key: string; value: string; locationId: number | null; floorId: number | null;
  rows: number; chosenId: number | null; suggestedId: number | null;
}

const NAMES: Record<MatchField, { one: string; many: string }> = {
  location: { one: 'location', many: 'Locations' },
  floor: { one: 'floor', many: 'Floors' },
  section: { one: 'section', many: 'Sections' },
  department: { one: 'department', many: 'Departments' },
  designation: { one: 'designation', many: 'Designations' },
};
const ORDER: MatchField[] = ['location', 'floor', 'section', 'department', 'designation'];
const needsStore = (f: MatchField) => f === 'floor' || f === 'section' || f === 'department';

export function ValueMatchPanel({ values, options, canCreate, onChoose, onCreated }: {
  values: UnmatchedValue[];
  options: Options;
  canCreate: boolean;
  onChoose: (choices: { field: MatchField; key: string; id: number | null }[]) => void;
  onCreated: () => Promise<void>;
}) {
  const toast = useToast();
  const [creating, setCreating] = useState<UnmatchedValue | null>(null);
  const [createAll, setCreateAll] = useState<MatchField | null>(null);
  const [busy, setBusy] = useState(false);

  const storeOf = (id: number | null) => options.locations.find((l) => l.id === id);
  const floorOf = (id: number | null) => options.floors.find((f) => f.id === id);
  const choicesFor = (u: UnmatchedValue): { id: number; label: string }[] => {
    const here = (x: { locationId: number | null }) => x.locationId === null || x.locationId === u.locationId;
    switch (u.field) {
      case 'location': return options.locations.map((l) => ({ id: l.id, label: `${l.code} – ${l.name}` }));
      case 'floor': return options.floors.filter(here).map((f) => ({ id: f.id, label: f.name }));
      case 'section': return options.sections.filter((s) => here(s) && (u.floorId === null || s.floorId === null || s.floorId === u.floorId))
        .map((s) => ({ id: s.id, label: u.floorId === null && s.floorId ? `${s.name} (${floorOf(s.floorId)?.name ?? ''})` : s.name }));
      case 'department': return options.departments.filter(here).map((d) => ({ id: d.id, label: d.name }));
      case 'designation': return options.designations.map((d) => ({ id: d.id, label: d.title }));
    }
  };
  const creatable = (u: UnmatchedValue) => u.chosenId === null && u.field !== 'location' && (!needsStore(u.field) || u.locationId !== null) && (u.field !== 'section' || u.floorId !== null);

  const create = async (items: { field: MatchField; key: string; name: string; code?: string; locationId: number | null; floorId: number | null }[]) => {
    setBusy(true);
    try {
      const done: { field: MatchField; key: string; id: number }[] = [];
      const failed: { name: string; reason: string }[] = [];
      for (let i = 0; i < items.length; i += 100) {
        const res = await api.post<{ created: typeof done; failed: typeof failed }>('/employee-master/import/create-values', { items: items.slice(i, i + 100) });
        done.push(...res.created); failed.push(...res.failed);
      }
      if (done.length) { await onCreated(); onChoose(done); toast.success(`${done.length} created and matched.`); }
      if (failed.length) toast.error(`Not created: ${failed.slice(0, 3).map((f) => `${f.name} (${f.reason})`).join(' ')}${failed.length > 3 ? ` and ${failed.length - 3} more.` : ''}`);
      if (!failed.length) { setCreating(null); setCreateAll(null); }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const open = values.filter((v) => v.chosenId === null);
  const suggested = open.filter((v) => v.suggestedId !== null);
  const fields = ORDER.filter((f) => values.some((v) => v.field === f));
  const allOf = createAll ? open.filter((v) => v.field === createAll && creatable(v)) : [];

  return (
    <section className="touch rounded-md border border-amber-300" aria-label="Values that are not matched">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-ink-900">{open.length ? `${open.length} value${open.length === 1 ? '' : 's'} in the file not matched` : 'Every value is matched'}</h3>
          <p className="text-xs text-ink-600">Choose what each one means{canCreate ? ', or create it as new' : ''}. Values you leave alone are saved as missing.</p>
        </div>
        {suggested.length > 0 && (
          <button type="button" className="btn-secondary btn-sm" onClick={() => onChoose(suggested.map((v) => ({ field: v.field, key: v.key, id: v.suggestedId })))}>
            Use the {suggested.length} closest match{suggested.length === 1 ? '' : 'es'}
          </button>
        )}
      </div>
      <div className="max-h-[26rem] overflow-y-auto">
        {fields.map((f) => {
          const list = values.filter((v) => v.field === f);
          const addable = list.filter(creatable);
          return (
            <div key={f}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 bg-ink-50 px-4 py-2">
                <h4 className="text-xs font-semibold text-ink-700">{NAMES[f].many} ({list.length})</h4>
                {canCreate && addable.length > 1 && (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setCreateAll(f)}>Create all {addable.length} as new</button>
                )}
              </div>
              <ul className="divide-y divide-ink-100">
                {list.map((u) => {
                  const choices = choicesFor(u);
                  const blocked = needsStore(f) && u.locationId === null;
                  const hint = u.chosenId === null ? choices.find((c) => c.id === u.suggestedId) : undefined;
                  const place = [needsStore(f) ? storeOf(u.locationId)?.code ?? 'no location' : null, f === 'section' ? floorOf(u.floorId)?.name : null].filter(Boolean).join(', ');
                  return (
                    <li key={u.key} className="grid items-center gap-2 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto]">
                      <p className="min-w-0 text-sm">
                        <span className="break-words font-medium text-ink-900">{u.value}</span>
                        <span className="block text-xs text-ink-500">{place ? `${place} · ` : ''}{u.rows} row{u.rows === 1 ? '' : 's'}</span>
                      </p>
                      <div className="min-w-0">
                        <select className={cx('input w-full', u.chosenId === null ? '' : 'border-emerald-500')} disabled={blocked || busy} aria-label={`${NAMES[f].one} for ${u.value}`}
                          value={u.chosenId ?? ''} onChange={(e) => onChoose([{ field: f, key: u.key, id: e.target.value ? Number(e.target.value) : null }])}>
                          <option value="">{blocked ? 'Match the location first' : 'Leave empty'}</option>
                          {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                        {hint && <button type="button" className="mt-1 text-left text-xs font-medium text-brand-700 hover:underline" onClick={() => onChoose([{ field: f, key: u.key, id: hint.id }])}>Use {hint.label}</button>}
                      </div>
                      {canCreate && u.chosenId === null && <button type="button" className="btn-secondary btn-sm justify-self-start sm:justify-self-end" disabled={blocked || busy} onClick={() => setCreating(u)}>Create new</button>}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>

      {creating && (
        <CreateValueModal key={creating.key} value={creating} store={storeOf(creating.locationId)?.name} busy={busy}
          floors={options.floors.filter((x) => x.locationId === creating.locationId)} onClose={() => setCreating(null)}
          onSave={(v) => void create([{ field: creating.field, key: creating.key, locationId: creating.locationId, ...v }])} />
      )}
      <ConfirmDialog
        open={Boolean(createAll)}
        title={createAll ? `Create ${allOf.length} new ${NAMES[createAll].many.toLowerCase()}?` : ''}
        description={`They get the names in the file: ${allOf.slice(0, 8).map((v) => v.value).join(', ')}${allOf.length > 8 ? ` and ${allOf.length - 8} more` : ''}. Check the spelling first: a wrong name also becomes a new record.`}
        confirmLabel="Create all" tone="brand" busy={busy}
        onConfirm={() => void create(allOf.map((v) => ({ field: v.field, key: v.key, name: v.value, locationId: v.locationId, floorId: v.floorId })))}
        onClose={() => setCreateAll(null)}
      />
    </section>
  );
}

function CreateValueModal({ value, store, floors, busy, onSave, onClose }: {
  value: UnmatchedValue; store?: string; floors: { id: number; name: string }[]; busy: boolean;
  onSave: (v: { name: string; code?: string; floorId: number | null }) => void; onClose: () => void;
}) {
  const [name, setName] = useState(value.value);
  const [code, setCode] = useState('');
  const [floorId, setFloorId] = useState(value.floorId ? String(value.floorId) : '');
  const kind = NAMES[value.field].one;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({ name: name.trim(), code: code.trim() || undefined, floorId: floorId ? Number(floorId) : null });
  };
  return (
    <Modal open onClose={onClose} title={`New ${kind}`} size="sm" description={needsStore(value.field) ? `In ${store ?? 'this store'}. The ${value.rows} row${value.rows === 1 ? '' : 's'} with “${value.value}” will use it.` : undefined}>
      <form className="touch space-y-3" onSubmit={submit}>
        <Field label="Name" required><input className="input" value={name} minLength={2} maxLength={120} required onChange={(e) => setName(e.target.value)} /></Field>
        {value.field === 'section' && (
          <Field label="Floor" required>
            <select className="input" value={floorId} required disabled={value.floorId !== null} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">Choose a floor</option>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Short code" required={value.field === 'location'} hint={value.field === 'location' ? '2 to 12 letters or digits, e.g. BEL.' : 'Leave empty to create one from the name.'}>
          <input className="input uppercase" value={code} maxLength={value.field === 'location' ? 12 : 24} required={value.field === 'location'} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Creating…' : `Create ${kind}`}</button>
        </div>
      </form>
    </Modal>
  );
}
