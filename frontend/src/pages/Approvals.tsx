import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { mediaUrl } from '../lib/native';
import { cx, formatDate, formatDateTime } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, Badge, EmptyState, Field, Modal, PageHeader, Skeleton } from '../components/ui';
import { Icon } from '../components/icons';

type Kind = 'leave' | 'support' | 'shift' | 'employee' | 'correction';
interface Approval {
  kind: Kind; id: number; employeeId: number; employeeName: string; employeeCode: string; place: string | null;
  title: string; from: string | null; to: string | null; dates: [string, string] | null; days: number | null; reason: string | null;
  askedBy: string | null; createdAt: string; sentTo: string | null; documentFileId: number | null; resignation: boolean;
  steps: { who: string; state: string }[]; support: 'hr' | 'maintenance' | 'stationery' | 'bags' | 'housekeeping' | null; items: { name: string; quantity: number }[]; urgent: boolean;
}

const KINDS: [Kind, string][] = [['leave', 'Leave'], ['support', 'Stationery and help'], ['shift', 'Shift changes'], ['employee', 'Employee requests'], ['correction', 'Attendance corrections']];
const DAY = 86_400_000;

/** What the two buttons say: leave is approved, stationery and help are accepted and then carried out. */
const words = (a: Approval) => (a.kind === 'support' ? { yes: 'Accept', no: 'Not possible' } : { yes: 'Approve', no: 'Do not approve' });

/** Leave needs a yes from the head or a manager and one from HR. */
function Steps({ steps }: { steps: Approval['steps'] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" aria-label="Who answers">
      {steps.map((s) => (
        <li key={s.who} className={cx('inline-flex items-center gap-1.5', s.state === 'approved' ? 'text-emerald-800' : 'text-ink-700')}>
          <Icon name={s.state === 'approved' ? 'checkCircle' : 'clock'} size={16} /><span>{s.who}</span><span>{s.state === 'approved' ? 'said yes' : 'still to answer'}</span>
        </li>
      ))}
    </ol>
  );
}

function What({ item: a }: { item: Approval }) {
  if (a.kind === 'support') return a.items.length > 0 ? <>{a.items.map((i) => `${i.quantity} ${i.name}`).join(', ')}</> : <>{a.reason}</>;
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
  useSocketEvent('support:updated', () => void load());

  const decide = async () => {
    if (!asking) return;
    const { item, approve } = asking;
    setBusy(true);
    try {
      const { done } = await api.post<{ done: boolean }>(`/approvals/${item.kind}/${item.id}`, { approve, note: note.trim() || null });
      toast(item.kind === 'support' ? (approve ? 'Accepted. When it is done, finish it under Requests.' : 'Not accepted. They are told why.') : !approve ? 'Not approved. They are told why.' : done ? 'Approved.' : 'Your approval is saved. The next person still has to approve.', 'success');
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
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title="Approvals" description={user?.roleSlug === 'junior_admin_manager' ? 'Stationery, carry bags, housekeeping materials and everything else that waits for your answer.' : 'Leave, stationery and everything else that waits for your answer. A request nobody answers for a day goes to the next role.'}
        actions={<><Link to="/support-requests" className="btn-secondary min-h-11">Requests</Link>{user?.decidesEmployeeRequests && <Link to="/employee-requests" className="btn-secondary min-h-11">Decided employee requests</Link>}</>} />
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
      {shown?.length === 0 && <div className="card"><EmptyState title="Nothing is waiting for you" description={`New ${user?.roleSlug === 'junior_admin_manager' ? 'stationery' : 'leave, stationery'}, shift changes, resignations and other requests appear here.`} /></div>}
      {shown && shown.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2">
          {shown.map((a) => {
            const days = Math.floor((Date.now() - Date.parse(a.createdAt)) / DAY);
            return (
              <li key={`${a.kind}-${a.id}`} className="card flex flex-col gap-3 p-4">
                <div className="flex items-start gap-3">
                  <Avatar name={a.employeeName} size={40} />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-base font-semibold text-ink-900">{a.employeeName}</p>
                    <p className="break-words text-sm text-ink-600">{a.employeeCode}{a.place ? `, ${a.place}` : ''}</p>
                  </div>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {a.urgent && <Badge tone="danger">Urgent</Badge>}
                    {days >= 1 && <Badge tone={days >= 2 ? 'danger' : 'warning'}>{days === 1 ? 'Waiting 1 day' : `Waiting ${days} days`}</Badge>}
                  </span>
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-base font-medium text-ink-900">{a.title}</p>
                  {a.items.length > 0
                    ? <ul className="text-base text-ink-900">{a.items.map((i) => <li key={i.name}><strong className="font-semibold tabular-nums">{i.quantity}</strong> {i.name}</li>)}</ul>
                    : a.kind !== 'support' && <p className="text-sm text-ink-800"><What item={a} /></p>}
                  {a.reason && <p className="whitespace-pre-line break-words text-sm text-ink-700">{a.reason}</p>}
                  {a.documentFileId && <a className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 underline" href={mediaUrl(`/api/files/${a.documentFileId}`)} target="_blank" rel="noreferrer">Open the attached paper</a>}
                  {a.steps.length > 0 && <Steps steps={a.steps} />}
                  <p className="text-xs text-ink-600">{a.askedBy ? `Asked by ${a.askedBy}, ` : 'Sent '}{formatDateTime(a.createdAt)}{a.sentTo ? `. Nobody answered, so it went to: ${a.sentTo}` : ''}</p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" className="btn-secondary min-h-11" onClick={() => setAsking({ item: a, approve: false })}>{words(a).no}</button>
                  <button type="button" className="btn-primary min-h-11" onClick={() => setAsking({ item: a, approve: true })}>{words(a).yes}</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {asking && (
        <Modal open size="sm" onClose={() => setAsking(null)} title={`${asking.approve ? words(asking.item).yes : words(asking.item).no}: ${asking.item.title}`}>
          <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void decide(); }}>
            <p className="text-sm text-ink-800"><strong className="font-semibold">{asking.item.employeeName}</strong>: <What item={asking.item} /></p>
            {asking.approve && asking.item.resignation && <p className="text-sm text-ink-700">After that day they leave the lists of working people. Their records stay.</p>}
            <Field label={asking.approve ? 'Note (optional)' : 'Why not?'} required={!asking.approve}><input className="input" maxLength={255} required={!asking.approve} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setAsking(null)}>Back</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : asking.approve ? words(asking.item).yes : words(asking.item).no}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
