import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, errorMessage, fileUrl } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useDocumentTitle } from '../../lib/hooks';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { photoUnderLimit } from '../../lib/photo';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, PageHeader, Skeleton } from '../../components/ui';
import CreateEditBillModal from './CreateEditBillModal';
import PayBillModal from './PayBillModal';
import {
  ATTACHMENT_TYPE_LABEL,
  BILL_STATUS_LABEL,
  BILL_STATUS_TONE,
  formatINR,
  PAYMENT_METHOD_LABEL,
  type AttachmentType,
  type BillActivityLog,
  type BillAttachment,
  type BillingPermissions,
  type BillLineItem,
  type BillPayment,
  type BillStatus,
} from './types';
import { useBillingOptions } from './useBillingOptions';

interface BillDetailResponse {
  bill: {
    id: number;
    billNumber: string;
    billDate: string;
    dueDate: string;
    customerName: string;
    customerPhone: string | null;
    customerDetails: string | null;
    locationId: number;
    locationCode: string;
    locationName: string;
    departmentId: number | null;
    departmentName: string | null;
    employeeId: number | null;
    employeeName: string | null;
    employeeCode: string | null;
    subtotal: number;
    discountAmount: number;
    taxRate: number;
    taxAmount: number;
    grandTotal: number;
    paidAmount: number;
    pendingAmount: number;
    status: BillStatus;
    lastPaymentDate: string | null;
    notes: string | null;
    cancelReason: string | null;
    createdByName: string | null;
    updatedByName: string | null;
    createdAt: string;
    updatedAt: string;
  };
  lineItems: BillLineItem[];
  payments: BillPayment[];
  attachments: BillAttachment[];
  activityLogs: BillActivityLog[];
}

