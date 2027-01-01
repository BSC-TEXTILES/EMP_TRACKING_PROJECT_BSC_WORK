import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useDocumentTitle } from '../../lib/hooks';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, PageHeader, Skeleton, StatCard } from '../../components/ui';
import CreateEditBillModal from './CreateEditBillModal';
import PayBillModal from './PayBillModal';
import {
  BILL_STATUS_LABEL,
  BILL_STATUS_TONE,
  formatINR,
  type BillingPermissions,
  type BillListItem,
} from './types';
import UploadBillModal from './UploadBillModal';
import { sectionLabel, useBillingOptions } from './useBillingOptions';

interface PendingSummaryResponse {
  pendingSummary: {
    totalPendingBills: number;
    totalOutstandingAmount: number;
    partiallyPaidCount: number;
    overdueCount: number;
    dueTodayCount: number;
    upcomingDueCount: number;
  };
  permissions: BillingPermissions;
}

export default function PendingBillsPage() {
  useDocumentTitle('Pending Bills · BSC HRMS');
  const toast = useToast();
  const [params] = useSearchParams();

  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState('');
  const [dueOnly, setDueOnly] = useState(() => params.get('dueOnly') ?? '');
  const [employeeId, setEmployeeId] = useState('');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [minOutstanding, setMinOutstanding] = useState('');
  const [sortBy, setSortBy] = useState('due_date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const options = useBillingOptions();
  const { locations, employees, sections } = options;
  const [dash, setDash] = useState<PendingSummaryResponse | null>(null);
  const [data, setData] = useState<{ items: BillListItem[]; total: number } | null>(null);
  const [loading, setLoading] = useState(true);

  const [payTarget, setPayTarget] = useState<BillListItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const dashQs = new URLSearchParams();
      if (locationId) dashQs.set('locationId', locationId);
      if (departmentId) dashQs.set('departmentId', departmentId);

      const qs = new URLSearchParams({
        mode: 'pending',
        sortBy,
        sortDir,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      if (status) qs.set('status', status);
      if (dueOnly) qs.set('dueOnly', dueOnly);
      if (employeeId) qs.set('employeeId', employeeId);
      if (search.trim()) qs.set('search', search.trim());
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      if (minOutstanding) qs.set('minOutstanding', minOutstanding);

      const [dRes, lRes] = await Promise.all([
        api.get<PendingSummaryResponse>(`/billing/dashboard?${dashQs.toString()}`),
        api.get<{ items: BillListItem[]; total: number }>(`/billing/bills?${qs.toString()}`),
      ]);
      setDash(dRes);
      setData(lRes);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [locationId, departmentId, status, dueOnly, employeeId, search, dateFrom, dateTo, minOutstanding, sortBy, sortDir, page, pageSize, toast]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 150);
    return () => window.clearTimeout(t);
  }, [load]);

  useSocketEvent('billing:updated', () => {
    void load();
  });

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    try {
      const qs = new URLSearchParams({ format, mode: 'pending', sortBy, sortDir });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      if (status) qs.set('status', status);
      if (dueOnly) qs.set('dueOnly', dueOnly);
      if (employeeId) qs.set('employeeId', employeeId);
      if (search.trim()) qs.set('search', search.trim());
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      if (minOutstanding) qs.set('minOutstanding', minOutstanding);
      await downloadFile(`/billing/export?${qs.toString()}`, `bsc-pending-bills.${format}`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const clearFilters = () => {
    setLocationId('');
    setDepartmentId('');
    setStatus('');
    setDueOnly('');
    setEmployeeId('');
    setSearch('');
    setDateFrom('');
    setDateTo('');
    setMinOutstanding('');
    setPage(1);
  };

  const ps = dash?.pendingSummary;
  const perms = dash?.permissions;

  return (
    <div className="touch space-y-5">
      <PageHeader
        title="Pending Bills"
        description="Unpaid, partly paid and overdue bills of your store, section by section."
        actions={
          <div className="flex flex-wrap gap-2">
            {perms?.canView && (
              <Link to="/billing" className="btn-secondary btn-sm">
                Billing Dashboard
              </Link>
            )}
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
                <button type="button" className="btn-primary btn-sm" onClick={() => setUploadOpen(true)}>
                  Upload Bill
                </button>
              </>
            )}
          </div>
        }
      />

      {ps && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="Pending Bills" value={ps.totalPendingBills} onClick={clearFilters} />
          <StatCard label="Total Outstanding" value={formatINR(ps.totalOutstandingAmount)} tone="warning" />
          <StatCard
            label="Partially Paid"
            value={ps.partiallyPaidCount}
            tone="brand"
            onClick={() => {
              setStatus((s) => (s === 'partially_paid' ? '' : 'partially_paid'));
              setDueOnly('');
              setPage(1);
            }}
          />
          <StatCard
            label="Overdue Bills"
            value={ps.overdueCount}
            tone="danger"
            onClick={() => {
              setDueOnly((d) => (d === 'overdue' ? '' : 'overdue'));
              setStatus('');
              setPage(1);
            }}
          />
          <StatCard
            label="Due Today"
            value={ps.dueTodayCount}
            tone="warning"
            onClick={() => {
              setDueOnly((d) => (d === 'today' ? '' : 'today'));
              setStatus('');
              setPage(1);
            }}
          />
          <StatCard
            label="Upcoming Due"
            value={ps.upcomingDueCount}
            tone="neutral"
            onClick={() => {
              setDueOnly((d) => (d === 'upcoming' ? '' : 'upcoming'));
              setStatus('');
              setPage(1);
            }}
          />
        </div>
      )}

      {/* Filter Bar */}
      <Card className="card-pad space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
          <input
            className="input text-sm lg:col-span-2"
            placeholder="Search bill #, customer name, or phone..."
            aria-label="Search bills"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <select
            className="input text-sm"
            value={locationId}
            onChange={(e) => {
              setLocationId(e.target.value);
              setDepartmentId('');
              setPage(1);
            }}
          >
            <option value="">All Permitted Stores</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} – {l.name}
              </option>
            ))}
          </select>
          <select
          className="input text-sm"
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
            className="input text-sm"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Pending Statuses</option>
            <option value="pending">Pending</option>
            <option value="partially_paid">Partially Paid</option>
            <option value="overdue">Overdue</option>
          </select>
          <select
            className="input text-sm"
            value={dueOnly}
            onChange={(e) => {
              setDueOnly(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Any Due Date</option>
            <option value="overdue">Overdue Only</option>
            <option value="today">Due Today</option>
            <option value="upcoming">Upcoming Due</option>
          </select>
          <select
            className="input text-sm"
            value={employeeId}
            onChange={(e) => {
              setEmployeeId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Employees</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName} ({emp.employeeCode})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ink-500">Bill Date:</span>
            <input type="date" className="input text-xs" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(1); }} />
            <span className="text-ink-500">to</span>
            <input type="date" className="input text-xs" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(1); }} />
            <input
              type="number"
              min="0"
              className="input w-36 text-xs"
              placeholder="Min outstanding ₹"
              value={minOutstanding}
              onChange={(e) => {
                setMinOutstanding(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="flex items-center gap-2">
            <select
              className="input text-xs"
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [col, dir] = e.target.value.split(':');
                setSortBy(col);
                setSortDir(dir === 'asc' ? 'asc' : 'desc');
              }}
            >
              <option value="due_date:asc">Due Date (Earliest First)</option>
              <option value="pending_amount:desc">Highest Outstanding</option>
              <option value="bill_date:desc">Newest Bill Date</option>
              <option value="updated_at:desc">Recently Updated</option>
            </select>
            <button type="button" className="btn-secondary btn-xs" onClick={clearFilters}>
              Clear Filters
            </button>
          </div>
        </div>
      </Card>

      {/* Pending Bills Table */}
      <Card className="overflow-x-auto">
        {loading && !data ? (
          <div className="p-4">
            <Skeleton lines={6} />
          </div>
        ) : (data?.items.length ?? 0) === 0 ? (
          <EmptyState title="No pending bills" description="All matching bills are settled or no pending bills match these filters." />
        ) : (
          <table className="table-base">
            <thead>
              <tr>
                <th>Bill Number</th>
                <th>Bill Date</th>
                <th>Customer Name</th>
                {perms?.canView && <th>Phone Number</th>}
                <th>Store</th>
                <th>Section</th>
                <th>Employee</th>
                <th>Total</th>
                <th>Paid</th>
                <th>Pending</th>
                <th>Due Date</th>
                <th>Last Payment</th>
                <th>Status</th>
                <th>Attachments</th>
                {perms?.canView && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {data?.items.map((b) => (
                <tr key={b.id}>
                  <td className="font-mono font-semibold text-brand-700">
                    {perms?.canView ? (
                      <Link to={`/billing/${b.id}`} className="hover:underline">
                        {b.billNumber}
                      </Link>
                    ) : b.billNumber}
                  </td>
                  <td className="whitespace-nowrap">{String(b.billDate).slice(0, 10)}</td>
                  <td className="font-medium text-ink-900">{b.customerName}</td>
                  {perms?.canView && <td className="whitespace-nowrap">{b.customerPhone ?? '—'}</td>}
                  <td>{b.locationCode}</td>
                  <td className="text-xs">{b.departmentName ?? '—'}</td>
                  <td className="text-xs">{b.employeeName ?? '—'}</td>
                  <td className="whitespace-nowrap font-medium">{formatINR(b.grandTotal)}</td>
                  <td className="whitespace-nowrap text-emerald-700 font-medium">{formatINR(b.paidAmount)}</td>
                  <td className="whitespace-nowrap text-amber-700 font-bold">{formatINR(b.pendingAmount)}</td>
                  <td className="whitespace-nowrap">{String(b.dueDate).slice(0, 10)}</td>
                  <td className="whitespace-nowrap text-xs">
                    {b.lastPaymentDate ? formatDate(b.lastPaymentDate) : '—'}
                  </td>
                  <td>
                    <Badge tone={BILL_STATUS_TONE[b.status]}>{BILL_STATUS_LABEL[b.status]}</Badge>
                  </td>
                  <td className="text-center text-xs">{b.attachmentCount || 0}</td>
                  {perms?.canView && <td>
                    <div className="flex flex-wrap gap-1.5">
                      <Link to={`/billing/${b.id}`} className="btn-secondary btn-xs">
                        View
                      </Link>
                      {perms?.canPay && (
                        <button type="button" className="btn-primary btn-xs" onClick={() => setPayTarget(b)}>
                          Pay
                        </button>
                      )}
                      <Link to={`/billing/${b.id}#history`} className="btn-secondary btn-xs">
                        History
                      </Link>
                    </div>
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 px-4 py-3 text-xs text-ink-600">
            <span>
              Showing {data.items.length ? (page - 1) * pageSize + 1 : 0}–{Math.min(page * pageSize, data.total)} of {data.total} pending bills
            </span>
            <div className="flex items-center gap-2">
              <select
                className="input text-xs"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
              </select>
              <button type="button" className="btn-secondary btn-xs" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={page * pageSize >= data.total}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </Card>

      <CreateEditBillModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={() => void load()}
        locations={locations}
        employees={employees}
        sections={sections}
        uploadSectionIds={options.uploadSectionIds}
        defaultSectionId={options.defaultSectionId}
      />

      <UploadBillModal open={uploadOpen} onClose={() => setUploadOpen(false)} onSaved={() => void load()} options={options} />

      <PayBillModal
        bill={payTarget}
        onClose={() => setPayTarget(null)}
        onPaid={() => void load()}
      />
    </div>
  );
}
