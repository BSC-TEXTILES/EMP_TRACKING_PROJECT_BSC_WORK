import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { mediaUrl } from '../lib/native';
import { cx, formatDate, formatDateTime } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Badge, EmptyState, Field, Modal, PageHeader, Skeleton } from '../components/ui';

type Kind = 'leave' | 'shift' | 'employee' | 'correction';
interface Approval {
  kind: Kind; id: number; employeeId: number; employeeName: string; employeeCode: string; place: string | null;
  title: string; from: string | null; to: string | null; dates: [string, string] | null; days: number | null; reason: string | null;
  askedBy: string | null; createdAt: string; sentTo: string | null; documentFileId: number | null; resignation: boolean;
}

const KINDS: [Kind, string][] = [['leave', 'Leave'], ['shift', 'Shift changes'], ['employee', 'Employee requests'], ['correction', 'Attendance corrections']];
const DAY = 86_400_000;

function What({ item: a }: { item: Approval }) {
  if (a.resignation) return <>Last working day <strong className="font-semibold">{formatDate(a.dates?.[0])}</strong></>;
  if (a.kind === 'leave') return <><strong className="font-semibold">{formatDate(a.dates?.[0])}{a.dates && a.dates[1] !== a.dates[0] ? ` to ${formatDate(a.dates[1])}` : ''}</strong>{a.days ? ` (${a.days} ${a.days === 1 ? 'day' : 'days'})` : ''}</>;
  if (a.kind === 'correction') return <>{formatDate(a.dates?.[0])}, change to <strong className="font-semibold">{a.to}</strong></>;
  return <>From {a.from ?? 'no department'} to <strong className="font-semibold">{a.to}</strong></>;
}

/** Leave, shift changes, employee requests and corrections that wait for this person, the oldest first. */
export default function Approvals() {
  useDocumentTitle('Approvals');
  const { user } = useAuth();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const kind = params.get('kind') as Kind | null;
  const [items, setItems] = useState<Approval[] | null>(null);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState<{ item: Approval; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems((await api.get<{ items: Approval[] }>('/approvals')).items);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('mall:updated', (p) => { if (['shift', 'employee-request'].includes((p as { module?: string } | undefined)?.module ?? '')) void load(); });
  useSocketEvent('leave:updated', () => void load());

  const decide = async () => {
    if (!asking) return;
    const { item, approve } = asking;
    setBusy(true);
    try {
      const { done } = await api.post<{ done: boolean }>(`/approvals/${item.kind}/${item.id}`, { approve, note: note.trim() || null });
      toast(!approve ? 'Not approved. They are told why.' : done ? 'Approved.' : 'Your approval is saved. The next person still has to approve.', 'success');
      setAsking(null); setNote('');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
      await load();
      window.dispatchEvent(new CustomEvent('approvals:changed'));
    }
  };

  const shown = items?.filter((i) => !kind || i.kind === kind);
  const present = KINDS.filter(([k]) => k === kind || items?.some((i) => i.kind === k));
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title="Approvals" description="Everything that waits for your answer. A request nobody answers for a day goes to the next role."
        actions={user?.decidesEmployeeRequests ? <Link to="/employee-requests" className="btn-secondary min-h-11">Decided employee requests</Link> : undefined} />
      {error && !items && <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary min-h-11" onClick={() => void load()}>Try again</button></div>}
      {!items && !error && <div className="card p-4"><Skeleton lines={6} /></div>}
      {items && items.length > 0 && present.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {[[null, 'All'] as const, ...present].map(([k, label]) => (
            <button key={label} type="button" aria-pressed={kind === k} onClick={() => setParams(k ? { kind: k } : {}, { replace: true })}
              className={cx('min-h-11 rounded-full border px-4 text-sm font-medium', kind === k ? 'border-brand-700 bg-brand-700 text-white' : 'border-ink-300 bg-surface text-ink-800')}>
              {label} <span className="tabular-nums">{k ? items.filter((i) => i.kind === k).length : items.length}</span>
            </button>
          ))}
        </div>
      )}
      {shown?.length === 0 && <div className="card"><EmptyState title="Nothing is waiting for you" description="New leave, shift changes, resignations and other requests appear here." /></div>}
      {shown && shown.length > 0 && (
        <ul className="card divide-y divide-ink-100">
          {shown.map((a) => {
            const days = Math.floor((Date.now() - Date.parse(a.createdAt)) / DAY);
            return (
              <li key={`${a.kind}-${a.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                <div className="min-w-0 flex-1 basis-64 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-medium text-ink-900">
                    <span>{a.title}</span>
                    {days >= 1 && <Badge tone={days >= 2 ? 'danger' : 'warning'}>{days === 1 ? 'Waiting 1 day' : `Waiting ${days} days`}</Badge>}
                  </p>
                  <p className="text-sm text-ink-900"><strong className="font-semibold">{a.employeeName}</strong> <span className="text-ink-600">{a.employeeCode}{a.place ? ` · ${a.place}` : ''}</span></p>
                  <p className="text-sm text-ink-800"><What item={a} /></p>
                  {a.reason && <p className="break-words text-sm text-ink-700">{a.reason}</p>}
                  {a.documentFileId && <a className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 underline" href={mediaUrl(`/api/files/${a.documentFileId}`)} target="_blank" rel="noreferrer">Open the attached paper</a>}
                  <p className="text-xs text-ink-600">{a.askedBy ? `Asked by ${a.askedBy}, ` : 'Sent '}{formatDateTime(a.createdAt)}{a.sentTo ? `. Nobody answered, so it went to: ${a.sentTo}` : ''}</p>
                </div>
                <div className="flex w-full gap-2 sm:w-auto">
                  <button type="button" className="btn-secondary min-h-11 flex-1" onClick={() => setAsking({ item: a, approve: false })}>Do not approve</button>
                  <button type="button" className="btn-primary min-h-11 flex-1" onClick={() => setAsking({ item: a, approve: true })}>Approve</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {asking && (
        <Modal open size="sm" onClose={() => setAsking(null)} title={asking.approve ? `Approve: ${asking.item.title}?` : `Do not approve: ${asking.item.title}?`}>
          <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void decide(); }}>
            <p className="text-sm text-ink-800"><strong className="font-semibold">{asking.item.employeeName}</strong>. <What item={asking.item} />.</p>
            {asking.approve && asking.item.resignation && <p className="text-sm text-ink-700">After that day they leave the lists of working people. Their records stay.</p>}
            <Field label={asking.approve ? 'Note (optional)' : 'Why not?'} required={!asking.approve}><input className="input" maxLength={255} required={!asking.approve} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setAsking(null)}>Back</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : asking.approve ? 'Approve' : 'Do not approve'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
