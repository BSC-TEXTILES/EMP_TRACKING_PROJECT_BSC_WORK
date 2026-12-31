import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errorMessage, fileUrl } from '../lib/api';
import { cx, formatDateTime } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { photoUnderLimit } from '../lib/photo';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Badge, EmptyState, Field, Modal, PageHeader, Skeleton } from '../components/ui';
import { AddFile } from '../components/EmployeeDocuments';
import { Icon } from '../components/icons';
import { USUAL_SIZES } from '../lib/carryBags';

type Kind = 'hr' | 'maintenance' | 'stationery' | 'bags' | 'housekeeping';
type Status = 'open' | 'in_progress' | 'done' | 'declined' | 'cancelled';
interface Request {
  id: number; kind: Kind; subject: string; details: string | null; items: { name: string; quantity: number }[]; urgent: boolean; status: Status;
  storeName: string; unitName: string | null; raisedBy: string; mine: boolean; createdAt: string; sentTo: string | null; canAnswer: boolean; line: { role: string; names: string }[];
  purchase: boolean; people: { id: number; name: string; code: string }[]; photoIds: number[]; problem: string | null; floorName: string | null;
  updates: { status: Status; note: string | null; by: string; at: string }[];
}
interface Unit { id: number; name: string; locationName: string }
interface Stock { id: number; name: string; quantity: number }
interface Form {
  people: { id: number; name: string; code: string; designation: string | null }[]; floors: { id: number; name: string }[]; sections: { id: number; name: string; floorId: number | null; own: boolean }[];
  stationery: Stock[]; housekeeping: Stock[]; bags: Stock[]; place: { floorId: number | null; sectionId: number | null }; problems: { value: string; label: string }[]; maxPhotos: number;
}

const KINDS: { kind: Kind; title: string; to: string; icon: string; subject: string }[] = [
  { kind: 'hr', title: 'HR', to: 'Goes to the HR of your store', icon: 'users', subject: 'What is it about?' },
  { kind: 'maintenance', title: 'Maintenance', to: 'Goes to the maintenance head', icon: 'settings', subject: 'What is broken or needed?' },
  { kind: 'stationery', title: 'Stationery', to: 'Goes to the Junior Admin Manager and HR', icon: 'file', subject: '' },
  { kind: 'bags', title: 'Carry bags', to: 'Goes to the Junior Admin Manager', icon: 'bag', subject: '' },
  { kind: 'housekeeping', title: 'Housekeeping materials', to: 'Goes to the Junior Admin Manager', icon: 'bucket', subject: '' },
];
/** Things that are handed over; the others are questions or repairs. */
const isSupply = (kind: Kind) => kind === 'stationery' || kind === 'bags' || kind === 'housekeeping';
type Listed = 'stationery' | 'housekeeping';
const STATUS: Record<Status, [string, string]> = { open: ['Waiting', 'warning'], in_progress: ['Being worked on', 'info'], done: ['Done', 'success'], declined: ['Not accepted', 'danger'], cancelled: ['Taken back', 'neutral'] };
const USUAL_ITEMS = ['Bill rolls', 'Carry bags', 'Price tags', 'Barcode stickers', 'Pens', 'Markers', 'Registers', 'A4 paper', 'Tape', 'Stapler pins', 'Scissors', 'Measuring tape'];
const USUAL_MATERIALS = ['Phenyl', 'Floor cleaner', 'Toilet cleaner', 'Glass cleaner', 'Hand wash', 'Brooms', 'Mops', 'Dustpans', 'Buckets', 'Dust cloths', 'Garbage bags', 'Tissue paper', 'Gloves', 'Air freshener'];
const SPARE_PARTS = ['Tube light', 'LED bulb', 'Fan', 'Switch', 'Socket', 'AC remote', 'Lock', 'Door handle', 'Mirror', 'Hanger rod', 'Trolley wheel'];
/** Supplies are accepted and handed over; other requests are worked on. */
const statusText = (kind: Kind, s: Status) => (isSupply(kind) && s === 'in_progress' ? 'Accepted' : isSupply(kind) && s === 'done' ? 'Handed over' : STATUS[s][0]);
const isOpen = (r: Request) => r.status === 'open' || r.status === 'in_progress';

