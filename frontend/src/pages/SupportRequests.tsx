import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { cx, formatDateTime } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Badge, EmptyState, Field, Modal, PageHeader, Skeleton } from '../components/ui';
import { Icon } from '../components/icons';

type Kind = 'hr' | 'maintenance' | 'stationery';
type Status = 'open' | 'in_progress' | 'done' | 'declined' | 'cancelled';
interface Request {
  id: number; kind: Kind; subject: string; details: string | null; items: { name: string; quantity: number }[]; urgent: boolean; status: Status;
  storeName: string; unitName: string | null; raisedBy: string; mine: boolean; createdAt: string; sentTo: string | null; canAnswer: boolean; line: { role: string; names: string }[];
  updates: { status: Status; note: string | null; by: string; at: string }[];
}
interface Unit { id: number; name: string; locationName: string }

const KINDS: { kind: Kind; title: string; to: string; icon: string; subject: string }[] = [
  { kind: 'hr', title: 'HR', to: 'Goes to the HR of your store', icon: 'users', subject: 'What is it about?' },
  { kind: 'maintenance', title: 'Maintenance', to: 'Goes to the maintenance head', icon: 'settings', subject: 'What is broken or needed?' },
  { kind: 'stationery', title: 'Stationery', to: 'Goes to the Junior Admin Manager', icon: 'file', subject: '' },
];
const STATUS: Record<Status, [string, string]> = { open: ['Waiting', 'warning'], in_progress: ['Being worked on', 'info'], done: ['Done', 'success'], declined: ['Not accepted', 'danger'], cancelled: ['Taken back', 'neutral'] };
const USUAL_ITEMS = ['Bill rolls', 'Carry bags', 'Price tags', 'Barcode stickers', 'Pens', 'Markers', 'Registers', 'A4 paper', 'Tape', 'Stapler pins', 'Scissors', 'Measuring tape'];
const SPARE_PARTS = ['Tube light', 'LED bulb', 'Fan', 'Switch', 'Socket', 'AC remote', 'Lock', 'Door handle', 'Mirror', 'Hanger rod', 'Trolley wheel'];
const isOpen = (r: Request) => r.status === 'open' || r.status === 'in_progress';

