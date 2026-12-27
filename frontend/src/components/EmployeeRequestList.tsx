import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/format';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, Badge, EmptyState, Field, Modal, Skeleton } from './ui';

export interface EmployeeRequest {
  id: number; kind: 'move' | 'resign'; lastDay: string | null; applied: boolean; employeeId: number; employeeName: string; employeeCode: string; photoUrl: string | null; designation: string | null; storeName: string;
  from: string | null; to: string | null; reason: string | null; status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requestedByName: string | null; reviewedByName: string | null; reviewNote: string | null; createdAt: string; reviewedAt: string | null; canDecide: boolean; canCancel: boolean;
}
const TONE = { pending: 'warning', approved: 'success', rejected: 'danger', cancelled: 'neutral' } as const;
const WORD = { pending: 'Waiting', approved: 'Approved', rejected: 'Not approved', cancelled: 'Taken back' } as const;

export function useEmployeeRequests() {
  const [rows, setRows] = useState<EmployeeRequest[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setRows((await api.get<{ requests: EmployeeRequest[] }>('/employee-requests')).requests);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('mall:updated', (p) => { if ((p as { module?: string } | undefined)?.module === 'employee-request') void load(); });
  return { rows, error, load };
}

/** The requests with approve, refuse and take back, for the head who asks and the people who decide. */
export function EmployeeRequestList({ rows, error, reload, empty, showStore }: {
  rows: EmployeeRequest[] | null; error: string; reload: () => Promise<void>; empty: { title: string; description: string }; showStore?: boolean;
}) {
  const { toast } = useToast();
  const [deciding, setDeciding] = useState<{ request: EmployeeRequest; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (call: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await call();
      toast(done, 'success');
      setDeciding(null); setNote('');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
      await reload();
    }
  };

  const resigning = deciding?.request.kind === 'resign';

  if (error && !rows) return <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary min-h-11" onClick={() => void reload()}>Try again</button></div>;
  if (!rows) return <div className="card p-4"><Skeleton lines={5} /></div>;
  if (rows.length === 0) return <div className="card"><EmptyState title={empty.title} description={empty.description} /></div>;
  return (
    <>
      <ul className="card divide-y divide-ink-100">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
            <Avatar name={r.employeeName} src={r.photoUrl} size={40} />
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-base font-medium text-ink-900">{r.employeeName} <span className="text-sm font-normal text-ink-500">{r.employeeCode}{r.designation ? ` · ${r.designation}` : ''}</span></p>
              {r.kind === 'resign' ? (
                <p className="text-sm text-ink-800"><strong className="font-semibold">Resigned</strong>{r.from ? `, ${r.from}` : ''}{showStore ? `, ${r.storeName}` : ''}. Last working day {formatDate(r.lastDay)}{r.status === 'approved' && !r.applied ? ', works until then' : ''}.</p>
              ) : <p className="text-sm text-ink-800">From {r.from ?? 'no department'} to <strong className="font-semibold">{r.to ?? 'a removed department'}</strong>{showStore ? `, ${r.storeName}` : ''}</p>}
              {r.reason && <p className="text-sm text-ink-700">{r.reason}</p>}
              <p className="text-xs text-ink-600">
                Asked by {r.requestedByName ?? 'someone'}, {formatDateTime(r.createdAt)}
                {r.reviewedByName ? `. ${WORD[r.status]} by ${r.reviewedByName}${r.reviewNote ? `: ${r.reviewNote}` : ''}` : ''}
              </p>
            </div>
            {r.canDecide ? (
              <div className="flex w-full gap-2 sm:w-auto">
                <button type="button" className="btn-secondary min-h-11 flex-1" disabled={busy} onClick={() => setDeciding({ request: r, approve: false })}>Do not approve</button>
                <button type="button" className="btn-primary min-h-11 flex-1" disabled={busy} onClick={() => setDeciding({ request: r, approve: true })}>{r.kind === 'resign' ? 'Accept' : 'Approve'}</button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Badge tone={TONE[r.status]}>{WORD[r.status]}</Badge>
                {r.canCancel && <button type="button" className="btn-secondary min-h-11" disabled={busy} onClick={() => void run(() => api.post(`/employee-requests/${r.id}/cancel`), 'Request taken back.')}>Take back</button>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {deciding && (
        <Modal open size="sm" onClose={() => setDeciding(null)} title={!deciding.approve ? 'Do not approve?' : resigning ? `Accept the resignation of ${deciding.request.employeeName}?` : `Move ${deciding.request.employeeName}?`}
          description={deciding.approve && resigning
            ? `After ${formatDate(deciding.request.lastDay)} they leave the lists of working people and cannot sign in. Their attendance and records stay.`
            : deciding.approve
            ? `They move from ${deciding.request.from ?? 'no department'} to ${deciding.request.to ?? ''} now, and report to ${deciding.request.requestedByName ?? 'the head who asked'}.`
            : `${deciding.request.employeeName} stays where they are. ${deciding.request.requestedByName ?? 'The head'} is told.`}>
          <form className="touch space-y-4" onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.post(`/employee-requests/${deciding.request.id}/review`, { approve: deciding.approve, note: note.trim() || null }),
              deciding.approve && resigning ? 'Resignation accepted.' : deciding.approve ? `${deciding.request.employeeName} now works in ${deciding.request.to ?? 'the new department'}.` : 'Not approved. Nothing was changed.');
          }}>
            <Field label="Note (optional)"><input className="input" maxLength={255} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setDeciding(null)}>Back</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : deciding.approve ? resigning ? 'Accept' : 'Approve and move' : 'Do not approve'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
