import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Skeleton, Tabs } from '../components/ui';
import TransitTab from './stock/TransitTab';
import { SendForm } from './stock/transfers';

type TabKey = 'ledger' | 'transactions' | 'transit' | 'reports';
type EntryModalType = 'opening' | 'inward' | 'opened' | 'outward' | 'damaged' | null;

interface DailyStockRecord {
  id: number;
  stockDate: string;
  locationId: number;
  locationName: string;
  locationCode: string;
  departmentId: number;
  departmentName: string;
  sectionId: number | null;
  sectionName: string | null;
  unit: string;
  openingStockBalance: number;
  openingStockDate: string;
  prevClosingBalance: number;
  inwardQty: number;
  cartonsReceived: number;
  cartonsOpened: number;
  itemsOpenedFromCartons: number;
  outwardQty: number;
  damagedQty: number;
  closingStock: number;
  verificationStatus: string;
  verifiedByName: string | null;
}

interface DashboardResponse {
  date: string;
  summary: {
    openingStock: number;
    inwardQty: number;
    cartonsReceived: number;
    cartonsOpened: number;
    itemsOpenedFromCartons: number;
    outwardQty: number;
    damagedQty: number;
    closingStock: number;
    pendingVerification: number;
  };
  records: DailyStockRecord[];
}

interface TransactionItem {
  id: number;
  stockDate: string;
  locationName: string;
  departmentName: string;
  sectionName: string | null;
  txType: string;
  quantity: number;
  cartonsCount: number;
  unit: string;
  supplierName: string | null;
  referenceNo: string | null;
  destinationName: string | null;
  damageReason: string | null;
  remarks: string | null;
  isCorrection: boolean;
  createdByName: string;
  createdAt: string;
}

interface ReportResponse {
  from: string;
  to: string;
  daily: DailyStockRecord[];
  departmentWise: Array<{
    departmentName: string;
    locationName: string;
    opening: number;
    inward: number;
    cartonsReceived: number;
    cartonsOpened: number;
    outward: number;
    damaged: number;
    closing: number;
  }>;
  locationWise: Array<{
    locationName: string;
    opening: number;
    inward: number;
    cartonsReceived: number;
    cartonsOpened: number;
    outward: number;
    damaged: number;
    closing: number;
  }>;
}

interface OrgOption {
  id: number;
  name: string;
  locationId?: number | null;
  departmentId?: number | null;
}

interface HeadUnit { sectionId: number | null; departmentId: number | null; locationId: number }

