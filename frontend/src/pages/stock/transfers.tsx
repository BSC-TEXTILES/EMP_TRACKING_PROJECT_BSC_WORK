import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage } from '../../lib/api';
import { cx, formatDateTime } from '../../lib/format';
import { Badge, Field, Modal } from '../../components/ui';

/** Parcels sent from one store or department to another: shared by Dept. Stock and My Section. */

export type TransferStatus = 'in_transit' | 'received' | 'received_with_difference' | 'cancelled';
export interface Place { locationId: number; locationName: string; departmentId: number; departmentName: string; sectionId: number | null; sectionName: string | null }
export interface Transfer {
  id: number; transferNo: string; from: Place; to: Place; parcelsSent: number; piecesSent: number; unit: string; invoiceNo: string | null; lrNumber: string | null; remarks: string | null;
  status: TransferStatus; isLate: boolean; sentByName: string; sentAt: string;
  parcelsReceived: number | null; piecesReceived: number | null; piecesDamaged: number | null; piecesMissing: number | null;
  receivedByName: string | null; receivedAt: string | null; differenceNote: string | null;
  cancelledByName: string | null; cancelledAt: string | null; cancelReason: string | null;
  canReceive: boolean; mustChooseSection: boolean; canCancel: boolean;
}
export interface Destinations {
  stores: { id: number; name: string }[];
  departments: { id: number; name: string; storeId: number }[];
  sections: { id: number; name: string; departmentId: number }[];
}
export interface Origin { locationId: number; departmentId: number; sectionId: number | null }

export const STATUS_LABEL: Record<TransferStatus, string> = { in_transit: 'On the way', received: 'Received', received_with_difference: 'Received, with a difference', cancelled: 'Cancelled' };
const TONE: Record<TransferStatus, string> = { in_transit: 'warning', received: 'success', received_with_difference: 'danger', cancelled: 'neutral' };

export const count = (n: number) => n.toLocaleString('en-IN');
export const parcelText = (n: number) => `${count(n)} parcel${n === 1 ? '' : 's'}`;
export const pieceText = (n: number, unit = 'pcs') => `${count(n)} ${unit === 'pcs' ? (n === 1 ? 'piece' : 'pieces') : unit}`;
export const placeText = (p: Place) => [p.locationName, p.departmentName, p.sectionName].filter(Boolean).join(', ');

export function TransferBadge({ transfer }: { transfer: Transfer }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={TONE[transfer.status]}>{STATUS_LABEL[transfer.status]}</Badge>
      {transfer.isLate && <Badge tone="danger">Late</Badge>}
    </span>
  );
}

/** What arrived, once it has. */
export function resultText(t: Transfer): string | null {
  if (t.status === 'cancelled') return `Cancelled by ${t.cancelledByName ?? 'someone'}: ${t.cancelReason ?? ''}`;
  if (t.piecesReceived === null) return null;
  const bad = [t.piecesDamaged ? `${count(t.piecesDamaged)} damaged` : '', t.piecesMissing ? `${count(t.piecesMissing)} missing` : ''].filter(Boolean).join(', ');
  return `${pieceText(t.piecesReceived, t.unit)} good${bad ? `, ${bad}` : ''}${t.differenceNote ? `. ${t.differenceNote}` : ''}`;
}

export function TransferCard({ transfer: t, side, children }: { transfer: Transfer; side: 'in' | 'out' | 'both'; children?: ReactNode }) {
  const result = resultText(t);
  return (
    <li className="space-y-2 px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {side !== 'out' && <p className="text-sm text-ink-800 [overflow-wrap:anywhere]">From <span className="font-medium text-ink-900">{placeText(t.from)}</span></p>}
          {side !== 'in' && <p className="text-sm text-ink-800 [overflow-wrap:anywhere]">To <span className="font-medium text-ink-900">{placeText(t.to)}</span></p>}
        </div>
        <div className="shrink-0 text-right tabular-nums">
          <p className="text-base font-semibold text-ink-900">{pieceText(t.piecesSent, t.unit)}</p>
          {t.parcelsSent > 0 && <p className="text-sm text-ink-600">{parcelText(t.parcelsSent)}</p>}
        </div>
      </div>
      {t.invoiceNo && <p className="text-sm text-ink-800 [overflow-wrap:anywhere]">Invoice <span className="font-medium text-ink-900">{t.invoiceNo}</span></p>}
      {side !== 'in' && <TransferBadge transfer={t} />}
      {side === 'in' && t.isLate && <Badge tone="danger">Late</Badge>}
      {result && <p className="text-sm text-ink-700 [overflow-wrap:anywhere]">{result}</p>}
      <p className="text-xs text-ink-500 [overflow-wrap:anywhere]">{t.transferNo} · Sent {formatDateTime(t.sentAt)} by {t.sentByName}{t.lrNumber ? ` · LR ${t.lrNumber}` : ''}</p>
      {children}
    </li>
  );
}

