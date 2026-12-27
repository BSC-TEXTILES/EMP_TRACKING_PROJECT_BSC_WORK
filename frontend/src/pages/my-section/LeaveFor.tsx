import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal, Skeleton } from '../../components/ui';

interface Options {
  route: { manager: { id: number; name: string } | null; hrApprovers: { id: number; name: string }[]; canApply: boolean; issues: string[] };
  balances: { leaveTypeId: number; name: string; allocated: number; available: number; requiresDocument: boolean; isPaid: boolean }[];
}
type Length = 'days' | 'first_half' | 'second_half';

/** A head applies for leave for somebody of the own team, who has no login. HR decides as usual. */
export function LeaveFor({ employeeId, name, onClose, onDone }: { employeeId: number; name: string; onClose: () => void; onDone: () => void }) {
  const { success } = useToast();
  const [options, setOptions] = useState<Options | null>(null);
  const [typeId, setTypeId] = useState('');
  const [length, setLength] = useState<Length>('days');
  const [from, setFrom] = useState(todayDateString());
  const [to, setTo] = useState(todayDateString());
  const [reason, setReason] = useState('');
  const [hrId, setHrId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get<Options>(`/leave/for/${employeeId}`).then((o) => { setOptions(o); setHrId(String(o.route.hrApprovers[0]?.id ?? '')); }).catch((e) => setError(errorMessage(e)));
  }, [employeeId]);

  const type = options?.balances.find((b) => String(b.leaveTypeId) === typeId);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const documentFileId = file ? (await api.uploadFile(file)).id : undefined;
      const half = length !== 'days';
      const res = await api.post<{ days: number }>(`/leave/for/${employeeId}`, {
        leaveTypeId: Number(typeId), startDate: from, endDate: half ? from : to, reason: reason.trim() || null, hrApproverId: Number(hrId) || undefined, documentFileId,
        ...(half ? { isHalfDay: true, halfDaySlot: length } : {}),
      });
      success(`Leave for ${name} sent to HR: ${res.days} ${res.days === 1 ? 'day' : 'days'}.`);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal open size="sm" onClose={onClose} title={`Leave for ${name}`}>
      {!options ? (error ? <p role="alert" className="text-sm text-red-700">{error}</p> : <Skeleton lines={5} />) : !options.route.canApply ? (
        <p role="alert" className="text-sm text-red-700">{options.route.issues.join(' ')}</p>
      ) : (
        <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
          <Field label="Kind of leave" required>
            <select className="input" required value={typeId} onChange={(e) => setTypeId(e.target.value)}>
              <option value="">Choose</option>
              {options.balances.map((b) => <option key={b.leaveTypeId} value={b.leaveTypeId}>{b.name}{b.isPaid && b.allocated > 0 ? ` (${b.available} left)` : ''}</option>)}
            </select>
          </Field>
          <Field label="How long">
            <select className="input" value={length} onChange={(e) => setLength(e.target.value as Length)}>
              <option value="days">Full day or more</option>
              <option value="first_half">Half day, morning</option>
              <option value="second_half">Half day, afternoon</option>
            </select>
          </Field>
          <div className={length === 'days' ? 'grid grid-cols-2 gap-3' : ''}>
            <Field label={length === 'days' ? 'From' : 'Date'} required>
              <input type="date" className="input" required min={todayDateString()} value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} />
            </Field>
            {length === 'days' && <Field label="To" required><input type="date" className="input" required min={from} value={to} onChange={(e) => setTo(e.target.value)} /></Field>}
          </div>
          <Field label="Reason (optional)"><input className="input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {type?.requiresDocument && <Field label="Supporting document" required><input type="file" className="input" required accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>}
          {options.route.hrApprovers.length > 1 && (
            <Field label="HR who decides">
              <select className="input" value={hrId} onChange={(e) => setHrId(e.target.value)}>{options.route.hrApprovers.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select>
            </Field>
          )}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy || !typeId}>{busy ? 'Sending…' : 'Apply for leave'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