export default function DepartmentStock() {
  useDocumentTitle('Department Stock Management');
  const { user, has } = useAuth();
  const { toast } = useToast();

  const canVerify =
    has('stock.verify') ||
    user?.roleSlug === 'super_admin' ||
    user?.roleSlug === 'store_manager' ||
    user?.roleSlug === 'assistant_store_manager' ||
    (user?.roleLevel ?? 0) >= 48;

  const [tab, setTab] = useState<TabKey>('ledger');
  const [params] = useSearchParams();
  // Notifications open the Transit tab directly, also when this page is already open.
  const wanted = params.get('tab');
  useEffect(() => { if (wanted === 'transit') setTab('transit'); }, [wanted]);
  const [date, setDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [fromDate, setFromDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [toDate, setToDate] = useState(() => todayDateString());

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [sections, setSections] = useState<OrgOption[]>([]);

  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [transactions, setTransactions] = useState<TransactionItem[]>([]);
  const [reports, setReports] = useState<ReportResponse | null>(null);

  const [modalType, setModalType] = useState<EntryModalType>(null);
  const [formLocId, setFormLocId] = useState('');
  const [formDeptId, setFormDeptId] = useState('');
  const [formSecId, setFormSecId] = useState('');
  const [formUnit, setFormUnit] = useState('pcs');

  // A section head records stock for a section of their own, never for the whole department.
  const [mySections, setMySections] = useState<HeadUnit[] | null>(null);
  const isHead = Boolean(user?.isSectionHead);
  useEffect(() => {
    if (!isHead) return;
    api.get<{ units: HeadUnit[] }>('/store-org/my-section').then(({ units }) => {
      if (units.length === 0 || units.some((u) => !u.sectionId)) return;
      setMySections(units);
      setFormDeptId(String(units[0].departmentId ?? ''));
      setFormSecId(String(units[0].sectionId));
    }).catch(() => {});
  }, [isHead]);

  useEffect(() => {
    Promise.all([
      api.get<{ locations: OrgOption[] }>('/store-org/locations'),
      api.get<{ departments: OrgOption[] }>('/store-org/departments'),
      api.get<{ sections: OrgOption[] }>('/store-org/sections'),
    ])
      .then(([l, d, s]) => {
        setLocations(l.locations);
        setDepartments(d.departments);
        setSections(s.sections);
        if (l.locations.length > 0) setFormLocId(String(l.locations[0].id));
      })
      .catch(() => {});
  }, []);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ date });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      const res = await api.get<DashboardResponse>(`/department-stock/dashboard?${qs.toString()}`);
      setDashboard(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [date, locationId, departmentId]);

  const loadTransactions = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from: fromDate, to: toDate });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      const res = await api.get<{ transactions: TransactionItem[] }>(`/department-stock/transactions?${qs.toString()}`);
      setTransactions(res.transactions);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [fromDate, toDate, locationId, departmentId, toast]);

  const loadReports = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from: fromDate, to: toDate });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      const res = await api.get<ReportResponse>(`/department-stock/reports?${qs.toString()}`);
      setReports(res);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [fromDate, toDate, locationId, departmentId, toast]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (tab === 'transactions') void loadTransactions();
    if (tab === 'reports') void loadReports();
  }, [tab, loadTransactions, loadReports]);

  // A parcel sent, received or cancelled anywhere changes the totals on this page too.
  useSocketEvent('mall:updated', (p) => {
    if ((p as { module?: string } | undefined)?.module !== 'stock_transfer') return;
    void loadDashboard();
    if (tab === 'transactions') void loadTransactions();
    if (tab === 'reports') void loadReports();
  });

  const handleEntrySubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!modalType) return;
    const fd = new FormData(e.currentTarget);
    const base = {
      stockDate: date,
      locationId: Number(formLocId),
      departmentId: Number(formDeptId),
      sectionId: formSecId ? Number(formSecId) : null,
      unit: formUnit || 'pcs',
      remarks: String(fd.get('remarks') || '') || null,
    };

    setBusy(true);
    try {
      if (modalType === 'opening') {
        await api.post('/department-stock/opening', {
          ...base,
          openingQuantity: Number(fd.get('openingQuantity')),
        });
      } else if (modalType === 'inward') {
        await api.post('/department-stock/inward', {
          ...base,
          itemsReceived: Number(fd.get('itemsReceived')),
          cartonsReceived: Number(fd.get('cartonsReceived')),
          supplierName: String(fd.get('supplierName')),
          referenceNo: String(fd.get('referenceNo')),
          evidenceUrl: String(fd.get('evidenceUrl') || '') || null,
        });
      } else if (modalType === 'opened') {
        await api.post('/department-stock/opened', {
          ...base,
          cartonsOpened: Number(fd.get('cartonsOpened')),
          itemsTakenOut: Number(fd.get('itemsTakenOut') || 0),
        });
      } else if (modalType === 'outward') {
        await api.post('/department-stock/outward', {
          ...base,
          quantity: Number(fd.get('quantity')),
          destinationName: String(fd.get('destinationName') || '') || null,
          referenceNo: String(fd.get('referenceNo')),
        });
      } else if (modalType === 'damaged') {
        await api.post('/department-stock/damaged', {
          ...base,
          quantity: Number(fd.get('quantity')),
          damageReason: String(fd.get('damageReason')),
          evidenceUrl: String(fd.get('evidenceUrl') || '') || null,
        });
      }
      toast('Stock entry recorded.', 'success');
      setModalType(null);
      await loadDashboard();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async (kind: 'excel' | 'pdf') => {
    const qs = new URLSearchParams({ from: fromDate, to: toDate });
    if (locationId) qs.set('locationId', locationId);
    if (departmentId) qs.set('departmentId', departmentId);
    try {
      await downloadFile(
        `/department-stock/export/${kind}?${qs.toString()}`,
        kind === 'excel' ? `department-stock-${fromDate}.xlsx` : `department-stock-${fromDate}.pdf`,
      );
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const s = dashboard?.summary;

  const placeFields = (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Store Location" required>
        <select className="input" value={formLocId} onChange={(e) => { setFormLocId(e.target.value); setFormDeptId(''); setFormSecId(''); }} required>
          <option value="" disabled>Select store</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </select>
      </Field>
      <Field label="Department" required>
        <select className="input" value={formDeptId} onChange={(e) => { setFormDeptId(e.target.value); setFormSecId(''); }} required>
          <option value="" disabled>Select department</option>
          {departments.filter((d) => !formLocId || !d.locationId || String(d.locationId) === formLocId).map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </Field>
      <Field label={mySections ? 'Section' : 'Section (optional)'} required={Boolean(mySections)}>
        <select className="input" value={formSecId} onChange={(e) => setFormSecId(e.target.value)} required={Boolean(mySections)}>
          <option value="">{mySections ? 'Choose your section' : 'All sections'}</option>
          {sections.filter((s) => !mySections || mySections.some((m) => m.sectionId === s.id)).filter((s) => !formDeptId || String(s.departmentId) === formDeptId).map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      </Field>
      <Field label="Unit" required>
        <input className="input" value={formUnit} onChange={(e) => setFormUnit(e.target.value)} required />
      </Field>
    </div>
  );
  const entryForm = (
    <form onSubmit={handleEntrySubmit} className="space-y-3">
      {modalType !== 'outward' && placeFields}

      {modalType === 'opening' && (
        <Field label="Opening Quantity Available" required>
          <input name="openingQuantity" type="number" step="0.01" min="0" className="input" required />
        </Field>
      )}

      {modalType === 'inward' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Items Received" required>
            <input name="itemsReceived" type="number" step="0.01" min="0" className="input" required />
          </Field>
          <Field label="Cartons Received" required>
            <input name="cartonsReceived" type="number" min="0" className="input" required />
          </Field>
          <Field label="Supplier Name" required>
            <input name="supplierName" className="input" required minLength={2} />
          </Field>
          <Field label="Invoice / Reference No." required>
            <input name="referenceNo" className="input" required minLength={2} />
          </Field>
          <Field label="Invoice Document URL (optional)">
            <input name="evidenceUrl" className="input" placeholder="https://..." />
          </Field>
        </div>
      )}

      {modalType === 'opened' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Cartons / Packages Opened" required>
            <input name="cartonsOpened" type="number" min="0" className="input" required />
          </Field>
          <Field label="Items Taken Out of Cartons">
            <input name="itemsTakenOut" type="number" step="0.01" min="0" defaultValue="0" className="input" />
          </Field>
        </div>
      )}

      {modalType === 'outward' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Quantity Transferred Out" required>
            <input name="quantity" type="number" step="0.01" min="0.01" className="input" required />
          </Field>
          <Field label="Transfer Reference No." required>
            <input name="referenceNo" className="input" required minLength={2} />
          </Field>
          <Field label="Destination Department / Warehouse" required>
            <input name="destinationName" className="input" required />
          </Field>
        </div>
      )}

      {modalType === 'damaged' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Damaged Quantity" required>
            <input name="quantity" type="number" step="0.01" min="0.01" className="input" required />
          </Field>
          <Field label="Damage Reason" required>
            <input name="damageReason" className="input" required minLength={2} />
          </Field>
          <Field label="Photo Evidence URL (optional)">
            <input name="evidenceUrl" className="input" placeholder="https://..." />
          </Field>
        </div>
      )}

      <Field label="Remarks">
        <input name="remarks" className="input" placeholder="Optional remarks..." />
      </Field>

      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-secondary" onClick={() => setModalType(null)}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save Entry'}
        </button>
      </div>
    </form>
  );

  return (
    <div className="touch space-y-5">
      <PageHeader
        title="Department-Wise Daily Stock"
        description="Track Opening Stock Balance, Stock Inward, Stock Opened (cartons opened tracked separately), Outward, Damaged, and Closing Stock."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Stock date" />
            <select className="input w-40" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All Stores</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <select className="input w-44" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">All Departments</option>
              {departments
                .filter((d) => !locationId || !d.locationId || String(d.locationId) === locationId)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>
          </div>
        }
      />

      {error && (
        <div role="alert">
          <Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>
        </div>
      )}

      {/* Dashboard KPI Cards */}
      {s && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-500">Opening Stock</div>
            <div className="text-lg font-bold text-ink-900">{s.openingStock}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-emerald-700">Inward Qty</div>
            <div className="text-lg font-bold text-emerald-700">{s.inwardQty}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-600">Cartons Recv</div>
            <div className="text-lg font-bold text-ink-900">{s.cartonsReceived}</div>
          </Card>
          <Card className="card-pad text-center border-brand-200 bg-brand-50/40">
            <div className="text-xs text-brand-700">Cartons Opened</div>
            <div className="text-lg font-bold text-brand-700">{s.cartonsOpened}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-amber-700">Outward Qty</div>
            <div className="text-lg font-bold text-amber-700">{s.outwardQty}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-red-700">Damaged Qty</div>
            <div className="text-lg font-bold text-red-700">{s.damagedQty}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-900 font-semibold">Closing Stock</div>
            <div className="text-lg font-bold text-ink-900">{s.closingStock}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-amber-700">Pending Verify</div>
            <div className="text-lg font-bold text-amber-700">{s.pendingVerification}</div>
          </Card>
        </div>
      )}

      {/* Action Buttons */}
      <Card className="card-pad flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary text-xs" onClick={() => setModalType('opening')}>
            + Opening Balance
          </button>
          <button type="button" className="btn-primary text-xs" onClick={() => setModalType('inward')}>
            + Stock Inward
          </button>
          <button type="button" className="btn-secondary text-xs" onClick={() => setModalType('opened')}>
            + Stock Opened (Cartons)
          </button>
          <button type="button" className="btn-secondary text-xs" onClick={() => setModalType('outward')}>
            + Stock Outward
          </button>
          <button type="button" className="btn-secondary text-xs text-red-700" onClick={() => setModalType('damaged')}>
            + Damaged Stock
          </button>
        </div>
        <span className="text-xs text-ink-500">
          Closing = Opening + Inward − Outward − Damaged (Stock Opened is tracked separately)
        </span>
      </Card>

      <Tabs
        tabs={[
          { value: 'ledger', label: 'Daily Ledger', count: dashboard?.records.length },
          { value: 'transactions', label: 'Transaction History' },
          { value: 'transit', label: 'Transit' },
          { value: 'reports', label: 'Reports & Export' },
        ]}
        value={tab}
        onChange={(v) => setTab(v as TabKey)}
      />

      {tab === 'ledger' && (
        <Card className="overflow-x-auto">
          {loading ? (
            <div className="p-4">
              <Skeleton className="h-28 w-full" />
            </div>
          ) : (
            <table className="table-base">
              <thead>
                <tr>
                  <th>Store / Dept</th>
                  <th>Unit</th>
                  <th>Opening</th>
                  <th>Inward (Ctns)</th>
                  <th>Stock Opened (Ctns)</th>
                  <th>Outward</th>
                  <th>Damaged</th>
                  <th>Closing</th>
                  <th>Status</th>
                  {canVerify && <th>Verify</th>}
                </tr>
              </thead>
              <tbody>
                {(dashboard?.records ?? []).map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="font-medium">{r.departmentName}</div>
                      <div className="text-xs text-ink-500">
                        {r.locationName} {r.sectionName ? `· ${r.sectionName}` : ''}
                      </div>
                    </td>
                    <td>{r.unit}</td>
                    <td>{r.openingStockBalance}</td>
                    <td className="text-emerald-700">
                      {r.inwardQty} ({r.cartonsReceived})
                    </td>
                    <td className="text-brand-700 font-medium">
                      {r.cartonsOpened} ctns ({r.itemsOpenedFromCartons} pcs)
                    </td>
                    <td className="text-amber-700">{r.outwardQty}</td>
                    <td className="text-red-700">{r.damagedQty}</td>
                    <td className="font-bold">{r.closingStock}</td>
                    <td>
                      <Badge
                        tone={
                          r.verificationStatus === 'verified'
                            ? 'success'
                            : r.verificationStatus === 'rejected'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {r.verificationStatus}
                      </Badge>
                    </td>
                    {canVerify && (
                      <td>
                        {r.verificationStatus === 'pending' ? (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              className="text-xs text-emerald-700 hover:underline"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  await api.post(`/department-stock/daily/${r.id}/verify`, { status: 'verified' });
                                  toast('Stock record verified.', 'success');
                                  await loadDashboard();
                                } catch (err) {
                                  toast(errorMessage(err), 'error');
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Verify
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-ink-500">{r.verifiedByName ?? 'Done'}</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!loading && (dashboard?.records.length ?? 0) === 0 && (
            <p className="p-5 text-sm text-ink-500">No stock entries recorded for {date}. Use the buttons above to add an entry.</p>
          )}
        </Card>
      )}

      {tab === 'transactions' && (
        <div className="space-y-3">
          <Card className="card-pad flex flex-wrap items-end gap-3">
            <Field label="From">
              <input type="date" className="input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </Field>
            <Field label="To">
              <input type="date" className="input" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </Field>
            <button type="button" className="btn-primary" onClick={() => void loadTransactions()}>
              Filter
            </button>
          </Card>

          <Card className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Store / Dept</th>
                  <th>Type</th>
                  <th>Qty / Cartons</th>
                  <th>Reference / Supplier / Reason</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((t) => (
                  <tr key={t.id}>
                    <td>{t.stockDate}</td>
                    <td>
                      <div className="font-medium">{t.departmentName}</div>
                      <div className="text-xs text-ink-500">{t.locationName}</div>
                    </td>
                    <td>
                      <Badge tone={t.txType === 'damaged' ? 'danger' : t.txType === 'opened' ? 'brand' : 'neutral'}>
                        {t.txType}
                      </Badge>
                    </td>
                    <td>
                      {t.quantity} {t.unit} {t.cartonsCount > 0 ? `(${t.cartonsCount} ctns)` : ''}
                    </td>
                    <td className="text-xs">
                      {t.referenceNo && <div>Ref: {t.referenceNo}</div>}
                      {t.supplierName && <div>Supplier: {t.supplierName}</div>}
                      {t.destinationName && <div>Dest: {t.destinationName}</div>}
                      {t.damageReason && <div>Reason: {t.damageReason}</div>}
                      {t.remarks && <div className="text-ink-500">{t.remarks}</div>}
                    </td>
                    <td className="text-xs">{t.createdByName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {transactions.length === 0 && <p className="p-5 text-sm text-ink-500">No transactions found.</p>}
          </Card>
        </div>
      )}

      {tab === 'transit' && <TransitTab sections={sections} />}

      {tab === 'reports' && (
        <div className="space-y-4">
          <Card className="card-pad flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="From">
                <input type="date" className="input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              </Field>
              <Field label="To">
                <input type="date" className="input" value={toDate} onChange={(e) => setToDate(e.target.value)} />
              </Field>
              <button type="button" className="btn-primary" onClick={() => void loadReports()}>
                Generate Report
              </button>
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={() => void handleDownload('excel')}>
                Export Excel
              </button>
              <button type="button" className="btn-secondary" onClick={() => void handleDownload('pdf')}>
                Export PDF
              </button>
            </div>
          </Card>

          {reports && (
            <Card className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Store</th>
                    <th>Department</th>
                    <th>Opening</th>
                    <th>Inward</th>
                    <th>Cartons Opened</th>
                    <th>Outward</th>
                    <th>Damaged</th>
                    <th>Closing</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.departmentWise.map((d, i) => (
                    <tr key={i}>
                      <td>{d.locationName}</td>
                      <td className="font-medium">{d.departmentName}</td>
                      <td>{d.opening}</td>
                      <td>{d.inward}</td>
                      <td>{d.cartonsOpened}</td>
                      <td>{d.outward}</td>
                      <td>{d.damaged}</td>
                      <td className="font-bold">{d.closing}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      )}

      {/* Entry Modal */}
      <Modal
        className="touch"
        open={modalType !== null}
        onClose={() => setModalType(null)}
        title={
          modalType === 'opening'
            ? 'Record Opening Stock Balance'
            : modalType === 'inward'
              ? 'Record Stock Inward'
              : modalType === 'opened'
                ? 'Record Stock Opened (Cartons)'
                : modalType === 'outward'
                  ? 'Record Stock Outward'
                  : 'Record Damaged Stock'
        }
      >
        {modalType === 'outward' && (
          <div className="space-y-4">
            {placeFields}
            <SendForm
              origin={formLocId && formDeptId ? { locationId: Number(formLocId), departmentId: Number(formDeptId), sectionId: Number(formSecId) || null } : null}
              unit={formUnit || 'pcs'}
              notToday={date !== todayDateString()}
              onCancel={() => setModalType(null)}
              onSent={(message) => { toast(message, 'success'); setModalType(null); setTab('transit'); void loadDashboard(); }}
              outside={entryForm}
            />
          </div>
        )}
        {modalType !== null && modalType !== 'outward' && entryForm}
      </Modal>
    </div>
  );
}