const big = 'input h-11 text-base';
const digits = (value: string) => (value.trim() === '' ? NaN : Number(value));

/** "Send to" for the outward form. The parent keeps the free-text fields for goods leaving the business. */
export function SendForm({ origin, unit, notToday, onCancel, onSent, outside }: {
  origin: Origin | null; unit: string; notToday: boolean; onCancel: () => void; onSent: (message: string) => void; outside: ReactNode;
}) {
  const [target, setTarget] = useState<'transfer' | 'outside'>('transfer');
  const [options, setOptions] = useState<Destinations | null>(null);
  const [to, setTo] = useState({ store: '', department: '', section: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Destinations>('/department-stock/transfers/destinations').then(setOptions).catch((e) => setError(errorMessage(e)));
  }, []);

  const store = Number(to.store);
  const department = Number(to.department);
  const sections = (options?.sections ?? []).filter((s) => s.departmentId === department);
  const samePlace = Boolean(origin && store === origin.locationId && department === origin.departmentId && (Number(to.section) || null) === origin.sectionId);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!origin) { setError('Choose the store and department that is sending.'); return; }
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const res = await api.post<{ transferNo: string }>('/department-stock/transfers', {
        from: origin,
        to: { locationId: store, departmentId: department, sectionId: Number(to.section) || null },
        invoiceNo: String(f.get('invoiceNo') ?? '').trim(), parcels: Number(f.get('parcels') || 0), pieces: Number(f.get('pieces')), unit,
        lrNumber: String(f.get('lrNumber') ?? '').trim() || null, remarks: String(f.get('remarks') ?? '').trim() || null,
      });
      onSent(`Sent. Transfer number ${res.transferNo}.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="label">Send to</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {([['transfer', 'Another store or department'], ['outside', 'Outside (supplier return, other)']] as const).map(([value, label]) => (
            <label key={value} className={cx('flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm', target === value ? 'border-brand-600 bg-brand-50 font-medium text-brand-900' : 'border-ink-300 text-ink-700')}>
              <input type="radio" name="sendTarget" className="h-4 w-4 shrink-0" checked={target === value} onChange={() => { setTarget(value); setError(''); }} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {target === 'outside' ? outside : (
        <form onSubmit={submit} className="space-y-4">
          {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {notToday && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">Parcels are always recorded on today's date.</p>}
          <Field label="To store" required>
            <select className={big} required disabled={!options} value={to.store} onChange={(e) => setTo({ store: e.target.value, department: '', section: '' })}>
              <option value="">{options ? 'Choose a store' : 'Loading…'}</option>
              {options?.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="To department" required hint={store && options && !options.departments.some((d) => d.storeId === store) ? 'This store has no departments yet.' : undefined}>
            <select className={big} required disabled={!store} value={to.department} onChange={(e) => setTo((t) => ({ ...t, department: e.target.value, section: '' }))}>
              <option value="">{store ? 'Choose a department' : 'Choose a store first'}</option>
              {options?.departments.filter((d) => d.storeId === store).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          {sections.length > 0 && (
            <Field label="To section" hint="Leave empty if any section of the department can receive." error={samePlace ? 'This is the place it is being sent from.' : undefined}>
              <select className={big} value={to.section} onChange={(e) => setTo((t) => ({ ...t, section: e.target.value }))}>
                <option value="">Any section</option>
                {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
          )}
          {samePlace && sections.length === 0 && <p role="alert" className="text-sm text-red-700">This is the place it is being sent from.</p>}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Invoice number" required><input name="invoiceNo" className={big} minLength={2} maxLength={80} required autoCapitalize="characters" autoComplete="off" /></Field>
            <Field label="Pieces" required><input name="pieces" className={big} type="number" inputMode="decimal" min="0.01" step="0.01" required /></Field>
          </div>
          <Field label="Number of parcels" hint="Only if you counted them"><input name="parcels" className={big} type="number" inputMode="numeric" min="0" step="1" /></Field>
          <Field label="LR or vehicle number"><input name="lrNumber" className={big} maxLength={80} autoCapitalize="characters" /></Field>
          <Field label="Remarks"><input name="remarks" className={big} maxLength={500} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-secondary min-h-12 text-base" onClick={onCancel}>Cancel</button>
            <button type="submit" className="btn-primary min-h-12 text-base" disabled={busy || !options || samePlace}>{busy ? 'Sending…' : 'Send'}</button>
          </div>
        </form>
      )}
    </div>
  );
}

export function ReceiveModal({ transfer: t, intoSectionId, sections = [], onClose, onDone }: {
  transfer: Transfer; intoSectionId?: number | null; sections?: { id: number; name: string }[]; onClose: () => void; onDone: (message: string) => void;
}) {
  const [parcels, setParcels] = useState(String(t.parcelsSent));
  const [good, setGood] = useState(String(t.piecesSent));
  const [damaged, setDamaged] = useState('0');
  const [section, setSection] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [p, g, d] = [digits(parcels), digits(good), damaged.trim() === '' ? 0 : Number(damaged)];
  const missing = Math.round((t.piecesSent - g - d) * 100) / 100;
  const tooMany = missing < 0;
  const needsNote = d > 0 || missing > 0;
  const chooseSection = t.to.sectionId === null && !intoSectionId && sections.length > 0;
  const ready = [p, g, d].every((n) => Number.isFinite(n) && n >= 0) && !tooMany && p <= t.parcelsSent && (!needsNote || note.trim().length > 0) && (!t.mustChooseSection || Boolean(intoSectionId || section));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post(`/department-stock/transfers/${t.id}/receive`, { parcels: p, goodPieces: g, damagedPieces: d, sectionId: t.to.sectionId ? null : intoSectionId ?? (Number(section) || null), note: note.trim() || null });
      onDone(needsNote ? 'Received. The sender has been told about the difference.' : 'Received and added to your stock.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal className="touch" open onClose={onClose} title="Receive parcels" description={`${t.invoiceNo ? `Invoice ${t.invoiceNo}, ` : ''}${t.transferNo} from ${placeText(t.from)}`}>
      <form onSubmit={submit} className="space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <p className="text-sm text-ink-700">Sent: <strong className="font-semibold text-ink-900">{t.parcelsSent > 0 && `${parcelText(t.parcelsSent)}, `}{pieceText(t.piecesSent, t.unit)}</strong>. Count them and change the numbers if they differ.</p>
        {t.parcelsSent > 0 && <Field label="Parcels received" required error={p > t.parcelsSent ? `Only ${t.parcelsSent} were sent.` : undefined}><input className={big} type="number" inputMode="numeric" min="0" step="1" required value={parcels} onChange={(e) => setParcels(e.target.value)} /></Field>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Good pieces" required><input className={big} type="number" inputMode="decimal" min="0" step="0.01" required value={good} onChange={(e) => setGood(e.target.value)} /></Field>
          <Field label="Damaged pieces"><input className={big} type="number" inputMode="decimal" min="0" step="0.01" value={damaged} onChange={(e) => setDamaged(e.target.value)} /></Field>
        </div>
        <p aria-live="polite" className={cx('flex justify-between rounded-md px-3 py-2.5 text-sm font-medium', tooMany || missing > 0 ? 'bg-red-50 text-red-700' : 'bg-ink-50 text-ink-700')}>
          {tooMany ? <span>Good and damaged pieces are more than the {count(t.piecesSent)} sent.</span> : <><span>Missing pieces</span><span className="tabular-nums">{Number.isFinite(missing) ? count(missing) : '…'}</span></>}
        </p>
        {chooseSection && (
          <Field label="Put into section" required={t.mustChooseSection}>
            <select className={big} required={t.mustChooseSection} value={section} onChange={(e) => setSection(e.target.value)}>
              <option value="">{t.mustChooseSection ? 'Choose your section' : 'Whole department'}</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        )}
        <Field label={needsNote ? 'What is damaged or missing?' : 'Note'} required={needsNote}><textarea className="input min-h-20 text-base" maxLength={500} required={needsNote} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary min-h-12 text-base" onClick={onClose}>Back</button>
          <button type="submit" className="btn-primary min-h-12 text-base" disabled={busy || !ready}>{busy ? 'Saving…' : 'Receive'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function CancelModal({ transfer: t, onClose, onDone }: { transfer: Transfer; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post(`/department-stock/transfers/${t.id}/cancel`, { reason: reason.trim() });
      onDone('Cancelled. The pieces are back in your stock.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal className="touch" open onClose={onClose} title="Cancel these parcels?" description={`${t.transferNo} to ${placeText(t.to)}`}>
      <form onSubmit={submit} className="space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <p className="text-sm text-ink-700">{pieceText(t.piecesSent, t.unit)} will be added back to the sender's stock today.</p>
        <Field label="Reason" required><textarea className="input min-h-20 text-base" minLength={3} maxLength={255} required value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary min-h-12 text-base" onClick={onClose}>Keep sending</button>
          <button type="submit" className="btn-danger min-h-12 text-base" disabled={busy || reason.trim().length < 3}>{busy ? 'Cancelling…' : 'Cancel parcels'}</button>
        </div>
      </form>
    </Modal>
  );
}
