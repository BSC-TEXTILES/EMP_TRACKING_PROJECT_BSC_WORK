import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton } from '../../components/ui';
import ExcelImportModal from '../../components/ExcelImportModal';

interface StockItem {
  id: number;
  locationId: number;
  locationCode: string;
  locationName: string;
  floorId: number | null;
  floorName: string;
  sku: string;
  name: string;
  category: string;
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

interface StructureData {
  floors: { id: number; name: string }[];
  locations: { id: number; code: string; name: string }[];
}

function formatINR(val: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(val);
}

export default function StockManagement() {
  const toast = useToast();
  const [tab, setTab] = useState<'items' | 'movements'>('items');
  const [structure, setStructure] = useState<StructureData | null>(null);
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
  const [newItem, setNewItem] = useState({
    locationId: '',
    floorId: '',
    sku: '',
    name: '',
    category: 'Sarees & Ethnic',
    unit: 'pcs',
    openingQty: '0',
    unitPrice: '0',
    reorderLevel: '5',
  });

  const [movTarget, setMovTarget] = useState<StockItem | null>(null);
  const [movForm, setMovForm] = useState({
    movementType: 'received' as 'received' | 'issued' | 'adjustment',
    quantity: '',
    referenceNo: '',
    notes: '',
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<StructureData>('/mall/structure').then((res) => {
      setStructure(res);
      if (res.locations.length > 0) {
        setNewItem((s) => ({ ...s, locationId: String(res.locations[0].id) }));
      }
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/mall/stock', {
        locationId: newItem.locationId ? Number(newItem.locationId) : undefined,
        floorId: newItem.floorId ? Number(newItem.floorId) : null,
        sku: newItem.sku,
        name: newItem.name,
        category: newItem.category,
        unit: newItem.unit,
        openingQty: Number(newItem.openingQty),
        unitPrice: Number(newItem.unitPrice),
        reorderLevel: Number(newItem.reorderLevel),
      });
      toast.success('Stock item created.');
      setAddOpen(false);
      setNewItem((s) => ({ ...s, sku: '', name: '', openingQty: '0', unitPrice: '0' }));
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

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

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      <PageHeader
        title="Stock Management"
        description="Real-time inventory tracking, stock valuation, movements, and low-stock alerts."
        actions={
          <div className="flex gap-2">
            <button type="button" className={tab === 'items' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setTab('items')}>Stock Master</button>
            <button type="button" className={tab === 'movements' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => setTab('movements')}>Movement History</button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setImportOpen(true)}>Import Excel</button>
            <button type="button" className="btn-primary btn-sm" onClick={() => setAddOpen(true)}>+ Add Stock Item</button>
          </div>
        }
      />

      {/* Summary Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="card-pad border-l-4 border-l-brand-700">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total SKUs</p>
          <p className="mt-1 text-2xl font-bold text-brand-900">{summary.totalItems}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-emerald-600">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total Quantity</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">{summary.totalQty}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-[#c9a227]">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Stock Valuation</p>
          <p className="mt-1 text-2xl font-bold text-brand-900">{formatINR(summary.totalValue)}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-red-500">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Low-Stock Alerts</p>
          <p className="mt-1 text-2xl font-bold text-red-600">{summary.lowStockCount}</p>
        </Card>
      </div>

      {tab === 'items' ? (
        <>
          <Card className="card-pad">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <input className="input" placeholder="Search SKU, product, or category…" value={search} onChange={(e) => setSearch(e.target.value)} />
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
              <div className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Item Name</th>
                      <th>Category</th>
                      <th>Location / Floor</th>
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
                          {item.isLowStock && <Badge tone="danger" className="mt-0.5">Low Stock</Badge>}
                        </td>
                        <td>{item.category}</td>
                        <td>{item.locationCode} · {item.floorName}</td>
                        <td className="text-right">{item.openingQty}</td>
                        <td className="text-right text-emerald-700">+{item.receivedQty}</td>
                        <td className="text-right text-red-600">-{item.issuedQty}</td>
                        <td className="text-right font-bold">{item.currentQty} {item.unit}</td>
                        <td className="text-right font-semibold">{formatINR(item.stockValue)}</td>
                        <td className="text-right">
                          <button type="button" className="btn-secondary btn-sm" onClick={() => setMovTarget(item)}>
                            Adjust / Move
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : (
        <Card>
          {movements.length === 0 ? (
            <EmptyState title="No stock movements recorded" description="Stock receipts, issues, and adjustments appear here." />
          ) : (
            <div className="overflow-x-auto">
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
          )}
        </Card>
      )}

      {/* Add Stock Item Modal */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add Stock Item">
        <form onSubmit={handleCreate} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Location" required>
              <select className="input" value={newItem.locationId} onChange={(e) => setNewItem((s) => ({ ...s, locationId: e.target.value }))} required>
                {structure?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
              </select>
            </Field>
            <Field label="Floor">
              <select className="input" value={newItem.floorId} onChange={(e) => setNewItem((s) => ({ ...s, floorId: e.target.value }))}>
                <option value="">All Floors</option>
                {structure?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </Field>
            <Field label="SKU" required>
              <input className="input" value={newItem.sku} onChange={(e) => setNewItem((s) => ({ ...s, sku: e.target.value }))} required />
            </Field>
            <Field label="Product Name" required>
              <input className="input" value={newItem.name} onChange={(e) => setNewItem((s) => ({ ...s, name: e.target.value }))} required />
            </Field>
            <Field label="Category" required>
              <input className="input" value={newItem.category} onChange={(e) => setNewItem((s) => ({ ...s, category: e.target.value }))} required />
            </Field>
            <Field label="Unit">
              <input className="input" value={newItem.unit} onChange={(e) => setNewItem((s) => ({ ...s, unit: e.target.value }))} />
            </Field>
            <Field label="Opening Quantity" required>
              <input type="number" step="0.01" min="0" className="input" value={newItem.openingQty} onChange={(e) => setNewItem((s) => ({ ...s, openingQty: e.target.value }))} required />
            </Field>
            <Field label="Unit Price (INR)" required>
              <input type="number" step="0.01" min="0" className="input" value={newItem.unitPrice} onChange={(e) => setNewItem((s) => ({ ...s, unitPrice: e.target.value }))} required />
            </Field>
            <Field label="Low-Stock Reorder Level">
              <input type="number" step="0.01" min="0" className="input" value={newItem.reorderLevel} onChange={(e) => setNewItem((s) => ({ ...s, reorderLevel: e.target.value }))} />
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setAddOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Create Item'}</button>
          </div>
        </form>
      </Modal>

      {/* Stock Movement Modal */}
      <Modal open={Boolean(movTarget)} onClose={() => setMovTarget(null)} title={movTarget ? `Stock Movement · ${movTarget.name}` : 'Stock Movement'}>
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
