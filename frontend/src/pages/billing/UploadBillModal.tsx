import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AddFile } from '../../components/EmployeeDocuments';
import { Icon } from '../../components/icons';
import { Field, Modal } from '../../components/ui';
import { useToast } from '../../contexts/ToastContext';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { photoUnderLimit } from '../../lib/photo';
import { formatINR, PAYMENT_METHOD_LABEL, type PaymentMethod } from './types';
import { sectionLabel, type BillingOptions } from './useBillingOptions';

const MAX_FILES = 10;

/** The short way to put in a bill: the section, a photo of the bill and the amount. */
export default function UploadBillModal({ open, onClose, onSaved, options, sectionId }: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  options: BillingOptions;
  /** The section whose Upload button was pressed. */
  sectionId?: number | null;
}) {
  const toast = useToast();
  const sections = options.sections.filter((s) => options.uploadSectionIds.includes(s.id));
  const [section, setSection] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [amount, setAmount] = useState('');
  const [paid, setPaid] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [billDate, setBillDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Files that arrived are not sent again when saving fails and the person tries once more.
  const sent = useRef(new Map<File, number>());

  useEffect(() => {
    if (!open) return;
    const wanted = sectionId ?? options.defaultSectionId;
    setSection(wanted && options.uploadSectionIds.includes(wanted) ? String(wanted) : options.uploadSectionIds.length === 1 ? String(options.uploadSectionIds[0]) : '');
    setFiles([]); setCustomerName(''); setCustomerPhone(''); setBillNumber(''); setAmount(''); setPaid(''); setMethod('cash');
    setBillDate(todayDateString()); setDueDate(todayDateString()); setNotes(''); setError('');
    sent.current.clear();
  }, [open, sectionId, options]);

  const add = (more: File[]) => {
    setError(files.length + more.length > MAX_FILES ? `At most ${MAX_FILES} files for one bill.` : '');
    setFiles([...files, ...more].slice(0, MAX_FILES));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const chosen = sections.find((s) => s.id === Number(section));
    const total = Number(amount);
    const paidNow = Number(paid) || 0;
    if (!chosen) return setError('Choose the section.');
    if (files.length === 0) return setError('Add a photo or PDF of the bill.');
    if (!customerName.trim()) return setError('Enter the customer name.');
    if (!(total > 0)) return setError('Enter the bill amount.');
    if (paidNow < 0 || paidNow > total) return setError('The paid amount cannot be more than the bill amount.');
    setError('');
    setBusy(true);
    try {
      for (const file of files) {
        if (!sent.current.has(file)) sent.current.set(file, (await api.upload<{ id: number }>(await photoUnderLimit(file))).id);
      }
      const res = await api.post<{ billNumber: string; pendingAmount: number }>('/billing/bills', {
        billNumber: billNumber.trim() || undefined,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || null,
        billDate,
        dueDate,
        locationId: chosen.locationId,
        departmentId: chosen.id,
        initialPaidAmount: paidNow,
        initialPaymentMethod: method,
        notes: notes.trim() || null,
        lineItems: [{ description: `Bill of ${chosen.name}`.slice(0, 255), quantity: 1, unitPrice: total }],
        attachments: files.map((f) => ({ fileId: sent.current.get(f)!, attachmentType: 'bill_image' })),
      });
      toast.success(`Bill ${res.billNumber} uploaded. ${res.pendingAmount > 0 ? `Pending ${formatINR(res.pendingAmount)}.` : 'Fully paid.'}`);
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Upload Bill" size="md" className="touch">
      {sections.length === 0 ? (
        <p className="text-sm text-ink-700">There is no section to upload for yet. Sections are added under Floors and sections.</p>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <Field label="Section" required>
            <select className="input" value={section} onChange={(e) => setSection(e.target.value)}>
              <option value="">Choose the section</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{sectionLabel(s, options.locations)}</option>)}
            </select>
          </Field>
          <div>
            <span className="label">Bill photo or PDF <span className="text-red-500">*</span></span>
            {files.length > 0 && (
              <ul className="space-y-2">
                {files.map((f, i) => (
                  <li key={`${i}-${f.name}`} className="flex items-center gap-3 rounded-lg border border-ink-200 p-2">
                    <Icon name="file" size={22} className="shrink-0 text-ink-500" />
                    <span className="min-w-0 flex-1 truncate text-sm text-ink-700">{f.name}</span>
                    <button type="button" className="btn-secondary btn-sm shrink-0" disabled={busy} onClick={() => setFiles(files.filter((x) => x !== f))}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
            {files.length < MAX_FILES && <AddFile label="Choose file" name="Bill" photoOnly={false} busy={false} disabled={busy} onFiles={add} />}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Customer name" required><input className="input" maxLength={160} value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></Field>
            <Field label="Customer phone"><input className="input" type="tel" maxLength={30} value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} /></Field>
            <Field label="Bill amount (₹)" required><input className="input" type="number" inputMode="decimal" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Field label="Already paid (₹)"><input className="input" type="number" inputMode="decimal" step="0.01" min="0" placeholder="0" value={paid} onChange={(e) => setPaid(e.target.value)} /></Field>
            {Number(paid) > 0 && (
              <Field label="Paid by">
                <select className="input" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                  {Object.entries(PAYMENT_METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
            )}
            <Field label="Bill number" hint="Left empty, a number is given."><input className="input" maxLength={64} value={billNumber} onChange={(e) => setBillNumber(e.target.value)} /></Field>
            <Field label="Bill date" required><input className="input" type="date" required value={billDate} onChange={(e) => setBillDate(e.target.value)} /></Field>
            <Field label="Due date" required><input className="input" type="date" required min={billDate} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
          </div>
          <Field label="Note"><textarea className="input min-h-16" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Uploading…' : 'Upload Bill'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
