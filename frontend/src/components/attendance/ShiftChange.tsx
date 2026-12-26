import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { cx, formatDateTime } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Badge, EmptyState, Field, Modal, Skeleton } from '../ui';

/** 'direct' changes a shift at once; 'request' asks an approver first. */
export type ShiftMode = 'direct' | 'request' | 'none';
export interface PendingShift { id: number; toShift: string }

/** Shift name of one person, with the change button for those who may ask or decide. */
export function ShiftName({ employeeId, name, shift, pending, mode, large, onChanged }: {
  employeeId: number; name: string; shift: string | null; pending: PendingShift | null; mode: ShiftMode;
  /** Phone size: the button is 44px high. */
  large?: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-x-2 text-sm">
      <span className="font-medium text-ink-900">{shift ?? 'No shift'}</span>
      {pending ? <span className="text-xs text-amber-800">{pending.toShift} waiting for approval</span>
        : mode !== 'none' && <button type="button" className={cx('font-medium text-brand-700 hover:underline', large ? 'min-h-11 px-2 text-sm' : 'text-xs')} aria-label={`Change the shift of ${name}`} onClick={() => setOpen(true)}>Change</button>}
      {open && <ShiftModal employeeId={employeeId} name={name} shift={shift} mode={mode} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); onChanged(); }} />}
    </div>
  );
}

function ShiftModal({ employeeId, name, shift, mode, onClose, onSaved }: { employeeId: number; name: string; shift: string | null; mode: ShiftMode; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [shifts, setShifts] = useState<string[]>([]);
  const [toShift, setToShift] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get<{ shifts: string[] }>('/shift-changes/options').then((r) => setShifts(r.shifts)).catch((e) => setError(errorMessage(e))); }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await api.post<{ status: string }>('/shift-changes', { employeeId, toShift, reason: reason.trim() || null });
      toast(res.status === 'approved' ? `${name} is now on ${toShift}.` : 'Sent for approval. The shift changes when it is approved.', 'success');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Change shift" size="sm" description={`${name}, now on ${shift ?? 'no shift'}`}>
      <form className="touch space-y-3" onSubmit={(e) => void save(e)}>
        <Field label="New shift" required>
          <select className="input" value={toShift} required onChange={(e) => setToShift(e.target.value)}>
            <option value="">Choose a shift</option>
            {shifts.filter((s) => s !== shift).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </Field>
        <Field label="Reason"><input className="input" value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)} /></Field>
        {mode === 'request' && <p className="text-sm text-ink-600">The shift changes after the department head, HR, the store manager, the assistant store manager or the Super Admin approves it.</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || !toShift}>{busy ? 'Saving…' : mode === 'direct' ? 'Change shift' : 'Send for approval'}</button>
        </div>
      </form>
    </Modal>
  );
}

interface ShiftRequest {
  id: number; employeeName: string; employeeCode: string; departmentName: string | null; fromShift: string | null; toShift: string; reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'; requestedByName: string | null; reviewedByName: string | null; reviewNote: string | null;
  createdAt: string; reviewedAt: string | null; canReview: boolean; canCancel: boolean;
}
const TONE = { pending: 'warning', approved: 'success', rejected: 'danger', cancelled: 'neutral' } as const;
const WORD = { pending: 'Waiting', approved: 'Approved', rejected: 'Not approved', cancelled: 'Taken back' } as const;

/** How many shift changes wait for this user's decision. */
export function useShiftWaiting(): number {
  const [waiting, setWaiting] = useState(0);
  const load = useCallback(() => {
    api.get<{ requests: ShiftRequest[] }>('/shift-changes').then((r) => setWaiting(r.requests.filter((x) => x.canReview).length)).catch(() => {});
  }, []);
  useEffect(load, [load]);
  useSocketEvent('mall:updated', (p) => { if ((p as { module?: string } | undefined)?.module === 'shift') load(); });
  return waiting;
}

/** Shift changes of the people this user looks after: approve, refuse or take back. */
export function ShiftRequests() {
  const { toast } = useToast();
  const [rows, setRows] = useState<ShiftRequest[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ requests: ShiftRequest[] }>('/shift-changes');
      setRows(res.requests); setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('mall:updated', (p) => { if ((p as { module?: string } | undefined)?.module === 'shift') void load(); });

  const act = async (r: ShiftRequest, action: 'approve' | 'refuse' | 'cancel') => {
    setBusy(r.id);
    try {
      if (action === 'cancel') await api.post(`/shift-changes/${r.id}/cancel`);
      else await api.post(`/shift-changes/${r.id}/review`, { approve: action === 'approve' });
      toast(action === 'approve' ? `${r.employeeName} is now on ${r.toShift}.` : action === 'refuse' ? 'Not approved. The shift stays as it was.' : 'Request taken back.', 'success');
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  if (error && !rows) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>;
  if (!rows) return <div className="card p-4"><Skeleton lines={5} /></div>;
  if (rows.length === 0) return <div className="card"><EmptyState title="No shift changes yet" description="Use Change next to a shift name in the register to ask for one." /></div>;
  return (
    <ul className="card divide-y divide-ink-100">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0 flex-1 basis-56">
            <p className="text-base font-medium text-ink-900">{r.employeeName} <span className="text-sm font-normal text-ink-500">{r.employeeCode}</span></p>
            <p className="text-sm text-ink-800">{r.fromShift ?? 'No shift'} to <strong>{r.toShift}</strong>{r.departmentName ? ` · ${r.departmentName}` : ''}</p>
            <p className="text-xs text-ink-600">
              {r.status === 'approved' && r.reviewedByName === r.requestedByName ? `Changed by ${r.requestedByName}` : `Asked by ${r.requestedByName ?? 'someone'}`}, {formatDateTime(r.createdAt)}
              {r.reviewedByName && r.reviewedByName !== r.requestedByName ? `. ${WORD[r.status]} by ${r.reviewedByName}` : ''}
            </p>
            {(r.reason || r.reviewNote) && <p className="text-sm text-ink-600">{[r.reason, r.reviewNote].filter(Boolean).join('. ')}</p>}
          </div>
          {r.canReview ? (
            <div className="flex w-full gap-2 sm:w-auto">
              <button type="button" className="btn-secondary min-h-11 flex-1" disabled={busy === r.id} onClick={() => void act(r, 'refuse')}>Do not approve</button>
              <button type="button" className="btn-primary min-h-11 flex-1" disabled={busy === r.id} onClick={() => void act(r, 'approve')}>Approve</button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Badge tone={TONE[r.status]}>{WORD[r.status]}</Badge>
              {r.canCancel && <button type="button" className="btn-secondary min-h-11" disabled={busy === r.id} onClick={() => void act(r, 'cancel')}>Take back</button>}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
