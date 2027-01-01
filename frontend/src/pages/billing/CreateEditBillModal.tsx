import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage, fileUrl } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { photoUnderLimit } from '../../lib/photo';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal } from '../../components/ui';
import {
  ATTACHMENT_TYPE_LABEL,
  formatINR,
  PAYMENT_METHOD_LABEL,
  type AttachmentType,
  type BillLineItem,
  type PaymentMethod,
} from './types';
import type { BillingSection } from './useBillingOptions';

interface UploadedDraftFile {
  fileId: number;
  name: string;
  mimeType: string;
  attachmentType: AttachmentType;
}

interface InitialBillData {
  id: number;
  billNumber: string;
  customerName: string;
  customerPhone: string | null;
  customerDetails: string | null;
  billDate: string;
  dueDate: string;
  locationId: number;
  departmentId: number | null;
  employeeId: number | null;
  discountAmount: number;
  taxRate: number;
  notes: string | null;
  lineItems: BillLineItem[];
}

export default function CreateEditBillModal({
  open,
  onClose,
  onSaved,
  locations,
  employees,
  sections,
  uploadSectionIds,
  defaultSectionId,
  initialBill,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (billId: number) => void;
  locations: { id: number; code: string; name: string }[];
  employees: { id: number; employeeCode: string; fullName: string }[];
  sections: BillingSection[];
  uploadSectionIds: number[];
  defaultSectionId: number | null;
  initialBill?: InitialBillData | null;
}) {
  const toast = useToast();
  const isEdit = Boolean(initialBill?.id);
  const today = todayDateString();

  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [billNumber, setBillNumber] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerDetails, setCustomerDetails] = useState('');
  const [billDate, setBillDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const storeSections = sections.filter((s) => String(s.locationId) === locationId && (isEdit || uploadSectionIds.includes(s.id)));
  const [discountAmount, setDiscountAmount] = useState('0');
  const [taxRate, setTaxRate] = useState('0');
  const [initialPaidAmount, setInitialPaidAmount] = useState('0');
  const [initialPaymentMethod, setInitialPaymentMethod] = useState<PaymentMethod>('cash');
  const [initialPaymentReference, setInitialPaymentReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lineItems, setLineItems] = useState<BillLineItem[]>([
    { description: '', quantity: 1, unitPrice: 0, discountAmount: 0, taxRate: 0 },
  ]);
  const [attachments, setAttachments] = useState<UploadedDraftFile[]>([]);

  useEffect(() => {
    if (!open) return;
    if (initialBill) {
      setBillNumber(initialBill.billNumber);
      setCustomerName(initialBill.customerName);
      setCustomerPhone(initialBill.customerPhone ?? '');
      setCustomerDetails(initialBill.customerDetails ?? '');
      setBillDate(String(initialBill.billDate).slice(0, 10));
      setDueDate(String(initialBill.dueDate).slice(0, 10));
      setLocationId(String(initialBill.locationId));
      setDepartmentId(initialBill.departmentId ? String(initialBill.departmentId) : '');
      setEmployeeId(initialBill.employeeId ? String(initialBill.employeeId) : '');
      setDiscountAmount(String(initialBill.discountAmount ?? 0));
      setTaxRate(String(initialBill.taxRate ?? 0));
      setNotes(initialBill.notes ?? '');
      setLineItems(
        initialBill.lineItems.length
          ? initialBill.lineItems.map((l) => ({
              description: l.description,
              quantity: Number(l.quantity),
              unitPrice: Number(l.unitPrice),
              discountAmount: Number(l.discountAmount ?? 0),
              taxRate: Number(l.taxRate ?? 0),
            }))
          : [{ description: '', quantity: 1, unitPrice: 0, discountAmount: 0, taxRate: 0 }],
      );
      setAttachments([]);
    } else {
      setBillNumber('');
      setCustomerName('');
      setCustomerPhone('');
      setCustomerDetails('');
      setBillDate(today);
      setDueDate(today);
      const own = sections.find((s) => s.id === defaultSectionId && uploadSectionIds.includes(s.id));
      setLocationId(own ? String(own.locationId) : locations[0] ? String(locations[0].id) : '');
      setDepartmentId(own ? String(own.id) : '');
      setEmployeeId('');
      setDiscountAmount('0');
      setTaxRate('0');
      setInitialPaidAmount('0');
      setInitialPaymentMethod('cash');
      setInitialPaymentReference('');
      setNotes('');
      setLineItems([{ description: '', quantity: 1, unitPrice: 0, discountAmount: 0, taxRate: 0 }]);
      setAttachments([]);
    }
    // Only when the form opens: news of other bills must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialBill?.id]);

  const totals = useMemo(() => {
    let subtotal = 0;
    let itemDisc = 0;
    let itemTax = 0;
    for (const item of lineItems) {
      const gross = (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0);
      const disc = Math.min(gross, Math.max(0, Number(item.discountAmount) || 0));
      const net = gross - disc;
      const tax = (net * Math.max(0, Number(item.taxRate) || 0)) / 100;
      subtotal += gross;
      itemDisc += disc;
      itemTax += tax;
    }
    const extraDisc = Math.max(0, Number(discountAmount) || 0);
    const totalDisc = Math.min(subtotal, itemDisc + extraDisc);
    const base = Math.max(0, subtotal - totalDisc);
    const extraTax = itemTax > 0 ? 0 : (base * Math.max(0, Number(taxRate) || 0)) / 100;
    const totalTax = itemTax + extraTax;
    const grandTotal = Math.max(0, base + totalTax);
    const paid = isEdit ? 0 : Math.max(0, Number(initialPaidAmount) || 0);
    return { subtotal, totalDisc, totalTax, grandTotal, pending: Math.max(0, grandTotal - paid) };
  }, [lineItems, discountAmount, taxRate, initialPaidAmount, isEdit]);

  const handleFileUpload = async (files: File[], attachmentType: AttachmentType = 'bill_image') => {
    if (!files.length) return;
    setUploading(true);
    try {
      for (const file of files) {
        const uploaded = await api.upload<{ id: number; name: string; mimeType: string }>(await photoUnderLimit(file));
        setAttachments((prev) => [
          ...prev,
          { fileId: uploaded.id, name: uploaded.name, mimeType: uploaded.mimeType, attachmentType },
        ]);
      }
      toast.success('File(s) uploaded and attached.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerName.trim()) {
      toast.error('Customer name is required.');
      return;
    }
    if (!locationId) {
      toast.error('Store location is required.');
      return;
    }
    if (lineItems.some((l) => !l.description.trim() || Number(l.quantity) <= 0)) {
      toast.error('Each line item needs a description and quantity greater than 0.');
      return;
    }
    if (!isEdit && Number(initialPaidAmount) > totals.grandTotal) {
      toast.error('Initial paid amount cannot exceed grand total.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        billNumber: billNumber.trim() || undefined,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || null,
        customerDetails: customerDetails.trim() || null,
        billDate,
        dueDate,
        locationId: Number(locationId),
        departmentId: departmentId ? Number(departmentId) : null,
        employeeId: employeeId ? Number(employeeId) : null,
        discountAmount: Number(discountAmount) || 0,
        taxRate: Number(taxRate) || 0,
        notes: notes.trim() || null,
        lineItems: lineItems.map((l) => ({
          description: l.description.trim(),
          quantity: Number(l.quantity),
          unitPrice: Number(l.unitPrice),
          discountAmount: Number(l.discountAmount) || 0,
          taxRate: Number(l.taxRate) || 0,
        })),
      };

      if (isEdit && initialBill) {
        await api.put(`/billing/bills/${initialBill.id}`, payload);
        toast.success(`Updated bill ${initialBill.billNumber}.`);
        onSaved(initialBill.id);
      } else {
        const res = await api.post<{ billId: number; billNumber: string }>('/billing/bills', {
          ...payload,
          initialPaidAmount: Number(initialPaidAmount) || 0,
          initialPaymentMethod,
          initialPaymentReference: initialPaymentReference.trim() || null,
          attachments: attachments.map((a) => ({ fileId: a.fileId, attachmentType: a.attachmentType })),
        });
        toast.success(`Created bill ${res.billNumber}.`);
        onSaved(res.billId);
      }
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={isEdit ? `Edit Bill — ${initialBill?.billNumber}` : 'Create New Bill'} size="xl">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          {!isEdit && (
            <Field label="Bill Number (auto if blank)">
              <input
                className="input font-mono text-sm uppercase"
                placeholder="Auto-generated (BSC-...)"
                value={billNumber}
                onChange={(e) => setBillNumber(e.target.value)}
              />
            </Field>
          )}
          <Field label="Store Location" required>
            <select className="input text-sm" value={locationId} onChange={(e) => { setLocationId(e.target.value); setDepartmentId(''); }} required>
              <option value="">Select Store…</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} – {l.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Section">
            <select className="input text-sm" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">No section</option>
              {storeSections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Billing Operator / Employee">
            <select className="input text-sm" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">Current User</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.fullName} ({emp.employeeCode})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Customer Name" required>
            <input className="input text-sm" value={customerName} onChange={(e) => setCustomerName(e.target.value)} required />
          </Field>
          <Field label="Customer Phone">
            <input className="input text-sm" placeholder="10-digit mobile" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
          </Field>
          <Field label="Customer Address / GSTIN / Details">
            <input className="input text-sm" value={customerDetails} onChange={(e) => setCustomerDetails(e.target.value)} />
          </Field>
          <Field label="Bill Date" required>
            <input type="date" className="input text-sm" value={billDate} onChange={(e) => setBillDate(e.target.value)} required />
          </Field>
          <Field label="Due Date" required>
            <input type="date" className="input text-sm" value={dueDate} onChange={(e) => setDueDate(e.target.value)} required />
          </Field>
        </div>

        {/* Line Items */}
        <div className="rounded-xl border border-ink-200 bg-ink-50/40 p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-600">Products / Line Items</p>
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => setLineItems((prev) => [...prev, { description: '', quantity: 1, unitPrice: 0, discountAmount: 0, taxRate: 0 }])}
            >
              + Add Item
            </button>
          </div>
          <div className="space-y-2">
            {lineItems.map((item, idx) => (
              <div key={idx} className="grid gap-2 sm:grid-cols-[2.2fr_0.8fr_1fr_0.9fr_0.8fr_auto] items-end rounded-lg border border-ink-200 bg-white p-2">
                <Field label={idx === 0 ? 'Description' : ''}>
                  <input
                    className="input text-xs"
                    placeholder="Product or service description"
                    value={item.description}
                    onChange={(e) =>
                      setLineItems((prev) => prev.map((r, i) => (i === idx ? { ...r, description: e.target.value } : r)))
                    }
                    required
                  />
                </Field>
                <Field label={idx === 0 ? 'Qty' : ''}>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    className="input text-xs"
                    value={item.quantity}
                    onChange={(e) =>
                      setLineItems((prev) => prev.map((r, i) => (i === idx ? { ...r, quantity: Number(e.target.value) } : r)))
                    }
                    required
                  />
                </Field>
                <Field label={idx === 0 ? 'Unit Price (₹)' : ''}>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input text-xs"
                    value={item.unitPrice}
                    onChange={(e) =>
                      setLineItems((prev) => prev.map((r, i) => (i === idx ? { ...r, unitPrice: Number(e.target.value) } : r)))
                    }
                    required
                  />
                </Field>
                <Field label={idx === 0 ? 'Disc (₹)' : ''}>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input text-xs"
                    value={item.discountAmount}
                    onChange={(e) =>
                      setLineItems((prev) => prev.map((r, i) => (i === idx ? { ...r, discountAmount: Number(e.target.value) } : r)))
                    }
                  />
                </Field>
                <Field label={idx === 0 ? 'Tax %' : ''}>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    className="input text-xs"
                    value={item.taxRate}
                    onChange={(e) =>
                      setLineItems((prev) => prev.map((r, i) => (i === idx ? { ...r, taxRate: Number(e.target.value) } : r)))
                    }
                  />
                </Field>
                <button
                  type="button"
                  className="btn-secondary btn-xs text-red-700"
                  disabled={lineItems.length <= 1}
                  onClick={() => setLineItems((prev) => prev.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Totals & Initial Payment */}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Extra Bill Discount (₹)">
            <input type="number" step="0.01" min="0" className="input text-sm" value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} />
          </Field>
          <Field label="Bill-Level Tax % (if items 0%)">
            <input type="number" step="0.01" min="0" max="100" className="input text-sm" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} />
          </Field>
          {!isEdit && (
            <>
              <Field label="Initial Amount Paid (₹)">
                <input type="number" step="0.01" min="0" className="input text-sm" value={initialPaidAmount} onChange={(e) => setInitialPaidAmount(e.target.value)} />
              </Field>
              <Field label="Initial Payment Method">
                <select className="input text-sm" value={initialPaymentMethod} onChange={(e) => setInitialPaymentMethod(e.target.value as PaymentMethod)}>
                  {Object.entries(PAYMENT_METHOD_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
        </div>

        {!isEdit && Number(initialPaidAmount) > 0 && (
          <Field label="Initial Payment Reference / Transaction ID">
            <input className="input text-sm" value={initialPaymentReference} onChange={(e) => setInitialPaymentReference(e.target.value)} />
          </Field>
        )}

        <div className="rounded-xl border border-brand-200 bg-brand-50/50 p-3 flex flex-wrap items-center justify-between gap-3 text-sm">
          <div>Subtotal: <strong>{formatINR(totals.subtotal)}</strong></div>
          <div>Discount: <strong>{formatINR(totals.totalDisc)}</strong></div>
          <div>Tax: <strong>{formatINR(totals.totalTax)}</strong></div>
          <div>Grand Total: <strong className="text-brand-800">{formatINR(totals.grandTotal)}</strong></div>
          {!isEdit && <div>Pending Balance: <strong className="text-amber-700">{formatINR(totals.pending)}</strong></div>}
        </div>

        <Field label="Notes & Remarks">
          <textarea className="input min-h-16 text-sm" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional billing notes..." />
        </Field>

        {!isEdit && (
          <div className="rounded-xl border border-ink-200 bg-ink-50/40 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-600">Attach Bill / Invoice Images</span>
              <label className="btn-secondary btn-xs cursor-pointer">
                {uploading ? 'Uploading…' : 'Upload Image / PDF'}
                <input
                  type="file"
                  multiple
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    // A copy: emptying the field lets the same file be chosen again.
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    void handleFileUpload(files, 'bill_image');
                  }}
                />
              </label>
            </div>
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((att) => (
                  <div key={att.fileId} className="flex items-center gap-2 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5 text-xs">
                    {att.mimeType.startsWith('image/') && (
                      <img src={fileUrl(att.fileId)} alt={att.name} className="h-8 w-8 rounded object-cover" />
                    )}
                    <span className="max-w-36 truncate font-medium">{att.name}</span>
                    <span className="text-ink-500">{ATTACHMENT_TYPE_LABEL[att.attachmentType]}</span>
                    <button
                      type="button"
                      className="text-red-600 hover:underline"
                      onClick={() => setAttachments((prev) => prev.filter((x) => x.fileId !== att.fileId))}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-ink-100 pt-3">
          <button type="button" className="btn-secondary btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary btn-sm" disabled={saving || uploading}>
            {saving ? 'Saving…' : isEdit ? 'Save Bill Changes' : 'Create Bill'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