/** Requests to HR, the maintenance head and, for stationery, the Junior Admin Manager of the store. */
export default function SupportRequests() {
  useDocumentTitle('Requests');
  const { user } = useAuth();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const asking = KINDS.find((k) => k.kind === params.get('ask'))?.kind ?? null;
  const [rows, setRows] = useState<Request[] | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [error, setError] = useState('');
  const [answering, setAnswering] = useState<{ request: Request; status: Exclude<Status, 'open'> } | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await api.get<{ requests: Request[] }>('/support-requests')).requests);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (user?.isSectionHead) api.get<{ units: Unit[] }>('/store-org/my-section').then((r) => setUnits(r.units)).catch(() => {}); }, [user?.isSectionHead]);
  useSocketEvent('support:updated', () => void load());

  const lists = !rows ? [] : [
    { title: 'For you to answer', rows: rows.filter((r) => !r.mine && isOpen(r)) },
    { title: 'You asked for', rows: rows.filter((r) => r.mine && isOpen(r)) },
    { title: 'Finished', rows: rows.filter((r) => !isOpen(r)) },
  ].filter((l) => l.rows.length > 0);

  return (
    <div className="touch mx-auto max-w-3xl space-y-4">
      <PageHeader title="Requests" description="Ask HR, maintenance or for stationery. A request nobody answers for a day goes to the store manager." />
      <div className="grid gap-2 sm:grid-cols-3">
        {KINDS.map((k) => (
          <button key={k.kind} type="button" onClick={() => setParams({ ask: k.kind })} className="card row-tap flex min-h-16 items-center gap-3 px-4 py-3 text-left">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700"><Icon name={k.icon} size={20} /></span>
            <span className="min-w-0"><span className="block text-base font-semibold text-ink-900">{k.title}</span><span className="block text-sm text-ink-600">{k.to}</span></span>
          </button>
        ))}
      </div>
      {error && !rows && <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary" onClick={() => void load()}>Try again</button></div>}
      {!rows && !error && <div className="card p-4"><Skeleton lines={6} /></div>}
      {rows && lists.length === 0 && <div className="card"><EmptyState title="No requests yet" description="Choose above what you need." /></div>}
      {lists.map((l) => (
        <section key={l.title}>
          <h2 className="mb-2 text-base font-semibold text-ink-900">{l.title}</h2>
          <ul className="card divide-y divide-ink-100">
            {l.rows.map((r) => (
              <li key={r.id} className="space-y-2 px-4 py-3.5">
                <div>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm text-ink-600">{KINDS.find((k) => k.kind === r.kind)?.title}</span>
                    <Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge>
                    {r.urgent && isOpen(r) && <Badge tone="danger">Urgent</Badge>}
                  </p>
                  {(r.kind !== 'stationery' || r.items.length === 0) && <p className="mt-1 break-words text-base font-medium text-ink-900">{r.subject}</p>}
                  {r.items.length > 0 && <ul className="mt-1 text-base text-ink-900">{r.items.map((i) => <li key={i.name}><strong className="font-semibold tabular-nums">{i.quantity}</strong> {i.name}</li>)}</ul>}
                  {r.details && <p className="whitespace-pre-line break-words text-sm text-ink-800">{r.details}</p>}
                  <p className="mt-1 text-xs text-ink-600">{r.mine ? '' : `${r.raisedBy}, `}{r.unitName ? `${r.unitName}, ` : ''}{r.storeName}. {formatDateTime(r.createdAt)}{r.sentTo && isOpen(r) ? `. Nobody answered, so it went to: ${r.sentTo}` : ''}</p>
                </div>
                {isOpen(r) && r.line.length > 0 && (
                  <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-600" aria-label="Who answers">
                    {r.line.map((step, i) => {
                      const now = step.role === (r.sentTo ?? r.line[0].role);
                      return <li key={step.role} className="flex items-center gap-1.5">{i > 0 && <Icon name="chevronRight" size={12} />}<span className={now ? 'rounded bg-brand-50 px-1.5 py-0.5 font-semibold text-brand-800' : ''} title={step.names}>{step.role}{now ? `: ${step.names}` : ''}</span></li>;
                    })}
                  </ol>
                )}
                {r.updates.map((u) => (
                  <p key={u.at} className="border-l-2 border-ink-200 pl-3 text-sm text-ink-700"><strong className="font-semibold">{STATUS[u.status][0]}</strong>, {u.by}, {formatDateTime(u.at)}{u.note ? <span className="block break-words text-ink-900">{u.note}</span> : null}</p>
                ))}
                {r.canAnswer && (
                  <div className="grid grid-cols-2 gap-2 sm:flex">
                    {r.status === 'open' && <button type="button" className="btn-secondary" onClick={() => setAnswering({ request: r, status: 'in_progress' })}>Start work</button>}
                    <button type="button" className="btn-secondary" onClick={() => setAnswering({ request: r, status: 'declined' })}>Not possible</button>
                    <button type="button" className={cx('btn-primary', r.status === 'open' && 'col-span-2')} onClick={() => setAnswering({ request: r, status: 'done' })}>Done</button>
                  </div>
                )}
                {r.mine && isOpen(r) && <button type="button" className="btn-ghost -ml-3" onClick={() => setAnswering({ request: r, status: 'cancelled' })}>Take back</button>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {asking && <AskModal kind={asking} units={units} onClose={() => setParams({}, { replace: true })} onSent={() => { toast('Sent. You are told when there is an answer.', 'success'); setParams({}, { replace: true }); void load(); }} />}
      {answering && <AnswerModal {...answering} onClose={() => setAnswering(null)} onDone={() => { setAnswering(null); void load(); }} />}
    </div>
  );
}

function AskModal({ kind, units, onClose, onSent }: { kind: Kind; units: Unit[]; onClose: () => void; onSent: () => void }) {
  const about = KINDS.find((k) => k.kind === kind)!;
  const [unitId, setUnitId] = useState('');
  const [subject, setSubject] = useState('');
  const [details, setDetails] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [items, setItems] = useState([{ name: '', quantity: '1' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const item = (i: number, next: Partial<(typeof items)[number]>) => setItems((list) => list.map((x, n) => (n === i ? { ...x, ...next } : x)));
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/support-requests', {
        kind, unitId: Number(unitId || units[0]?.id) || null, details: details.trim() || null, urgent,
        ...(kind !== 'hr' ? { items: items.filter((i) => i.name.trim()).map((i) => ({ name: i.name.trim(), quantity: Number(i.quantity) || 1 })) } : {}),
        ...(kind !== 'stationery' ? { subject: subject.trim() } : {}),
      });
      onSent();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title={kind === 'stationery' ? 'Ask for stationery' : kind === 'hr' ? 'Ask HR' : 'Ask maintenance'} description={`${about.to}.`}>
      <form className="touch space-y-4" onSubmit={(e) => void send(e)}>
        {units.length > 1 && <Field label="For"><select className="input" value={unitId} onChange={(e) => setUnitId(e.target.value)}>{units.map((u) => <option key={u.id} value={u.id}>{u.name}, {u.locationName}</option>)}</select></Field>}
        {kind !== 'stationery' && <Field label={about.subject} required><input className="input" required minLength={3} maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>}
        {kind !== 'hr' && (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-ink-800">{kind === 'stationery' ? 'What do you need?' : 'Items needed (optional)'}</legend>
            <datalist id="stationery-items">{(kind === 'stationery' ? USUAL_ITEMS : SPARE_PARTS).map((i) => <option key={i} value={i} />)}</datalist>
            {items.map((x, i) => (
              <div key={i} className="flex gap-2">
                <input className="input min-w-0 flex-1" list="stationery-items" maxLength={80} required={i === 0 && kind === 'stationery'} placeholder="Name of the item" aria-label={`Item ${i + 1}`} value={x.name} onChange={(e) => item(i, { name: e.target.value })} />
                <input className="input w-20 shrink-0" type="number" inputMode="numeric" min={1} max={9999} required aria-label={`Number of item ${i + 1}`} value={x.quantity} onChange={(e) => item(i, { quantity: e.target.value })} />
                {items.length > 1 && <button type="button" className="btn-ghost shrink-0 px-2" aria-label={`Remove item ${i + 1}`} onClick={() => setItems((list) => list.filter((_, n) => n !== i))}><Icon name="close" size={18} /></button>}
              </div>
            ))}
            {items.length < 30 && <button type="button" className="btn-ghost -ml-2" onClick={() => setItems((list) => [...list, { name: '', quantity: '1' }])}><Icon name="plus" size={18} /> Add another item</button>}
          </fieldset>
        )}
        <Field label="More information (optional)"><textarea className="input min-h-24" maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>
        <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-ink-800"><input type="checkbox" className="h-5 w-5 accent-brand-700" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> <span>This is urgent</span></label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
        </div>
      </form>
    </Modal>
  );
}

const ASK: Record<Exclude<Status, 'open'>, [string, string]> = { in_progress: ['Start work on this?', 'Start work'], done: ['Is this done?', 'Yes, done'], declined: ['Not possible?', 'Send answer'], cancelled: ['Take this request back?', 'Take back'] };

function AnswerModal({ request, status, onClose, onDone }: { request: Request; status: Exclude<Status, 'open'>; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`/support-requests/${request.id}`, { status, note: note.trim() || null });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title={ASK[status][0]} description={request.subject}>
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        {status !== 'cancelled' && <Field label={status === 'declined' ? 'Why not?' : 'Note (optional)'} required={status === 'declined'}><input className="input" maxLength={500} required={status === 'declined'} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Back</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : ASK[status][1]}</button>
        </div>
      </form>
    </Modal>
  );
}