/** Requests to HR, the maintenance head and, for stationery, carry bags and housekeeping materials, the Junior Admin Manager of the store. */
export default function SupportRequests() {
  useDocumentTitle('Requests');
  const { user } = useAuth();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  // Carry bags are asked for by the packing supervisor, housekeeping materials by the housekeeping supervisor.
  const mine = KINDS.filter((k) => (k.kind !== 'bags' || user?.packing) && (k.kind !== 'housekeeping' || user?.housekeeping)).sort((a, b) => Number(b.kind === 'bags' || b.kind === 'housekeeping') - Number(a.kind === 'bags' || a.kind === 'housekeeping'));
  const asking = mine.find((k) => k.kind === params.get('ask'))?.kind ?? null;
  const [rows, setRows] = useState<Request[] | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [error, setError] = useState('');
  const [manages, setManages] = useState<Listed[]>([]);
  const [stockOpen, setStockOpen] = useState<Listed | null>(null);
  const [answering, setAnswering] = useState<{ request: Request; status: Exclude<Status, 'open'> } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ requests: Request[]; managesStationery: boolean; managesHousekeeping: boolean }>('/support-requests');
      setRows(r.requests);
      setManages([...(r.managesStationery ? ['stationery' as const] : []), ...(r.managesHousekeeping ? ['housekeeping' as const] : [])]);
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
      <PageHeader title="Requests" description="Ask HR, maintenance or for things you need. A request nobody answers for a day goes to the store manager."
        actions={manages.length > 0 ? <>
          {manages.includes('stationery') && <button type="button" className="btn-secondary" onClick={() => setStockOpen('stationery')}><Icon name="file" size={18} /> Stationery in the store</button>}
          {manages.includes('housekeeping') && <button type="button" className="btn-secondary" onClick={() => setStockOpen('housekeeping')}><Icon name="bucket" size={18} /> Housekeeping materials</button>}
        </> : undefined} />
      <div className={cx('grid gap-2', mine.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
        {mine.map((k) => (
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
                    <span className="text-sm text-ink-600">{r.purchase ? 'Purchase' : KINDS.find((k) => k.kind === r.kind)?.title}{r.problem ? `, ${r.problem}` : ''}</span>
                    <Badge tone={STATUS[r.status][1]}>{statusText(r.kind, r.status)}</Badge>
                    {r.urgent && isOpen(r) && <Badge tone="danger">Urgent</Badge>}
                  </p>
                  {(!isSupply(r.kind) || r.items.length === 0) && <p className="mt-1 break-words text-base font-medium text-ink-900">{r.subject}</p>}
                  {r.items.length > 0 && <ul className="mt-1 text-base text-ink-900">{r.items.map((i) => <li key={i.name}><strong className="font-semibold tabular-nums">{i.quantity}</strong> {i.name}</li>)}</ul>}
                  {r.people.length > 0 && <p className="break-words text-sm text-ink-800"><strong className="font-semibold">Employees:</strong> {r.people.map((p) => `${p.name} (${p.code})`).join(', ')}</p>}
                  {r.details && <p className="whitespace-pre-line break-words text-sm text-ink-800">{r.details}</p>}
                  {r.photoIds.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {r.photoIds.map((id, i) => <a key={id} href={fileUrl(id)} target="_blank" rel="noreferrer" aria-label={`Open photo ${i + 1}`}><img src={fileUrl(id)} alt={`Photo ${i + 1} of ${r.subject}`} loading="lazy" className="h-20 w-20 rounded-lg border border-ink-200 object-cover" /></a>)}
                    </div>
                  )}
                  <p className="mt-1 text-xs text-ink-600">{r.mine ? '' : `${r.raisedBy}, `}{r.unitName ? `${r.unitName}, ` : ''}{r.floorName ? `${r.floorName}, ` : ''}{r.storeName}. {formatDateTime(r.createdAt)}{r.sentTo && isOpen(r) ? `. Nobody answered, so it went to: ${r.sentTo}` : ''}</p>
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
                  <p key={u.at} className="border-l-2 border-ink-200 pl-3 text-sm text-ink-700"><strong className="font-semibold">{statusText(r.kind, u.status)}</strong>, {u.by}, {formatDateTime(u.at)}{u.note ? <span className="block break-words text-ink-900">{u.note}</span> : null}</p>
                ))}
                {r.canAnswer && (
                  <div className="grid grid-cols-2 gap-2 sm:flex">
                    {r.status === 'open' && <button type="button" className="btn-secondary" onClick={() => setAnswering({ request: r, status: 'in_progress' })}><span>{isSupply(r.kind) ? 'Accept' : 'Start work'}</span></button>}
                    <button type="button" className="btn-secondary" onClick={() => setAnswering({ request: r, status: 'declined' })}>Not possible</button>
                    <button type="button" className={cx('btn-primary', r.status === 'open' && 'col-span-2')} onClick={() => setAnswering({ request: r, status: 'done' })}>{isSupply(r.kind) ? 'Handed over' : 'Done'}</button>
                  </div>
                )}
                {r.mine && isOpen(r) && <button type="button" className="btn-ghost -ml-3" onClick={() => setAnswering({ request: r, status: 'cancelled' })}>Take back</button>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {asking && <AskModal kind={asking} units={units} onClose={() => setParams({}, { replace: true })} onSent={() => { toast('Sent. You are told when there is an answer.', 'success'); setParams({}, { replace: true }); void load(); }} />}
      {stockOpen && <StockModal kind={stockOpen} onClose={() => setStockOpen(null)} />}
      {answering && <AnswerModal {...answering} onClose={() => setAnswering(null)} onDone={() => { setAnswering(null); void load(); }} />}
    </div>
  );
}

