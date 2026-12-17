import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton } from '../../components/ui';
import ExcelImportModal from '../../components/ExcelImportModal';

interface SaleRow {
  id: number;
  locationCode: string;
  locationName: string;
  floorName: string;
  billNumber: string;
  saleDateFormatted: string;
  customerName: string | null;
  customerPhone: string | null;
  paymentMethod: string;
  amount: number;
  discountAmount: number;
  netAmount: number;
  itemsCount: number;
  enteredByName: string | null;
}

interface StructureData {
  floors: { id: number; name: string }[];
  locations: { id: number; code: string; name: string }[];
}

function formatINR(val: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(val);
}

export default function SalesManagement() {
  const toast = useToast();
  const [structure, setStructure] = useState<StructureData | null>(null);
  const [entries, setEntries] = useState<SaleRow[]>([]);
  const [summary, setSummary] = useState({ billCount: 0, totalAmount: 0, totalDiscount: 0, totalNetAmount: 0, totalItems: 0 });
  const [loading, setLoading] = useState(true);

  const [fromDate, setFromDate] = useState(() => todayDateString());
  const [toDate, setToDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [search, setSearch] = useState('');

  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    locationId: '',
    floorId: '',
    billNumber: '',
    saleDate: todayDateString(),
    customerName: '',
    customerPhone: '',
    paymentMethod: 'cash' as 'cash' | 'card' | 'upi' | 'credit' | 'mixed',
    amount: '',
    discountAmount: '0',
    itemsCount: '1',
    notes: '',
  });

  useEffect(() => {
    api.get<StructureData>('/mall/structure').then((res) => {
      setStructure(res);
      if (res.locations.length > 0) {
        setForm((f) => ({ ...f, locationId: String(res.locations[0].id) }));
      }
    }).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);
      if (locationId) params.set('locationId', locationId);
      if (floorId) params.set('floorId', floorId);
      if (paymentMethod) params.set('paymentMethod', paymentMethod);
      if (search.trim()) params.set('search', search.trim());
      const res = await api.get<{ summary: typeof summary; entries: SaleRow[] }>(`/mall/sales?${params.toString()}`);
      setEntries(res.entries);
      setSummary(res.summary);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, locationId, floorId, paymentMethod, search, toast]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/mall/sales', {
        locationId: form.locationId ? Number(form.locationId) : undefined,
        floorId: form.floorId ? Number(form.floorId) : null,
        billNumber: form.billNumber,
        saleDate: form.saleDate,
        customerName: form.customerName || undefined,
        customerPhone: form.customerPhone || undefined,
        paymentMethod: form.paymentMethod,
        amount: Number(form.amount),
        discountAmount: Number(form.discountAmount) || 0,
        itemsCount: Number(form.itemsCount) || 1,
        notes: form.notes || undefined,
      });
      toast.success('Sales entry recorded.');
      setAddOpen(false);
      setForm((f) => ({ ...f, billNumber: '', customerName: '', customerPhone: '', amount: '', discountAmount: '0', itemsCount: '1', notes: '' }));
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      <PageHeader
        title="Sales Management"
        description="Record bills, track daily sales totals, and filter transactions across locations and floors."
        actions={
          <div className="flex gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={() => setImportOpen(true)}>
              Import Excel
            </button>
            <button type="button" className="btn-primary btn-sm" onClick={() => setAddOpen(true)}>
              + New Sale Entry
            </button>
          </div>
        }
      />

      {/* Summary Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="card-pad border-l-4 border-l-brand-700">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total Bills</p>
          <p className="mt-1 text-2xl font-bold text-brand-900">{summary.billCount}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-emerald-600">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Net Sales</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">{formatINR(summary.totalNetAmount)}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-[#c9a227]">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Gross Amount</p>
          <p className="mt-1 text-2xl font-bold text-brand-900">{formatINR(summary.totalAmount)}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-amber-500">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total Items Sold</p>
          <p className="mt-1 text-2xl font-bold text-amber-700">{summary.totalItems}</p>
        </Card>
      </div>

      {/* Filters */}
      <Card className="card-pad">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <label className="label">From Date</label>
            <input type="date" className="input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </div>
          <div>
            <label className="label">To Date</label>
            <input type="date" className="input" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>
          <div>
            <label className="label">Location</label>
            <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All Permitted</option>
              {structure?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Floor</label>
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">All Floors</option>
              {structure?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Payment</label>
            <select className="input" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
              <option value="">All Methods</option>
              <option value="cash">Cash</option>
              <option value="card">Card</option>
              <option value="upi">UPI</option>
              <option value="credit">Credit</option>
              <option value="mixed">Mixed</option>
            </select>
          </div>
          <div>
            <label className="label">Search</label>
            <input className="input" placeholder="Bill # or Customer…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </Card>

      {/* Sales Table */}
      <Card>
        {loading ? (
          <div className="p-5"><Skeleton lines={6} /></div>
        ) : entries.length === 0 ? (
          <EmptyState title="No sales entries found" description="Record a sale or adjust your date/location filters." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Bill Number</th>
                  <th>Location / Floor</th>
                  <th>Customer</th>
                  <th>Payment</th>
                  <th className="text-right">Items</th>
                  <th className="text-right">Gross</th>
                  <th className="text-right">Discount</th>
                  <th className="text-right">Net Amount</th>
                  <th>Entered By</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((s) => (
                  <tr key={s.id}>
                    <td>{s.saleDateFormatted}</td>
                    <td className="font-mono font-semibold text-brand-800">{s.billNumber}</td>
                    <td>{s.locationCode} · {s.floorName}</td>
                    <td>{s.customerName || 'Walk-in'}{s.customerPhone ? ` (${s.customerPhone})` : ''}</td>
                    <td><Badge tone="neutral">{s.paymentMethod}</Badge></td>
                    <td className="text-right">{s.itemsCount}</td>
                    <td className="text-right">{formatINR(s.amount)}</td>
                    <td className="text-right text-ink-500">{formatINR(s.discountAmount)}</td>
                    <td className="text-right font-bold text-emerald-700">{formatINR(s.netAmount)}</td>
                    <td>{s.enteredByName ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* New Sale Modal */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Record New Sale">
        <form onSubmit={handleCreate} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Location" required>
              <select className="input" value={form.locationId} onChange={(e) => setForm((f) => ({ ...f, locationId: e.target.value }))} required>
                {structure?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
              </select>
            </Field>
            <Field label="Floor">
              <select className="input" value={form.floorId} onChange={(e) => setForm((f) => ({ ...f, floorId: e.target.value }))}>
                <option value="">All Floors</option>
                {structure?.floors.map((fl) => <option key={fl.id} value={fl.id}>{fl.name}</option>)}
              </select>
            </Field>
            <Field label="Bill / Reference Number" required>
              <input className="input" value={form.billNumber} onChange={(e) => setForm((f) => ({ ...f, billNumber: e.target.value }))} required />
            </Field>
            <Field label="Sale Date" required>
              <input type="date" className="input" value={form.saleDate} max={todayDateString()} onChange={(e) => setForm((f) => ({ ...f, saleDate: e.target.value }))} required />
            </Field>
            <Field label="Customer Name">
              <input className="input" value={form.customerName} onChange={(e) => setForm((f) => ({ ...f, customerName: e.target.value }))} />
            </Field>
            <Field label="Customer Phone">
              <input className="input" value={form.customerPhone} onChange={(e) => setForm((f) => ({ ...f, customerPhone: e.target.value }))} />
            </Field>
            <Field label="Payment Method" required>
              <select className="input" value={form.paymentMethod} onChange={(e) => setForm((f) => ({ ...f, paymentMethod: e.target.value as 'cash' | 'card' | 'upi' | 'credit' | 'mixed' }))}>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="upi">UPI</option>
                <option value="credit">Credit</option>
                <option value="mixed">Mixed</option>
              </select>
            </Field>
            <Field label="Items Count" required>
              <input type="number" min="1" className="input" value={form.itemsCount} onChange={(e) => setForm((f) => ({ ...f, itemsCount: e.target.value }))} required />
            </Field>
            <Field label="Gross Amount (INR)" required>
              <input type="number" step="0.01" min="0.01" className="input" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} required />
            </Field>
            <Field label="Discount (INR)">
              <input type="number" step="0.01" min="0" className="input" value={form.discountAmount} onChange={(e) => setForm((f) => ({ ...f, discountAmount: e.target.value }))} />
            </Field>
          </div>
          <Field label="Notes">
            <input className="input" value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setAddOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Sale Entry'}</button>
          </div>
        </form>
      </Modal>
      <ExcelImportModal
        open={importOpen}
        type="sales"
        locations={structure?.locations ?? []}
        onClose={() => setImportOpen(false)}
        onImported={() => void load()}
      />
    </div>
  );
}
