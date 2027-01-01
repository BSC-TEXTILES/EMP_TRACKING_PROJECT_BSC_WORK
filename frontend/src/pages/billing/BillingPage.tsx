import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useDocumentTitle } from '../../lib/hooks';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, PageHeader, Skeleton, StatCard, Tabs } from '../../components/ui';
import CreateEditBillModal from './CreateEditBillModal';
import PayBillModal from './PayBillModal';
import {
  BILL_STATUS_LABEL,
  BILL_STATUS_TONE,
  formatINR,
  PAYMENT_METHOD_LABEL,
  type BillingPermissions,
  type BillListItem,
  type PaymentMethod,
} from './types';
import UploadBillModal from './UploadBillModal';
import { sectionLabel, useBillingOptions } from './useBillingOptions';

interface DashboardResponse {
  summary: {
    totalBills: number;
    totalAmount: number;
    receivedAmount: number;
    pendingAmount: number;
    pendingCount: number;
    partiallyPaidCount: number;
    fullyPaidCount: number;
    overdueCount: number;
    dueTodayCount: number;
    upcomingDueCount: number;
  };
  recentBills: Array<{
    id: number;
    billNumber: string;
    billDate: string;
    dueDate: string;
    customerName: string;
    grandTotal: number;
    paidAmount: number;
    pendingAmount: number;
    status: keyof typeof BILL_STATUS_LABEL;
    locationCode: string;
  }>;
  recentPayments: Array<{
    id: number;
    paymentNumber: string;
    billId: number;
    billNumber: string;
    customerName: string;
    amount: number;
    paymentDate: string;
    paymentMethod: PaymentMethod;
    locationCode: string;
    recordedByName: string | null;
  }>;
  permissions: BillingPermissions;
}

interface SectionRow {
  departmentId: number | null;
  name: string;
  locationId: number;
  locationCode: string;
  canUpload: boolean;
  billCount: number;
  pendingCount: number;
  fileCount: number;
  totalAmount: number;
  receivedAmount: number;
  pendingAmount: number;
}

interface ReportsResponse {
  byLocation: Array<{ locationCode: string; locationName: string; billCount: number; totalAmount: number; receivedAmount: number; pendingAmount: number }>;
  byEmployee: Array<{ employeeName: string; employeeCode: string; billCount: number; totalAmount: number; receivedAmount: number; pendingAmount: number }>;
  byPaymentMethod: Array<{ paymentMethod: PaymentMethod; txCount: number; totalCollected: number }>;
  byCustomerOutstanding: Array<{ customerName: string; customerPhone: string | null; pendingBills: number; totalBilled: number; totalPaid: number; totalOutstanding: number }>;
  dailySummary: Array<{ date: string; billCount: number; totalAmount: number; receivedAmount: number; pendingAmount: number }>;
}

