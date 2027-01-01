import { useEffect, useState } from 'react';
import { api, errorMessage, fileUrl } from '../../lib/api';
import { photoUnderLimit } from '../../lib/photo';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal } from '../../components/ui';
import { formatINR, PAYMENT_METHOD_LABEL, type AttachmentType, type PaymentMethod } from './types';

interface PayBillTarget {
  id: number;
  billNumber: string;
  customerName: string;
  grandTotal: number;
  paidAmount: number;
  pendingAmount: number;
}

/** Now, as the date and time field wants it: on this device's clock, not in UTC. */
function nowForInput(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function PayBillModal({
  bill,
  onClose,
  onPaid,
}: {
  bill: PayBillTarget | null;
  onClose: () => void;
  onPaid: () => void;
}) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(nowForInput);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [remarks, setRemarks] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [receipts, setReceipts] = useState<{ fileId: number; name: string; mimeType: string; attachmentType: AttachmentType }[]>([]);

  useEffect(() => {
    if (!bill) return;
    setAmount(String(Number(bill.pendingAmount ?? 0)));
    setPaymentDate(nowForInput());
    setPaymentMethod('cash');
    setReferenceNumber('');
    setRemarks('');
    setReceipts([]);
    setIdempotencyKey(`pay-${bill.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    // Only for another bill: a reload of the page behind must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill?.id]);

  if (!bill) return null;

  const numAmount = Number(amount) || 0;
  const remainingAfter = Math.max(0, Number(bill.pendingAmount) - numAmount);

  const handleUploadReceipt = async (files: File[]) => {
    if (!files.length) return;
    setUploading(true);
    try {
      const attType: AttachmentType =
        paymentMethod === 'upi'
          ? 'upi_screenshot'
          : paymentMethod === 'bank_transfer'
            ? 'bank_proof'
            : paymentMethod === 'cheque'
              ? 'cheque_image'
              : 'payment_receipt';
      for (const f of files) {
        const up = await api.upload<{ id: number; name: string; mimeType: string }>(await photoUnderLimit(f));
        setReceipts((prev) => [...prev, { fileId: up.id, name: up.name, mimeType: up.mimeType, attachmentType: attType }]);
      }
      toast.success('Payment receipt uploaded.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (numAmount <= 0) {
      toast.error('Payment amount must be greater than zero.');
      return;
    }
    if (numAmount > Number(bill.pendingAmount)) {
      toast.error(`Payment amount cannot exceed remaining balance (${formatINR(bill.pendingAmount)}).`);
      return;
    }
    setSaving(true);
    try {
      const res = await api.post<{ paymentNumber: string; pendingAmount: number; status: string }>(
        `/billing/bills/${bill.id}/payments`,
        {
          amount: numAmount,
          paymentDate: new Date(paymentDate).toISOString(),
          paymentMethod,
          referenceNumber: referenceNumber.trim() || null,
          remarks: remarks.trim() || null,
          idempotencyKey,
          attachments: receipts.map((r) => ({ fileId: r.fileId, attachmentType: r.attachmentType })),
        },
      );
      toast.success(
        `Recorded ${res.paymentNumber} (${formatINR(numAmount)}). Remaining: ${formatINR(res.pendingAmount)}.`,
      );
      onPaid();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={Boolean(bill)} onClose={onClose} title={`Pay Bill — ${bill.billNumber}`} size="lg">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-brand-200 bg-brand-50/50 p-3 text-xs sm:grid-cols-4">
          <div>
            <span className="text-ink-500">Customer</span>
            <p className="font-semibold text-ink-900 truncate">{bill.customerName}</p>
          </div>
          <div>
            <span className="text-ink-500">Total Bill</span>
            <p className="font-semibold text-ink-900">{formatINR(bill.grandTotal)}</p>
          </div>
          <div>
            <span className="text-ink-500">Previously Paid</span>
            <p className="font-semibold text-emerald-700">{formatINR(bill.paidAmount)}</p>
          </div>
          <div>
            <span className="text-ink-500">Remaining Balance</span>
            <p className="font-bold text-amber-700">{formatINR(bill.pendingAmount)}</p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Payment Amount (₹)" required>
            <div className="space-y-1.5">
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={Number(bill.pendingAmount)}
                className="input text-sm font-semibold"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={() => setAmount(String(Number(bill.pendingAmount)))}
                >
                  Full Balance ({formatINR(bill.pendingAmount)})
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={() => setAmount(String(Math.round((Number(bill.pendingAmount) / 2) * 100) / 100))}
                >
                  50% Partial
                </button>
              </div>
            </div>
          </Field>

          <Field label="Payment Date & Time" required>
            <input
              type="datetime-local"
              className="input text-sm"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              required
            />
          </Field>

          <Field label="Payment Method" required>
            <select
              className="input text-sm"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
            >
              {Object.entries(PAYMENT_METHOD_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Transaction / Reference Number">
            <input
              className="input text-sm"
              placeholder="UTR / UPI Ref / Cheque No / Receipt No"
              value={referenceNumber}
              onChange={(e) => setReferenceNumber(e.target.value)}
            />
          </Field>
        </div>

        <Field label="Payment Remarks">
          <textarea
            className="input min-h-16 text-sm"
            placeholder="Optional payment notes..."
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
          />
        </Field>

        <div className="rounded-xl border border-ink-200 bg-ink-50/40 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-600">
              Payment Receipt / UPI / Bank Proof
            </span>
            <label className="btn-secondary btn-xs cursor-pointer">
              {uploading ? 'Uploading…' : 'Upload Receipt Image'}
              <input
                type="file"
                multiple
                accept="image/*,.pdf"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  void handleUploadReceipt(files);
                }}
              />
            </label>
          </div>
          {receipts.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {receipts.map((r) => (
                <div key={r.fileId} className="flex items-center gap-2 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5 text-xs">
                  {r.mimeType.startsWith('image/') && (
                    <img src={fileUrl(r.fileId)} alt={r.name} className="h-8 w-8 rounded object-cover" />
                  )}
                  <span className="max-w-40 truncate">{r.name}</span>
                  <button
                    type="button"
                    className="text-red-600 hover:underline"
                    onClick={() => setReceipts((prev) => prev.filter((x) => x.fileId !== r.fileId))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-xs flex items-center justify-between">
          <span>Balance after this payment:</span>
          <strong className={remainingAfter === 0 ? 'text-emerald-700' : 'text-amber-700'}>
            {formatINR(remainingAfter)} {remainingAfter === 0 ? '(Will mark Fully Paid)' : '(Partial Payment)'}
          </strong>
        </div>

        <div className="flex justify-end gap-2 border-t border-ink-100 pt-3">
          <button type="button" className="btn-secondary btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary btn-sm" disabled={saving || uploading}>
            {saving ? 'Recording…' : `Record Payment (${formatINR(numAmount)})`}
          </button>
        </div>
      </form>
    </Modal>
  );
}