interface Line { name: string; quantity: string }
const blank: Line = { name: '', quantity: '1' };

/** Things written in words, with a number each. */
function Lines({ lines, onChange, suggestions, required, bags }: { lines: Line[]; onChange: (lines: Line[]) => void; suggestions: string[]; required?: boolean; bags?: boolean }) {
  const change = (i: number, next: Partial<Line>) => onChange(lines.map((x, n) => (n === i ? { ...x, ...next } : x)));
  return (
    <>
      <datalist id="usual-items">{suggestions.map((i) => <option key={i} value={i} />)}</datalist>
      {lines.map((x, i) => (
        <div key={i} className="flex gap-2">
          <input className="input min-w-0 flex-1" list="usual-items" maxLength={80} required={required && i === 0} placeholder={bags ? 'Size' : 'Name of the item'} aria-label={bags ? `Size ${i + 1}` : `Item ${i + 1}`} value={x.name} onChange={(e) => change(i, { name: e.target.value })} />
          <input className={cx('input shrink-0', bags ? 'w-24' : 'w-20')} type="number" inputMode="numeric" min={bags ? 0 : 1} max={99999} required={!bags} placeholder={bags ? '0' : undefined} aria-label={`Number of ${bags ? 'size' : 'item'} ${i + 1}`} value={x.quantity} onChange={(e) => change(i, { quantity: e.target.value })} />
          {(lines.length > 1 || !required) && <button type="button" className="btn-ghost shrink-0 px-2" aria-label={`Remove item ${i + 1}`} onClick={() => onChange(lines.filter((_, n) => n !== i))}><Icon name="close" size={18} /></button>}
        </div>
      ))}
      {lines.length < 30 && <button type="button" className="btn-ghost -ml-2" onClick={() => onChange([...lines, blank])}><Icon name="plus" size={18} /> {bags ? 'Add another size' : lines.length === 0 ? 'Ask to buy something' : 'Add another item'}</button>}
    </>
  );
}