export default function BillingPage() {
  useDocumentTitle('Billing Management · BSC HRMS');
  const navigate = useNavigate();
  const toast = useToast();

  const [tab, setTab] = useState<'overview' | 'sections' | 'reports'>('overview');
  const [preset, setPreset] = useState<'all' | 'today' | 'yesterday' | '7d' | '30d' | 'custom'>('30d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const options = useBillingOptions();
  const { locations, employees, sections } = options;
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [bills, setBills] = useState<{ items: BillListItem[]; total: number; pageSize: number } | null>(null);
  const [reports, setReports] = useState<ReportsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [sectionRows, setSectionRows] = useState<SectionRow[] | null>(null);
  /** The section to upload for; null lets the person choose. */
  const [uploadFor, setUploadFor] = useState<{ sectionId: number | null } | null>(null);
  const [payTarget, setPayTarget] = useState<BillListItem | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const dashQs = new URLSearchParams();
      if (locationId) dashQs.set('locationId', locationId);
      if (departmentId) dashQs.set('departmentId', departmentId);
      if (preset !== 'all' && preset !== 'custom') dashQs.set('preset', preset);
      if (preset === 'custom') {
        if (customFrom) dashQs.set('from', customFrom);
        if (customTo) dashQs.set('to', customTo);
      }

      const listQs = new URLSearchParams({ mode: 'all', page: String(page), pageSize: '20' });
      if (locationId) listQs.set('locationId', locationId);
      if (departmentId) listQs.set('departmentId', departmentId);
      if (status) listQs.set('status', status);
      if (search.trim()) listQs.set('search', search.trim());
      if (preset === 'custom') {
        if (customFrom) listQs.set('dateFrom', customFrom);
        if (customTo) listQs.set('dateTo', customTo);
      } else if (preset !== 'all') listQs.set('preset', preset);

      const [dRes, bRes] = await Promise.all([
        api.get<DashboardResponse>(`/billing/dashboard?${dashQs.toString()}`),
        api.get<{ items: BillListItem[]; total: number; pageSize: number }>(`/billing/bills?${listQs.toString()}`),
      ]);
      setDash(dRes);
      setBills(bRes);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [locationId, departmentId, preset, customFrom, customTo, status, search, page, toast]);

  const loadReports = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      if (preset === 'custom') {
        if (customFrom) qs.set('dateFrom', customFrom);
        if (customTo) qs.set('dateTo', customTo);
      } else if (preset !== 'all') qs.set('preset', preset);
      setReports(await api.get<ReportsResponse>(`/billing/reports?${qs.toString()}`));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, [locationId, departmentId, preset, customFrom, customTo, toast]);

  const loadSections = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (locationId) qs.set('locationId', locationId);
      if (preset === 'custom') {
        if (customFrom) qs.set('from', customFrom);
        if (customTo) qs.set('to', customTo);
      } else if (preset !== 'all') qs.set('preset', preset);
      setSectionRows((await api.get<{ sections: SectionRow[] }>(`/billing/sections?${qs.toString()}`)).sections);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, [locationId, preset, customFrom, customTo, toast]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadAll(), 150);
    return () => window.clearTimeout(t);
  }, [loadAll]);

  useEffect(() => {
    if (tab === 'reports') void loadReports();
    if (tab === 'sections') void loadSections();
  }, [tab, loadReports, loadSections]);

  const refresh = () => {
    void loadAll();
    if (tab === 'reports') void loadReports();
    if (tab === 'sections') void loadSections();
  };
  useSocketEvent('billing:updated', refresh);

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    try {
      const qs = new URLSearchParams({ format, mode: 'all' });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      if (preset === 'custom') {
        if (customFrom) qs.set('dateFrom', customFrom);
        if (customTo) qs.set('dateTo', customTo);
      } else if (preset !== 'all') qs.set('preset', preset);
      if (status) qs.set('status', status);
      if (search.trim()) qs.set('search', search.trim());
      await downloadFile(`/billing/export?${qs.toString()}`, `bsc-billing.${format}`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const s = dash?.summary;
  const perms = dash?.permissions;

  return (
    <div className="touch space-y-5">
      <PageHeader
        title="Billing Management"
        description="Create bills, collect full or partial payments, upload receipts, and monitor store billing collections."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link to="/pending-bills" className="btn-secondary btn-sm">
              Pending Bills
            </Link>
            {perms?.canExport && (
              <>
                <button type="button" className="btn-secondary btn-sm" onClick={() => void handleExport('xlsx')}>
                  Export Excel
                </button>
                <button type="button" className="btn-secondary btn-sm" onClick={() => void handleExport('pdf')}>
                  Export PDF
                </button>
              </>
            )}
            {perms?.canCreate && (
              <>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setCreateOpen(true)}>
                  + Create Bill
                </button>
                <button type="button" className="btn-primary btn-sm" onClick={() => setUploadFor({ sectionId: null })}>
                  Upload Bill
                </button>
              </>
            )}
          </div>
        }
      />

      {/* Date & Store Filters */}
      <Card className="card-pad flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            ['today', 'Today'],
            ['yesterday', 'Yesterday'],
            ['7d', 'Last 7 Days'],
            ['30d', 'Last 30 Days'],
            ['all', 'All Time'],
            ['custom', 'Custom'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                preset === key ? 'bg-brand-700 text-white' : 'bg-ink-100 text-ink-700 hover:bg-ink-200'
              }`}
              onClick={() => {
                setPreset(key);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
          {preset === 'custom' && (
            <div className="flex items-center gap-2 ml-2">
              <input type="date" className="input text-xs" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
              <span className="text-xs text-ink-500">to</span>
              <input type="date" className="input text-xs" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
        <select
          className="input w-auto text-sm"
          aria-label="Section"
          value={departmentId}
          onChange={(e) => {
            setDepartmentId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All Sections</option>
          {sections.filter((s) => !locationId || String(s.locationId) === locationId).map((s) => (
            <option key={s.id} value={s.id}>
              {sectionLabel(s, locationId ? [] : locations)}
            </option>
          ))}
        </select>
        <select
          className="input w-auto text-sm"
          value={locationId}
          onChange={(e) => {
            setLocationId(e.target.value);
            setDepartmentId('');
            setPage(1);
          }}
        >
          <option value="">All Permitted Locations</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.code} – {l.name}
            </option>
          ))}
        </select>
        </div>
      </Card>

      {/* Dashboard KPI Cards */}
      {s && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
          <StatCard label="Total Bills" value={s.totalBills} onClick={() => setStatus('')} />
          <StatCard label="Total Billed" value={formatINR(s.totalAmount)} tone="brand" />
          <StatCard label="Received" value={formatINR(s.receivedAmount)} tone="success" />
          <StatCard label="Pending Amount" value={formatINR(s.pendingAmount)} tone="warning" onClick={() => navigate('/pending-bills')} />
          <StatCard label="Partially Paid" value={s.partiallyPaidCount} tone="brand" onClick={() => setStatus((v) => (v === 'partially_paid' ? '' : 'partially_paid'))} />
          <StatCard label="Fully Paid" value={s.fullyPaidCount} tone="success" onClick={() => setStatus((v) => (v === 'fully_paid' ? '' : 'fully_paid'))} />
          <StatCard label="Overdue" value={s.overdueCount} tone="danger" onClick={() => setStatus((v) => (v === 'overdue' ? '' : 'overdue'))} />
          <StatCard label="Due Today" value={s.dueTodayCount} tone="warning" onClick={() => navigate('/pending-bills?dueOnly=today')} />
        </div>
      )}

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'overview' | 'sections' | 'reports')}
        tabs={[
          { value: 'overview', label: 'Bills & Transactions', count: bills?.total },
          { value: 'sections', label: 'Section-wise Upload' },
          { value: 'reports', label: 'Billing Reports' },
        ]}
      />

      {tab === 'sections' && (
        !sectionRows ? <Card className="card-pad"><Skeleton lines={6} /></Card>
        : sectionRows.length === 0 ? <Card><EmptyState title="No sections yet" description="Sections are added under Floors and sections." /></Card>
        : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {sectionRows.map((r) => (
              <Card key={`${r.locationId}-${r.departmentId ?? 0}`} className="card-pad space-y-3">
                <div>
                  <h3 className="break-words text-sm font-semibold text-ink-900">{r.name}</h3>
                  <p className="text-xs text-ink-600">{r.locationCode} · {r.billCount} {r.billCount === 1 ? 'bill' : 'bills'} · {r.fileCount} {r.fileCount === 1 ? 'file' : 'files'} uploaded</p>
                </div>
                <dl className="grid grid-cols-3 gap-2 text-xs">
                  <div><dt className="text-ink-500">Total</dt><dd className="font-semibold text-ink-900">{formatINR(r.totalAmount)}</dd></div>
                  <div><dt className="text-ink-500">Received</dt><dd className="font-semibold text-emerald-700">{formatINR(r.receivedAmount)}</dd></div>
                  <div><dt className="text-ink-500">Pending ({r.pendingCount})</dt><dd className="font-semibold text-amber-700">{formatINR(r.pendingAmount)}</dd></div>
                </dl>
                <div className="flex flex-wrap gap-2">
                  {r.canUpload && (
                    <button type="button" className="btn-primary btn-sm" aria-label={`Upload bill: ${r.name}`} onClick={() => setUploadFor({ sectionId: r.departmentId })}>
                      Upload Bill
                    </button>
                  )}
                  {r.departmentId !== null && r.billCount > 0 && (
                    <button type="button" className="btn-secondary btn-sm" aria-label={`See bills: ${r.name}`} onClick={() => { setDepartmentId(String(r.departmentId)); setStatus(''); setSearch(''); setPage(1); setTab('overview'); }}>
                      See bills
                    </button>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {tab === 'overview' && (
        <div className="space-y-4">
          {/* Search & Status Filter */}
          <Card className="card-pad flex flex-wrap items-center gap-3">
            <input
              className="input min-w-56 flex-1 text-sm"
              placeholder="Search bill number, customer name, or phone..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            <select
              className="input w-auto text-sm"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All Statuses</option>
              {Object.entries(BILL_STATUS_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {(status || search || locationId || departmentId) && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => {
                  setStatus('');
                  setSearch('');
                  setLocationId('');
                  setDepartmentId('');
                  setPage(1);
                }}
              >
                Clear Filters
              </button>
            )}
          </Card>

          {/* Bills Table */}
          <Card className="overflow-x-auto">
            {loading && !bills ? (
              <div className="p-4">
                <Skeleton lines={6} />
              </div>
            ) : (bills?.items.length ?? 0) === 0 ? (
              <EmptyState title="No bills found" description="Create a new bill or adjust your filters." />
            ) : (
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Bill #</th>
                    <th>Date</th>
                    <th>Customer</th>
                    <th>Store</th>
                    <th>Section</th>
                    <th>Total</th>
                    <th>Paid</th>
                    <th>Pending</th>
                    <th>Due Date</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {bills?.items.map((b) => (
                    <tr key={b.id}>
                      <td className="font-mono font-semibold text-brand-700">
                        <Link to={`/billing/${b.id}`} className="hover:underline">
                          {b.billNumber}
                        </Link>
                      </td>
                      <td>{String(b.billDate).slice(0, 10)}</td>
                      <td>
                        <div className="font-medium text-ink-900">{b.customerName}</div>
                        {b.customerPhone && <div className="text-xs text-ink-500">{b.customerPhone}</div>}
                      </td>
                      <td>{b.locationCode}</td>
                      <td className="text-xs">{b.departmentName ?? '—'}</td>
                      <td className="font-medium">{formatINR(b.grandTotal)}</td>
                      <td className="text-emerald-700 font-medium">{formatINR(b.paidAmount)}</td>
                      <td className="text-amber-700 font-semibold">{formatINR(b.pendingAmount)}</td>
                      <td>{String(b.dueDate).slice(0, 10)}</td>
                      <td>
                        <Badge tone={BILL_STATUS_TONE[b.status]}>{BILL_STATUS_LABEL[b.status]}</Badge>
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-1.5">
                          <Link to={`/billing/${b.id}`} className="btn-secondary btn-xs">
                            View
                          </Link>
                          {perms?.canPay && Number(b.pendingAmount) > 0 && b.status !== 'cancelled' && b.status !== 'refunded' && (
                            <button type="button" className="btn-primary btn-xs" onClick={() => setPayTarget(b)}>
                              Pay Bill
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {bills && bills.total > bills.pageSize && (
              <div className="flex items-center justify-between border-t border-ink-100 px-4 py-3 text-xs text-ink-600">
                <span>
                  Page {page} of {Math.ceil(bills.total / bills.pageSize)} ({bills.total} bills)
                </span>
                <div className="flex gap-2">
                  <button type="button" className="btn-secondary btn-xs" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                    Previous
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={page * bills.pageSize >= bills.total}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </Card>

          {/* Recent Payment Transactions */}
          {dash && dash.recentPayments.length > 0 && (
            <Card className="overflow-x-auto">
              <div className="border-b border-ink-100 px-4 py-3">
                <h2 className="text-sm font-semibold text-ink-900">Recent Payment Transactions</h2>
              </div>
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Payment #</th>
                    <th>Bill #</th>
                    <th>Customer</th>
                    <th>Store</th>
                    <th>Method</th>
                    <th>Amount</th>
                    <th>Date</th>
                    <th>Recorded By</th>
                  </tr>
                </thead>
                <tbody>
                  {dash.recentPayments.map((p) => (
                    <tr key={p.id}>
                      <td className="font-mono text-xs">{p.paymentNumber}</td>
                      <td>
                        <Link to={`/billing/${p.billId}`} className="font-mono text-brand-700 hover:underline">
                          {p.billNumber}
                        </Link>
                      </td>
                      <td>{p.customerName}</td>
                      <td>{p.locationCode}</td>
                      <td>{PAYMENT_METHOD_LABEL[p.paymentMethod]}</td>
                      <td className="font-semibold text-emerald-700">{formatINR(p.amount)}</td>
                      <td className="text-xs">{formatDateTime(p.paymentDate)}</td>
                      <td className="text-xs">{p.recordedByName ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      )}

      {tab === 'reports' && reports && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="overflow-x-auto">
            <div className="border-b border-ink-100 px-4 py-3 font-semibold text-sm">Location-Wise Billing</div>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Bills</th>
                  <th>Total</th>
                  <th>Received</th>
                  <th>Pending</th>
                </tr>
              </thead>
              <tbody>
                {reports.byLocation.map((r) => (
                  <tr key={r.locationCode}>
                    <td className="font-medium">{r.locationCode} – {r.locationName}</td>
                    <td>{r.billCount}</td>
                    <td>{formatINR(r.totalAmount)}</td>
                    <td className="text-emerald-700">{formatINR(r.receivedAmount)}</td>
                    <td className="text-amber-700">{formatINR(r.pendingAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card className="overflow-x-auto">
            <div className="border-b border-ink-100 px-4 py-3 font-semibold text-sm">Payment Method Collections</div>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Transactions</th>
                  <th>Total Collected</th>
                </tr>
              </thead>
              <tbody>
                {reports.byPaymentMethod.map((r) => (
                  <tr key={r.paymentMethod}>
                    <td className="font-medium">{PAYMENT_METHOD_LABEL[r.paymentMethod]}</td>
                    <td>{r.txCount}</td>
                    <td className="font-semibold text-emerald-700">{formatINR(r.totalCollected)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card className="overflow-x-auto">
            <div className="border-b border-ink-100 px-4 py-3 font-semibold text-sm">Employee-Wise Billing</div>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Bills</th>
                  <th>Total</th>
                  <th>Pending</th>
                </tr>
              </thead>
              <tbody>
                {reports.byEmployee.map((r, i) => (
                  <tr key={i}>
                    <td className="font-medium">{r.employeeName} {r.employeeCode ? `(${r.employeeCode})` : ''}</td>
                    <td>{r.billCount}</td>
                    <td>{formatINR(r.totalAmount)}</td>
                    <td className="text-amber-700">{formatINR(r.pendingAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card className="overflow-x-auto">
            <div className="border-b border-ink-100 px-4 py-3 font-semibold text-sm">Customer-Wise Outstanding Balances</div>
            <table className="table-base">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Pending Bills</th>
                  <th>Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {reports.byCustomerOutstanding.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <div className="font-medium">{r.customerName}</div>
                      {r.customerPhone && <div className="text-xs text-ink-500">{r.customerPhone}</div>}
                    </td>
                    <td>{r.pendingBills}</td>
                    <td className="font-semibold text-amber-700">{formatINR(r.totalOutstanding)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      <CreateEditBillModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={() => void loadAll()}
        locations={locations}
        employees={employees}
        sections={sections}
        uploadSectionIds={options.uploadSectionIds}
        defaultSectionId={options.defaultSectionId}
      />

      <UploadBillModal open={uploadFor !== null} onClose={() => setUploadFor(null)} onSaved={refresh} options={options} sectionId={uploadFor?.sectionId} />

      <PayBillModal
        bill={payTarget}
        onClose={() => setPayTarget(null)}
        onPaid={() => void loadAll()}
      />
    </div>
  );
}