export default function BillDetailPage() {
  const { id } = useParams();
  const billId = Number(id);
  const toast = useToast();

  const [detail, setDetail] = useState<BillDetailResponse | null>(null);
  const [perms, setPerms] = useState<BillingPermissions | null>(null);
  const options = useBillingOptions();
  const { locations, employees, sections } = options;
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadType, setUploadType] = useState<AttachmentType>('bill_image');

  const [payOpen, setPayOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  useDocumentTitle(detail ? `Bill ${detail.bill.billNumber} · BSC HRMS` : 'Bill Details · BSC HRMS');

  const load = useCallback(async () => {
    if (!Number.isInteger(billId) || billId <= 0) return;
    setLoading(true);
    try {
      const [res, dash] = await Promise.all([
        api.get<BillDetailResponse>(`/billing/bills/${billId}`),
        api.get<{ permissions: BillingPermissions }>('/billing/dashboard').catch(() => null),
      ]);
      setDetail(res);
      if (dash?.permissions) setPerms(dash.permissions);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [billId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useSocketEvent('billing:updated', (payload: unknown) => {
    const p = payload as { billId?: number } | undefined;
    if (!p?.billId || p.billId === billId) void load();
  });

  const handleUploadAttachments = async (files: File[]) => {
    if (!files.length) return;
    setUploading(true);
    try {
      const uploaded: { fileId: number; attachmentType: AttachmentType }[] = [];
      for (const f of files) {
        const up = await api.upload<{ id: number }>(await photoUnderLimit(f));
        uploaded.push({ fileId: up.id, attachmentType: uploadType });
      }
      await api.post(`/billing/bills/${billId}/attachments`, { attachments: uploaded });
      toast.success(`Uploaded ${uploaded.length} attachment(s).`);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteAttachment = async (attId: number) => {
    if (!window.confirm('Remove this attachment from the bill?')) return;
    try {
      await api.del(`/billing/attachments/${attId}`);
      toast.success('Attachment removed.');
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleVerifyPayment = async (paymentId: number, status: 'verified' | 'reversed') => {
    const note = status === 'reversed' ? window.prompt('Reason for reversing this payment:') : undefined;
    if (status === 'reversed' && !note?.trim()) return;
    try {
      await api.post(`/billing/payments/${paymentId}/verify`, { status, note });
      toast.success(`Payment marked ${status}.`);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleCancelOrRefund = async (action: 'cancel' | 'refund') => {
    const reason = window.prompt(`Enter reason to ${action} this bill:`);
    if (!reason?.trim()) return;
    try {
      await api.post(`/billing/bills/${billId}/${action}`, { reason: reason.trim() });
      toast.success(`Bill ${action === 'cancel' ? 'cancelled' : 'refunded'}.`);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (loading && !detail) {
    return (
      <Card className="card-pad">
        <Skeleton lines={10} />
      </Card>
    );
  }

  if (!detail) {
    return <EmptyState title="Bill not found" description="The requested bill could not be loaded or is outside your store access." />;
  }

  const { bill, lineItems, payments, attachments, activityLogs } = detail;
  const canPayNow = perms?.canPay && Number(bill.pendingAmount) > 0 && bill.status !== 'cancelled' && bill.status !== 'refunded';

  return (
    <div className="touch space-y-5">
      <PageHeader
        title={`Bill ${bill.billNumber}`}
        description={`${bill.locationCode} – ${bill.locationName} · Bill Date ${String(bill.billDate).slice(0, 10)} · Due ${String(bill.dueDate).slice(0, 10)}`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Link to="/pending-bills" className="btn-secondary btn-sm">
              Pending Bills
            </Link>
            <button type="button" className="btn-secondary btn-sm" onClick={() => window.print()}>
              Print
            </button>
            {perms?.canEdit && bill.status !== 'cancelled' && bill.status !== 'refunded' && (
              <button type="button" className="btn-secondary btn-sm" onClick={() => setEditOpen(true)}>
                Edit Bill
              </button>
            )}
            {perms?.canCancel && Number(bill.paidAmount) === 0 && bill.status !== 'cancelled' && (
              <button type="button" className="btn-secondary btn-sm text-red-700" onClick={() => void handleCancelOrRefund('cancel')}>
                Cancel Bill
              </button>
            )}
            {perms?.canRefund && Number(bill.paidAmount) > 0 && bill.status !== 'refunded' && (
              <button type="button" className="btn-secondary btn-sm text-red-700" onClick={() => void handleCancelOrRefund('refund')}>
                Refund
              </button>
            )}
            {canPayNow && (
              <button type="button" className="btn-primary btn-sm" onClick={() => setPayOpen(true)}>
                Pay Bill ({formatINR(bill.pendingAmount)})
              </button>
            )}
          </div>
        }
      />

      {/* Amount & Customer Summary */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="card-pad space-y-2 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink-900">Customer &amp; Billing Details</h2>
            <Badge tone={BILL_STATUS_TONE[bill.status]}>{BILL_STATUS_LABEL[bill.status]}</Badge>
          </div>
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            <div><span className="text-ink-500">Customer:</span> <strong>{bill.customerName}</strong></div>
            <div><span className="text-ink-500">Phone:</span> {bill.customerPhone ?? '—'}</div>
            <div><span className="text-ink-500">Store:</span> {bill.locationCode} – {bill.locationName}</div>
            <div><span className="text-ink-500">Section:</span> {bill.departmentName ?? '—'}</div>
            <div><span className="text-ink-500">Operator:</span> {bill.employeeName ?? '—'}</div>
            <div><span className="text-ink-500">Created By:</span> {bill.createdByName ?? '—'}</div>
            <div><span className="text-ink-500">Last Updated By:</span> {bill.updatedByName ?? '—'}</div>
            {bill.customerDetails && <div className="sm:col-span-2"><span className="text-ink-500">Details:</span> {bill.customerDetails}</div>}
            {bill.notes && <div className="sm:col-span-2"><span className="text-ink-500">Notes:</span> {bill.notes}</div>}
            {bill.cancelReason && <div className="sm:col-span-2 text-red-700"><span className="font-semibold">Reason:</span> {bill.cancelReason}</div>}
          </div>
        </Card>

        <Card className="card-pad space-y-2 text-sm">
          <h2 className="font-semibold text-ink-900">Amount Breakdown</h2>
          <div className="flex justify-between"><span className="text-ink-500">Subtotal</span><span>{formatINR(bill.subtotal)}</span></div>
          <div className="flex justify-between"><span className="text-ink-500">Discount</span><span>-{formatINR(bill.discountAmount)}</span></div>
          <div className="flex justify-between"><span className="text-ink-500">Tax</span><span>{formatINR(bill.taxAmount)}</span></div>
          <div className="flex justify-between border-t border-ink-100 pt-2 font-semibold"><span>Grand Total</span><span>{formatINR(bill.grandTotal)}</span></div>
          <div className="flex justify-between text-emerald-700 font-medium"><span>Paid Amount</span><span>{formatINR(bill.paidAmount)}</span></div>
          <div className="flex justify-between border-t border-ink-100 pt-2 text-base font-bold text-amber-700">
            <span>Remaining Balance</span>
            <span>{formatINR(bill.pendingAmount)}</span>
          </div>
        </Card>
      </div>

      {/* Line Items */}
      <Card className="overflow-x-auto">
        <div className="border-b border-ink-100 px-4 py-3 font-semibold text-sm">Products / Services</div>
        <table className="table-base">
          <thead>
            <tr>
              <th>#</th>
              <th>Description</th>
              <th>Qty</th>
              <th>Unit Price</th>
              <th>Discount</th>
              <th>Tax</th>
              <th>Line Total</th>
            </tr>
          </thead>
          <tbody>
            {lineItems.map((item, idx) => (
              <tr key={item.id ?? idx}>
                <td>{idx + 1}</td>
                <td className="font-medium">{item.description}</td>
                <td>{item.quantity}</td>
                <td>{formatINR(item.unitPrice)}</td>
                <td>{formatINR(item.discountAmount)}</td>
                <td>{formatINR(item.taxAmount)} ({item.taxRate}%)</td>
                <td className="font-semibold">{formatINR(item.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {/* Payment History */}
      <div id="history">
      <Card className="overflow-x-auto">
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-ink-900">Payment History ({payments.length})</h2>
          {canPayNow && (
            <button type="button" className="btn-primary btn-xs print:hidden" onClick={() => setPayOpen(true)}>
              + Collect Payment
            </button>
          )}
        </div>
        {payments.length === 0 ? (
          <div className="p-4 text-sm text-ink-500">No payments recorded yet.</div>
        ) : (
          <table className="table-base">
            <thead>
              <tr>
                <th>Payment #</th>
                <th>Date &amp; Time</th>
                <th>Method</th>
                <th>Reference #</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Recorded By</th>
                <th>Remarks</th>
                <th className="print:hidden">Actions</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td className="font-mono text-xs font-semibold">{p.paymentNumber}</td>
                  <td className="text-xs whitespace-nowrap">{formatDateTime(p.paymentDate)}</td>
                  <td>{PAYMENT_METHOD_LABEL[p.paymentMethod]}</td>
                  <td className="font-mono text-xs">{p.referenceNumber ?? '—'}</td>
                  <td className="font-semibold text-emerald-700">{formatINR(p.amount)}</td>
                  <td>
                    <Badge tone={p.verificationStatus === 'verified' ? 'success' : p.verificationStatus === 'reversed' || p.verificationStatus === 'refunded' ? 'danger' : 'brand'}>
                      {p.verificationStatus}
                    </Badge>
                  </td>
                  <td className="text-xs">{p.recordedByName ?? '—'}</td>
                  <td className="text-xs">{p.remarks ?? '—'}</td>
                  <td className="print:hidden">
                    {perms?.canVerify && p.verificationStatus === 'recorded' && (
                      <div className="flex gap-1.5">
                        <button type="button" className="btn-secondary btn-xs text-emerald-700" onClick={() => void handleVerifyPayment(p.id, 'verified')}>
                          Verify
                        </button>
                        <button type="button" className="btn-secondary btn-xs text-red-700" onClick={() => void handleVerifyPayment(p.id, 'reversed')}>
                          Reverse
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      </div>

      {/* Attachments Gallery */}
      <Card className="card-pad space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink-900">Bill Images &amp; Payment Receipts ({attachments.length})</h2>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <select className="input text-xs" value={uploadType} onChange={(e) => setUploadType(e.target.value as AttachmentType)}>
              {Object.entries(ATTACHMENT_TYPE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <label className="btn-secondary btn-xs cursor-pointer">
              {uploading ? 'Uploading…' : '+ Upload Image / PDF'}
              <input
                type="file"
                multiple
                accept="image/*,.pdf"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  void handleUploadAttachments(files);
                }}
              />
            </label>
          </div>
        </div>
        {attachments.length === 0 ? (
          <p className="text-sm text-ink-500">No attachments uploaded yet.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {attachments.map((att) => (
              <div key={att.id} className="rounded-xl border border-ink-200 bg-white p-2.5 space-y-2">
                {att.mimeType.startsWith('image/') ? (
                  <a href={fileUrl(att.fileId)} target="_blank" rel="noreferrer">
                    <img src={fileUrl(att.fileId)} alt={att.fileName} className="h-36 w-full rounded-lg object-cover bg-ink-50" />
                  </a>
                ) : (
                  <div className="flex h-36 items-center justify-center rounded-lg bg-ink-50 text-xs font-medium text-ink-600">
                    {att.fileName}
                  </div>
                )}
                <div className="text-xs">
                  <p className="truncate font-semibold text-ink-900">{att.fileName}</p>
                  <p className="text-ink-500">{ATTACHMENT_TYPE_LABEL[att.attachmentType]} · {att.uploadedByName ?? 'Staff'}</p>
                  <p className="text-ink-400">{formatDateTime(att.createdAt)}</p>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 print:hidden">
                  <a href={fileUrl(att.fileId, true)} className="btn-secondary btn-xs">
                    Download
                  </a>
                  {perms?.canDeleteAttachment && (
                    <button type="button" className="btn-secondary btn-xs text-red-700" onClick={() => void handleDeleteAttachment(att.id)}>
                      Delete
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Activity & Audit Trail */}
      <Card className="card-pad space-y-2">
        <h2 className="text-sm font-semibold text-ink-900">Activity &amp; Audit History</h2>
        <ul className="divide-y divide-ink-100 text-xs">
          {activityLogs.map((log) => (
            <li key={log.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-ink-900">{log.summary}</span>
                {log.actorName && <span className="ml-2 text-ink-500">by {log.actorName}</span>}
              </div>
              <span className="text-ink-400">{formatDateTime(log.createdAt)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <PayBillModal
        bill={
          payOpen
            ? {
                id: bill.id,
                billNumber: bill.billNumber,
                customerName: bill.customerName,
                grandTotal: bill.grandTotal,
                paidAmount: bill.paidAmount,
                pendingAmount: bill.pendingAmount,
              }
            : null
        }
        onClose={() => setPayOpen(false)}
        onPaid={() => void load()}
      />

      <CreateEditBillModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onSaved={() => void load()}
        locations={locations}
        employees={employees}
        sections={sections}
        uploadSectionIds={options.uploadSectionIds}
        defaultSectionId={options.defaultSectionId}
        initialBill={{
          id: bill.id,
          billNumber: bill.billNumber,
          customerName: bill.customerName,
          customerPhone: bill.customerPhone,
          customerDetails: bill.customerDetails,
          billDate: bill.billDate,
          dueDate: bill.dueDate,
          locationId: bill.locationId,
          departmentId: bill.departmentId,
          employeeId: bill.employeeId,
          discountAmount: Number(bill.discountAmount),
          taxRate: Number(bill.taxRate),
          notes: bill.notes,
          lineItems,
        }}
      />
    </div>
  );
}
