import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal } from '../../components/ui';

export interface OldHeadOffer { locationId: number; departmentId: number; unitName: string; heads: { id: number; name: string }[]; from: { id: number; name: string; count: number }[] }

/** Unfinished tasks of today still with someone who is no longer head of this department; null when there are none. */
export async function findOldHeadTasks(locationId: number, departmentId: number, unitName: string): Promise<OldHeadOffer | null> {
  try {
    const res = await api.get<Pick<OldHeadOffer, 'heads' | 'from'>>(`/store-tasks/old-head-tasks?locationId=${locationId}&departmentId=${departmentId}`);
    return res.from.length > 0 && res.heads.length > 0 ? { locationId, departmentId, unitName, ...res } : null;
  } catch {
    return null; // Only an offer: the change of head itself is already saved.
  }
}

export function OldHeadTasksModal({ offer, onClose }: { offer: OldHeadOffer; onClose: () => void }) {
  const { toast } = useToast();
  const [toId, setToId] = useState(String(offer.heads[0].id));
  const [left, setLeft] = useState(offer.from);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (left.length === 0) onClose(); }, [left, onClose]);

  const move = async (person: OldHeadOffer['from'][number]) => {
    setBusy(true);
    try {
      const res = await api.post<{ moved: number; alreadyThere: number }>('/store-tasks/old-head-tasks/move', { locationId: offer.locationId, departmentId: offer.departmentId, fromEmployeeId: person.id, toEmployeeId: Number(toId) });
      toast(res.moved > 0 ? `${res.moved} task(s) moved.` : `The new head already had these tasks, so ${person.name}'s copies were archived.`, 'success');
      setLeft((list) => list.filter((p) => p.id !== person.id));
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Move today's unfinished tasks?" description={`${offer.unitName} has a new head. New tasks go to them from the next time tasks are assigned.`}
      footer={<div className="touch"><button type="button" className="btn-secondary" onClick={onClose}>Leave them as they are</button></div>}>
      <div className="touch space-y-4">
        {offer.heads.length > 1 && <Field label="Move to"><select className="input" value={toId} onChange={(e) => setToId(e.target.value)}>{offer.heads.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></Field>}
        <ul className="divide-y divide-ink-100">
          {left.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <p className="min-w-0 flex-1 basis-40 text-sm text-ink-900">{p.name} still has {p.count} unfinished task{p.count === 1 ? '' : 's'} of today.</p>
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void move(p)}>Move to {offer.heads.find((h) => String(h.id) === toId)?.name}</button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
