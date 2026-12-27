import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';

interface Section { id: number; name: string; floorId: number | null; floorName: string | null; people: number; heads: string | null }
interface Data { canAdd: boolean; floors: { id: number; name: string }[]; sections: Section[] }

/** The sections of the head's own department: add one, change its name, see who works there. */
export function SectionsStep({ unit }: { unit: { id: number; name: string } }) {
  const { toast } = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Section | 'new' | null>(null);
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
            <li key={s.id} className="flex items-center gap-2 px-4 py-3">
              <Link to={`/my-section/team?section=${s.id}`} className="min-w-0 flex-1">
                <span className="block break-words text-base font-medium text-ink-900">{s.name}</span>
                <span className="block text-sm text-ink-600">{s.floorName ?? 'No floor'}</span>
                <span className="block text-sm text-ink-600">{s.people === 1 ? '1 person' : `${s.people} people`}</span>
                {s.heads && <span className="block text-sm text-ink-600">Head: {s.heads}</span>}
              </Link>
              <button type="button" className="btn-secondary min-h-11 shrink-0" aria-label={`Change the name of ${s.name}`} onClick={() => setEditing(s)}>Edit name</button>
            </li>
          ))}
        </ul>
      )}
      {!data.canAdd && <p className="text-sm text-ink-600">The head of the whole department adds new sections.</p>}
      {editing && <SectionForm unitId={unit.id} section={editing === 'new' ? null : editing} floors={data.floors} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); toast(message, 'success'); void load(); }} />}
    </>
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