/** The employees the request is about; none chosen means it is not about somebody in particular. */
function PeoplePicker({ people, chosen, onChange }: { people: Form['people']; chosen: number[]; onChange: (ids: number[]) => void }) {
  const [search, setSearch] = useState('');
  const word = search.trim().toLowerCase();
  const shown = people.filter((p) => !word || `${p.name} ${p.code} ${p.designation ?? ''}`.toLowerCase().includes(word));
  const picked = people.filter((p) => chosen.includes(p.id));
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-ink-800">Which employees? (optional)</legend>
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {picked.map((p) => <button key={p.id} type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand-50 px-3 text-sm font-medium text-brand-800" aria-label={`Remove ${p.name}`} onClick={() => onChange(chosen.filter((id) => id !== p.id))}>{p.name} <Icon name="close" size={16} /></button>)}
        </div>
      )}
      {people.length > 6 && <input type="search" className="input" placeholder="Search by name or ID" aria-label="Search employees" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />}
      <ul className="max-h-60 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
        {shown.map((p) => (
          <li key={p.id}>
            <label className="flex min-h-12 items-center gap-3 px-3 py-1.5">
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-700" checked={chosen.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...chosen, p.id] : chosen.filter((id) => id !== p.id))} />
              <span className="min-w-0"><span className="block break-words text-sm font-medium text-ink-900">{p.name}</span><span className="block text-xs text-ink-600">{[p.code, p.designation].filter(Boolean).join(', ')}</span></span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="px-3 py-3 text-sm text-ink-600">Nobody found.</li>}
      </ul>
    </fieldset>
  );
}

function AskModal({ kind, units, onClose, onSent }: { kind: Kind; units: Unit[]; onClose: () => void; onSent: () => void }) {
  const about = KINDS.find((k) => k.kind === kind)!;
  const [unitId, setUnitId] = useState(() => sessionStorage.getItem('my_section_unit') ?? '');
  const unit = units.find((u) => String(u.id) === unitId) ?? units[0] ?? null;
  const [form, setForm] = useState<Form | null>(null);
  const [subject, setSubject] = useState('');
  const [details, setDetails] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [lines, setLines] = useState<Line[]>([blank]);
  const [people, setPeople] = useState<number[]>([]);
  const [taken, setTaken] = useState<Record<number, string>>({});
  const [floorId, setFloorId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [problem, setProblem] = useState('');
  const [photos, setPhotos] = useState<{ id: number; name: string }[]>([]);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const unitKey = unit?.id ?? null;
  useEffect(() => {
    let current = true;
    setForm(null);
    api.get<Form>(`/support-requests/form${unitKey ? `?unitId=${unitKey}` : ''}`).then((f) => {
      if (!current) return;
      setForm(f);
      setPeople([]);
      setTaken({});
      setFloorId(String(f.place.floorId ?? ''));
      setSectionId(String(f.place.sectionId ?? ''));
      // With a list to choose from, writing something down means it has to be bought.
      setLines(kind === 'bags' && f.bags.length === 0 ? USUAL_SIZES.map((name) => ({ name, quantity: '' })) : isSupply(kind) && stockOf(kind, f).length > 0 ? [] : [blank]);
    }).catch((err) => { if (current) setError(errorMessage(err)); });
    return () => { current = false; };
  }, [unitKey, kind]);

  // Own sections first; after a floor is chosen only the sections of that floor.
  const sections = useMemo(() => (form?.sections ?? []).filter((s) => !floorId || !s.floorId || String(s.floorId) === floorId).sort((a, b) => Number(b.own) - Number(a.own)), [form, floorId]);
  const stock = form ? stockOf(kind, form) : [];
  const hasList = stock.length > 0;
  const wanted = stock.filter((i) => Number(taken[i.id]) > 0);

  const addPhotos = async (files: File[]) => {
    setSending(true);
    setError('');
    try {
      for (const file of files.slice(0, (form?.maxPhotos ?? 3) - photos.length)) {
        const saved = await api.upload<{ id: number; name: string }>(await photoUnderLimit(file));
        setPhotos((list) => [...list, { id: saved.id, name: saved.name }]);
      }
    } catch (err) {
      setError(`The photo was not sent. ${errorMessage(err)}`);
    } finally {
      setSending(false);
    }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const written = lines.filter((i) => i.name.trim() && (kind !== 'bags' || Number(i.quantity) > 0)).map((i) => ({ name: i.name.trim(), quantity: Number(i.quantity) || 1 }));
    if (isSupply(kind) && wanted.length + written.length === 0) { setError(kind === 'bags' ? 'Write how many bags you need of at least one size.' : 'Choose or write at least one thing you need.'); return; }
    setBusy(true);
    setError('');
    try {
      await api.post('/support-requests', {
        kind, unitId: unitKey, details: details.trim() || null, urgent,
        ...(kind === 'hr' ? { subject: subject.trim(), employeeIds: people } : {}),
        ...(kind === 'maintenance' ? { subject: subject.trim(), items: written, floorId: Number(floorId) || null, sectionId: Number(sectionId) || null, problem: problem || null, photoIds: photos.map((p) => p.id) } : {}),
        ...(isSupply(kind) ? { items: [...wanted.map((i) => ({ itemId: i.id, quantity: Number(taken[i.id]) })), ...written] } : {}),
      });
      onSent();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title={kind === 'bags' ? 'Ask for carry bags' : kind === 'housekeeping' ? 'Ask for housekeeping materials' : kind === 'stationery' ? 'Ask for stationery' : kind === 'hr' ? 'Ask HR' : 'Ask maintenance'} description={`${about.to}.`}>
      <form className="touch space-y-4" onSubmit={(e) => void send(e)}>
        {units.length > 1 && <Field label="For"><select className="input" value={unit?.id ?? ''} onChange={(e) => setUnitId(e.target.value)}>{units.map((u) => <option key={u.id} value={u.id}>{u.name}, {u.locationName}</option>)}</select></Field>}
        {!form && !error && <Skeleton lines={5} />}

        {form && kind === 'hr' && form.people.length > 0 && <PeoplePicker people={form.people} chosen={people} onChange={setPeople} />}

        {form && kind === 'maintenance' && (
          <>
            <Field label="What kind of problem?" required><select className="input" required value={problem} onChange={(e) => setProblem(e.target.value)}><option value="">Choose</option>{form.problems.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select></Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {form.floors.length > 0 && <Field label="Floor" required><select className="input" required value={floorId} onChange={(e) => { setFloorId(e.target.value); const s = form.sections.find((x) => String(x.id) === sectionId); if (s?.floorId && String(s.floorId) !== e.target.value) setSectionId(''); }}><option value="">Choose</option>{form.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field>}
              {form.sections.length > 0 && <Field label="Section"><select className="input" value={sectionId} onChange={(e) => setSectionId(e.target.value)}><option value="">Whole floor or shared place</option>{sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
            </div>
          </>
        )}

        {form && !isSupply(kind) && <Field label={about.subject} required><input className="input" required minLength={3} maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>}

        {form && kind === 'maintenance' && (
          <div>
            <p className="text-sm font-medium text-ink-800">Photo (optional)</p>
            {photos.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-2">
                {photos.map((p, i) => (
                  <li key={p.id} className="relative">
                    <img src={fileUrl(p.id)} alt={`Photo ${i + 1}`} className="h-24 w-24 rounded-lg border border-ink-200 object-cover" />
                    <button type="button" className="absolute right-0 top-0 flex h-11 w-11 items-start justify-end p-1" aria-label={`Remove photo ${i + 1}`} onClick={() => setPhotos((list) => list.filter((x) => x.id !== p.id))}><span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-ink-900 shadow"><Icon name="close" size={14} /></span></button>
                  </li>
                ))}
              </ul>
            )}
            {photos.length < form.maxPhotos && <AddFile label="Choose a photo" name="the problem" photoOnly busy={sending} disabled={sending || busy} onFiles={(files) => void addPhotos(files)} />}
          </div>
        )}

        {form && hasList && (
          <fieldset>
            <legend className="mb-1 text-sm font-medium text-ink-800">{kind === 'bags' ? 'How many of each size?' : 'What do you need?'}</legend>
            <ul className="max-h-72 divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
              {stock.map((i) => (
                <li key={i.id} className="flex min-h-14 items-center gap-3 px-3 py-1.5">
                  <span className="min-w-0 flex-1"><span className="block break-words text-sm font-medium text-ink-900">{i.name}</span><span className={cx('block text-xs', i.quantity === 0 ? 'font-medium text-red-700' : 'text-ink-600')}>{kind === 'bags' ? `${i.quantity} in hand` : i.quantity === 0 ? 'None left' : `${i.quantity} left`}</span></span>
                  {i.quantity > 0 || kind === 'bags'
                    ? <input className="input w-24 shrink-0" type="number" inputMode="numeric" min={0} max={kind === 'bags' ? 99999 : i.quantity} placeholder="0" aria-label={`How many ${i.name}`} value={taken[i.id] ?? ''} onChange={(e) => setTaken((t) => ({ ...t, [i.id]: e.target.value }))} />
                    : <button type="button" className="btn-secondary shrink-0" disabled={lines.some((l) => l.name === i.name)} onClick={() => setLines((list) => [...list, { name: i.name, quantity: '1' }])}>Ask to buy</button>}
                </li>
              ))}
            </ul>
          </fieldset>
        )}
        {form && kind !== 'hr' && (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-ink-800">{kind === 'maintenance' ? 'Items needed (optional)' : kind === 'bags' ? (hasList ? 'A size that is not in the list?' : 'How many of each size?') : hasList ? 'Not in the list, or not enough?' : 'What do you need?'}</legend>
            {hasList && lines.length > 0 && kind !== 'bags' && <p className="text-sm text-ink-600">{kind === 'housekeeping' ? 'These go as a purchase request to the Junior Admin Manager.' : 'These go as a purchase request to the Junior Admin Manager and the store manager.'}</p>}
            <Lines lines={lines} onChange={setLines} suggestions={kind === 'maintenance' ? SPARE_PARTS : hasList ? [] : kind === 'bags' ? USUAL_SIZES : kind === 'housekeeping' ? USUAL_MATERIALS : USUAL_ITEMS} required={isSupply(kind) && !hasList} bags={kind === 'bags'} />
          </fieldset>
        )}

        {form && <Field label="More information (optional)"><textarea className="input min-h-24" maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>}
        {form && <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-ink-800"><input type="checkbox" className="h-5 w-5 accent-brand-700" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> <span>This is urgent</span></label>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || sending || !form}>{busy ? 'Sending…' : 'Send request'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** The list a request of this kind is chosen from. */
const stockOf = (kind: Kind, form: Form): Stock[] => (kind === 'stationery' || kind === 'housekeeping' || kind === 'bags' ? form[kind] : []);

interface StoreStock { stores: { id: number; name: string }[]; locationId: number; items: Stock[] }

/** What the store has, kept by the Junior Admin Manager. Heads choose from this list. */
function StockModal({ kind, onClose }: { kind: Listed; onClose: () => void }) {
  const usual = kind === 'housekeeping' ? USUAL_MATERIALS : USUAL_ITEMS;
  const [stock, setStock] = useState<StoreStock | null>(null);
  const [numbers, setNumbers] = useState<Record<number, string>>({});
  const [fresh, setFresh] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (work: () => Promise<StoreStock>) => {
    setBusy(true);
    setError('');
    try { setStock(await work()); setNumbers({}); return true; } catch (err) { setError(errorMessage(err)); return false; } finally { setBusy(false); }
  }, []);
  useEffect(() => { void run(() => api.get<StoreStock>(`/support-requests/stationery?kind=${kind}`)); }, [run, kind]);
  const changed = (stock?.items ?? []).filter((i) => numbers[i.id] !== undefined && numbers[i.id] !== '' && Number(numbers[i.id]) !== i.quantity);
  const toAdd = fresh.filter((l) => l.name.trim() && l.quantity !== '');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!stock) return;
    const saved = await run(async () => {
      let next = stock;
      for (const i of changed) next = await api.patch<StoreStock>(`/support-requests/stationery/${i.id}`, { quantity: Number(numbers[i.id]) });
      if (toAdd.length > 0) next = await api.post<StoreStock>('/support-requests/stationery', { kind, locationId: stock.locationId, items: toAdd.map((l) => ({ name: l.name.trim(), quantity: Number(l.quantity) })) });
      return next;
    });
    if (saved) setFresh([]);
  };
  const line = (i: number, next: Partial<Line>) => setFresh((list) => list.map((x, n) => (n === i ? { ...x, ...next } : x)));
  return (
    <Modal open size="sm" onClose={onClose} title={kind === 'housekeeping' ? 'Housekeeping materials in the store' : 'Stationery in the store'} description={`${kind === 'housekeeping' ? 'The housekeeping supervisor chooses' : 'Heads choose'} from this list. When you press Handed over on a request, the numbers go down by themselves.`}>
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        {!stock && !error && <Skeleton lines={5} />}
        {stock && stock.stores.length > 1 && <Field label="Store"><select className="input" value={stock.locationId} disabled={busy} onChange={(e) => { const id = e.target.value; setFresh([]); void run(() => api.get<StoreStock>(`/support-requests/stationery?kind=${kind}&locationId=${id}`)); }}>{stock.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
        {stock && stock.items.length === 0 && fresh.length === 0 && <p className="text-sm text-ink-700">The list is empty. {kind === 'housekeeping' ? 'Until you add something, the housekeeping supervisor writes what is needed in their own words.' : 'Until you add something, heads write what they need in their own words.'}</p>}
        {stock && stock.items.length > 0 && (
          <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
            {stock.items.map((i) => (
              <li key={i.id} className="flex min-h-14 items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 break-words text-sm font-medium text-ink-900">{i.name}</span>
                <input className="input w-24 shrink-0" type="number" inputMode="numeric" min={0} max={99999} aria-label={`Number of ${i.name}`} value={numbers[i.id] ?? String(i.quantity)} onChange={(e) => setNumbers((n) => ({ ...n, [i.id]: e.target.value }))} />
                <button type="button" className="btn-ghost shrink-0 px-2" disabled={busy} aria-label={`Take ${i.name} off the list`} onClick={() => void run(() => api.patch<StoreStock>(`/support-requests/stationery/${i.id}`, { active: false }))}><Icon name="close" size={18} /></button>
              </li>
            ))}
          </ul>
        )}
        {fresh.map((x, i) => (
          <div key={i} className="flex gap-2">
            <input className="input min-w-0 flex-1" minLength={2} maxLength={80} placeholder="Name of the item" aria-label={`New item ${i + 1}`} value={x.name} onChange={(e) => line(i, { name: e.target.value })} />
            <input className="input w-24 shrink-0" type="number" inputMode="numeric" min={0} max={99999} placeholder="Number" aria-label={`Number of new item ${i + 1}`} value={x.quantity} onChange={(e) => line(i, { quantity: e.target.value })} />
          </div>
        ))}
        {stock && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost -ml-2" onClick={() => setFresh((list) => [...list, { name: '', quantity: '' }])}><Icon name="plus" size={18} /> Add an item</button>
            {stock.items.length === 0 && fresh.length === 0 && <button type="button" className="btn-secondary" onClick={() => setFresh(usual.map((name) => ({ name, quantity: '' })))}>Start with the usual items</button>}
          </div>
        )}
        {fresh.length > 0 && <p className="text-sm text-ink-600">Lines without a number are not saved.</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          <button type="submit" className="btn-primary" disabled={busy || changed.length + toAdd.length === 0}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

const ASK: Record<Exclude<Status, 'open'>, [string, string]> = { in_progress: ['Start work on this?', 'Start work'], done: ['Is this done?', 'Yes, done'], declined: ['Not possible?', 'Send answer'], cancelled: ['Take this request back?', 'Take back'] };

const ASK_SUPPLY: Partial<typeof ASK> = { in_progress: ['Accept this request?', 'Accept'], done: ['Did you hand this over?', 'Yes, handed over'] };

function AnswerModal({ request, status, onClose, onDone }: { request: Request; status: Exclude<Status, 'open'>; onClose: () => void; onDone: () => void }) {
  const [title, button] = (isSupply(request.kind) && ASK_SUPPLY[status]) || ASK[status];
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
    <Modal open size="sm" onClose={onClose} title={title} description={request.subject}>
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        {status !== 'cancelled' && <Field label={status === 'declined' ? 'Why not?' : 'Note (optional)'} required={status === 'declined'}><input className="input" maxLength={500} required={status === 'declined'} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Back</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : button}</button>
        </div>
      </form>
    </Modal>
  );
}
