import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton } from '../../components/ui';
import ExcelImportModal from '../../components/ExcelImportModal';
import AddStockGrid, { type StockStructure } from './stock/AddStockGrid';

interface StockItem {
  id: number;
  locationId: number;
  locationCode: string;
  locationName: string;
  floorId: number | null;
  floorName: string;
  departmentName: string | null;
  sectionName: string | null;
  sku: string;
  name: string;
  category: string;
  brand: string | null;
  unit: string;
  openingQty: number;
  receivedQty: number;
  issuedQty: number;
  adjustedQty: number;
  currentQty: number;
  unitPrice: number;
  stockValue: number;
  reorderLevel: number;
  isLowStock: boolean;
}

interface MovementRow {
  id: number;
  sku: string;
  itemName: string;
  locationCode: string;
  movementType: string;
  quantity: number;
  balanceAfter: number;
  referenceNo: string | null;
  notes: string | null;
  createdByName: string | null;
  createdAt: string;
}

/** Store, floor, department and section, leaving out what is not set. */
const placeOf = (item: StockItem) => [item.locationCode, item.floorName, item.departmentName, item.sectionName].filter(Boolean).join(' · ');

function formatINR(val: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(val);
}

export default function StockManagement() {
  const toast = useToast();
  const { has } = useAuth();
  const canManage = has('stock.manage');
  const [tab, setTab] = useState<'items' | 'movements'>('items');
  const [structure, setStructure] = useState<StockStructure | null>(null);
  const [items, setItems] = useState<StockItem[]>([]);
  const [summary, setSummary] = useState({ totalItems: 0, totalQty: 0, totalValue: 0, lowStockCount: 0 });
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [movTarget, setMovTarget] = useState<StockItem | null>(null);
  const [movForm, setMovForm] = useState({
    movementType: 'received' as 'received' | 'issued' | 'adjustment',
    quantity: '',
    referenceNo: '',
    notes: '',
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<StockStructure>('/mall/structure').then((res) => {
      setStructure(res);
    }).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (locationId) params.set('locationId', locationId);
      if (floorId) params.set('floorId', floorId);
      if (lowStockOnly) params.set('lowStockOnly', 'true');
      const res = await api.get<{ summary: typeof summary; items: StockItem[] }>(`/mall/stock?${params.toString()}`);
      setItems(res.items);
      setSummary(res.summary);
      if (tab === 'movements') {
        const mRes = await api.get<{ movements: MovementRow[] }>('/mall/stock/movements');
        setMovements(mRes.movements);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [search, locationId, floorId, lowStockOnly, tab, toast]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);

  const handleMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movTarget) return;
    setBusy(true);
    try {
      await api.post(`/mall/stock/${movTarget.id}/movement`, {
        movementType: movForm.movementType,
        quantity: Number(movForm.quantity),
        referenceNo: movForm.referenceNo || undefined,
        notes: movForm.notes || undefined,
      });
      toast.success('Stock movement recorded.');
      setMovTarget(null);
      setMovForm({ movementType: 'received', quantity: '', referenceNo: '', notes: '' });
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (addOpen && structure) {
    return (
      <div className="touch w-full">
        <PageHeader title="Add stock items" description="Enter or paste many items at once. They are saved together." />
        <AddStockGrid structure={structure} onClose={() => setAddOpen(false)} onSaved={() => { setAddOpen(false); setTab('items'); void load(); }} />
      </div>
    );
  }

  return (
    <div className="touch w-full space-y-4">
      <PageHeader
        title="Stock Management"
        description="Real-time inventory tracking, stock valuation, movements, and low-stock alerts."
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" className={tab === 'items' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setTab('items')}>Stock Master</button>
            <button type="button" className={tab === 'movements' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setTab('movements')}>Movement History</button>
            {canManage && <button type="button" className="btn-secondary btn-sm" onClick={() => setImportOpen(true)}>Import Excel</button>}
            {canManage && <button type="button" className="btn-primary btn-sm" disabled={!structure} onClick={() => setAddOpen(true)}>+ Add stock items</button>}
          </div>
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="card-pad border-l-4 border-l-brand-700">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total SKUs</p>
          <p className="mt-1 text-lg font-bold [overflow-wrap:anywhere] sm:text-2xl text-brand-900">{summary.totalItems}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-emerald-600">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total Quantity</p>
          <p className="mt-1 text-lg font-bold [overflow-wrap:anywhere] sm:text-2xl text-emerald-700">{summary.totalQty}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-[#c9a227]">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Stock Valuation</p>
          <p className="mt-1 text-lg font-bold [overflow-wrap:anywhere] sm:text-2xl text-brand-900">{formatINR(summary.totalValue)}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-red-500">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Low-Stock Alerts</p>
          <p className="mt-1 text-lg font-bold [overflow-wrap:anywhere] sm:text-2xl text-red-600">{summary.lowStockCount}</p>
        </Card>
      </div>

      {tab === 'items' ? (
        <>
          <Card className="card-pad">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <input className="input" placeholder="Search SKU, product, category or brand" value={search} onChange={(e) => setSearch(e.target.value)} />
              <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                <option value="">All Permitted Locations</option>
                {structure?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
              </select>
              <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
                <option value="">All Floors</option>
                {structure?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <label className="flex items-center gap-2 text-sm font-medium text-ink-700">
                <input type="checkbox" checked={lowStockOnly} onChange={(e) => setLowStockOnly(e.target.checked)} />
                Low-stock items only
              </label>
            </div>
          </Card>

          <Card>
            {loading ? (
              <div className="p-5"><Skeleton lines={6} /></div>
            ) : items.length === 0 ? (
              <EmptyState title="No stock items found" description="Add a stock item or adjust your filters." />
            ) : (
              <>
              <ul className="divide-y divide-ink-100 md:hidden">
                {items.map((item) => (
                  <li key={item.id} className="space-y-2 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink-900 [overflow-wrap:anywhere]">{item.name}</p>
                        <p className="font-mono text-xs text-brand-800 [overflow-wrap:anywhere]">{item.sku}</p>
                      </div>
                      {item.isLowStock && <Badge tone="danger" className="shrink-0">Low Stock</Badge>}
                    </div>
                    <p className="text-xs text-ink-500">{[item.category, item.brand].filter(Boolean).join(' · ')}</p>
                    <p className="text-xs text-ink-500">{placeOf(item)}</p>
                    <div className="flex items-end justify-between gap-3">
                      <p className="text-sm tabular-nums"><span className="font-bold">{item.currentQty} {item.unit}</span><span className="block text-xs text-ink-500">{formatINR(item.stockValue)}</span></p>
                      {canManage && <button type="button" className="btn-secondary btn-sm" onClick={() => setMovTarget(item)}>Adjust / Move</button>}
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Item Name</th>
                      <th>Category</th>
                      <th>Location</th>
                      <th className="text-right">Opening</th>
                      <th className="text-right">Received</th>
                      <th className="text-right">Issued</th>
                      <th className="text-right">Current</th>
                      <th className="text-right">Value</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.id}>
                        <td className="font-mono font-semibold text-brand-800">{item.sku}</td>
                        <td>
                          <p className="font-semibold text-ink-900">{item.name}</p>
                          {item.brand && <p className="text-xs text-ink-500">{item.brand}</p>}
                          {item.isLowStock && <Badge tone="danger" className="mt-0.5">Low Stock</Badge>}
                        </td>
                        <td>{item.category}</td>
                        <td>{placeOf(item)}</td>
                        <td className="text-right">{item.openingQty}</td>
                        <td className="text-right text-emerald-700">+{item.receivedQty}</td>
                        <td className="text-right text-red-600">-{item.issuedQty}</td>
                        <td className="text-right font-bold">{item.currentQty} {item.unit}</td>
                        <td className="text-right font-semibold">{formatINR(item.stockValue)}</td>
                        <td className="text-right">
                          {canManage && (
                            <button type="button" className="btn-secondary btn-sm" onClick={() => setMovTarget(item)}>
                              Adjust / Move
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </Card>
        </>
      ) : (
        <Card>
          {movements.length === 0 ? (
            <EmptyState title="No stock movements recorded" description="Stock receipts, issues, and adjustments appear here." />
          ) : (
            <>
            <ul className="divide-y divide-ink-100 md:hidden">
              {movements.map((m) => (
                <li key={m.id} className="space-y-1 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 font-semibold text-ink-900 [overflow-wrap:anywhere]">{m.itemName}</p>
                    <Badge tone="neutral" className="shrink-0">{m.movementType}</Badge>
                  </div>
                  <p className="font-mono text-xs [overflow-wrap:anywhere]">{m.sku} · {m.locationCode}</p>
                  <p className="text-sm tabular-nums">Quantity <b>{m.quantity}</b>, balance <b>{m.balanceAfter}</b></p>
                  <p className="text-xs text-ink-500">{[m.referenceNo, m.createdByName].filter(Boolean).join(' · ')}</p>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Item</th>
                    <th>Location</th>
                    <th>Type</th>
                    <th className="text-right">Qty</th>
                    <th className="text-right">Balance After</th>
                    <th>Reference</th>
                    <th>By</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m) => (
                    <tr key={m.id}>
                      <td className="font-mono font-semibold">{m.sku}</td>
                      <td>{m.itemName}</td>
                      <td>{m.locationCode}</td>
                      <td><Badge tone="neutral">{m.movementType}</Badge></td>
                      <td className="text-right font-semibold">{m.quantity}</td>
                      <td className="text-right font-bold">{m.balanceAfter}</td>
                      <td>{m.referenceNo ?? '—'}</td>
                      <td>{m.createdByName ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </Card>
      )}

      {/* Stock Movement Modal */}
      <Modal className="touch" open={Boolean(movTarget)} onClose={() => setMovTarget(null)} title={movTarget ? `Stock Movement · ${movTarget.name}` : 'Stock Movement'}>
        <form onSubmit={handleMovement} className="space-y-3">
          <Field label="Movement Type" required>
            <select className="input" value={movForm.movementType} onChange={(e) => setMovForm((s) => ({ ...s, movementType: e.target.value as 'received' | 'issued' | 'adjustment' }))}>
              <option value="received">Stock Received (+)</option>
              <option value="issued">Stock Issued (-)</option>
              <option value="adjustment">Stock Adjustment (+/-)</option>
            </select>
          </Field>
          <Field label="Quantity" required>
            <input type="number" step="0.01" className="input" value={movForm.quantity} onChange={(e) => setMovForm((s) => ({ ...s, quantity: e.target.value }))} required />
          </Field>
          <Field label="Reference / GRN Number">
            <input className="input" value={movForm.referenceNo} onChange={(e) => setMovForm((s) => ({ ...s, referenceNo: e.target.value }))} />
          </Field>
          <Field label="Notes">
            <input className="input" value={movForm.notes} onChange={(e) => setMovForm((s) => ({ ...s, notes: e.target.value }))} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setMovTarget(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Movement'}</button>
          </div>
        </form>
      </Modal>
      <ExcelImportModal
        open={importOpen}
        type="stock"
        locations={structure?.locations ?? []}
        onClose={() => setImportOpen(false)}
        onImported={() => void load()}
      />
    </div>
  );
}
