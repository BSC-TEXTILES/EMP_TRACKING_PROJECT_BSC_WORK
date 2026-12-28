import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime, todayDateString } from '../../lib/format';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, EmptyState, Field, Skeleton } from '../../components/ui';
import { CancelModal, ReceiveModal, STATUS_LABEL, TransferBadge, TransferCard, count, parcelText, pieceText, placeText, resultText, type Transfer, type TransferStatus } from './transfers';

interface Total { transfers: number; parcels: number; pieces: number }
interface Pair { parcels: number; pieces: number }
interface Summary {
  lateDays: number;
  cards: Record<'onTheWayOut' | 'onTheWayIn' | 'receivedToday' | 'difference' | 'late', Total>;
  stores: { locationId: number; locationName: string; sent: Pair; received: Pair; wayOut: Pair; wayIn: Pair; missingPieces: number }[];
}

const daysAgo = (n: number) => { const d = new Date(`${todayDateString()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

export default function TransitTab({ sections }: { sections: { id: number; name: string; departmentId?: number | null }[] }) {
  const { toast } = useToast();
  const [filters, setFilters] = useState({ from: daysAgo(30), to: todayDateString(), fromLocationId: '', toLocationId: '', status: '' });
  const [stores, setStores] = useState<{ id: number; name: string }[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [transfers, setTransfers] = useState<Transfer[] | null>(null);
  const [error, setError] = useState('');
  const [receiving, setReceiving] = useState<Transfer | null>(null);
  const [cancelling, setCancelling] = useState<Transfer | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([
        api.get<Summary>(`/department-stock/transfers/summary?from=${filters.from}&to=${filters.to}`),
        api.get<{ transfers: Transfer[] }>(`/department-stock/transfers?${new URLSearchParams(filters)}`),
      ]);
      setSummary(s);
      setTransfers(t.transfers);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [filters]);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('mall:updated', (p) => { if ((p as { module?: string } | undefined)?.module === 'stock_transfer') void load(); });
  // Every store name is needed here, also of stores this person cannot open.
  useEffect(() => {
    api.get<{ stores: { id: number; name: string }[] }>('/department-stock/transfers/destinations').then((r) => setStores(r.stores)).catch(() => {});
  }, []);

  const set = (change: Partial<typeof filters>) => setFilters((f) => ({ ...f, ...change }));
  const done = (message: string) => { toast(message, 'success'); setReceiving(null); setCancelling(null); void load(); };
  const actions = (t: Transfer) => (
    <>
      {t.canReceive && <button type="button" className="btn-primary btn-sm" onClick={() => setReceiving(t)}>Receive</button>}
      {t.canCancel && <button type="button" className="btn-secondary btn-sm" onClick={() => setCancelling(t)}>Cancel</button>}
    </>
  );

  if (error && !summary) {
    return <Card className="card-pad flex flex-wrap items-center justify-between gap-3"><p role="alert" className="text-sm text-red-700">{error}</p><button type="button" className="btn-secondary" onClick={() => void load()}>Try again</button></Card>;
  }
  if (!summary || !transfers) return <Card className="card-pad"><Skeleton lines={8} /></Card>;

  const cards: { label: string; total: Total; hint?: string; tone?: string }[] = [
    { label: 'On the way out', total: summary.cards.onTheWayOut },
    { label: 'On the way in', total: summary.cards.onTheWayIn },
    { label: 'Received today', total: summary.cards.receivedToday },
    { label: 'Missing or damaged', total: summary.cards.difference, tone: 'text-red-700', hint: 'In the chosen dates' },
    { label: 'Late', total: summary.cards.late, tone: 'text-red-700', hint: `More than ${summary.lateDays} days` },
  ];
  // The Late card counts every late parcel, also those sent before the chosen dates.
  const lateHidden = !filters.fromLocationId && !filters.toLocationId && filters.from > daysAgo(365) && summary.cards.late.transfers > transfers.filter((t) => t.isLate).length;
  const pair = (p: Pair) => <><span className="font-medium text-ink-900">{count(p.pieces)}</span><span className="block text-xs text-ink-500">{parcelText(p.parcels)}</span></>;

  return (
    <div className="space-y-4">
      {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {cards.map((c) => (
          <Card key={c.label} className="p-3.5">
            <p className="text-xs font-medium text-ink-600">{c.label}</p>
            <p className={`mt-1 text-xl font-semibold tabular-nums ${c.total.transfers > 0 && c.tone ? c.tone : 'text-ink-900'}`}>{pieceText(c.total.pieces)}</p>
            <p className="text-xs text-ink-600">{parcelText(c.total.parcels)}</p>
            {c.hint && <p className="mt-0.5 text-xs text-ink-500">{c.hint}</p>}
          </Card>
        ))}
      </div>

      <Card className="card-pad grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Field label="Sent from"><input type="date" className="input" value={filters.from} max={filters.to} onChange={(e) => e.target.value && set({ from: e.target.value })} /></Field>
        <Field label="Sent up to"><input type="date" className="input" value={filters.to} min={filters.from} onChange={(e) => e.target.value && set({ to: e.target.value })} /></Field>
        <Field label="From store">
          <select className="input" value={filters.fromLocationId} onChange={(e) => set({ fromLocationId: e.target.value })}>
            <option value="">All stores</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="To store">
          <select className="input" value={filters.toLocationId} onChange={(e) => set({ toLocationId: e.target.value })}>
            <option value="">All stores</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <div className="col-span-2 lg:col-span-1">
          <Field label="Status">
            <select className="input" value={filters.status} onChange={(e) => set({ status: e.target.value })}>
              <option value="">All</option>{(Object.keys(STATUS_LABEL) as TransferStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </Field>
        </div>
      </Card>

      {summary.stores.length > 0 && (
        <Card>
          <h2 className="section-title px-4 pt-4">By store</h2>
          <ul className="divide-y divide-ink-100 md:hidden">
            {summary.stores.map((s) => (
              <li key={s.locationId} className="px-4 py-3">
                <p className="text-sm font-semibold text-ink-900">{s.locationName}</p>
                <dl className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm tabular-nums">
                  {([['Sent', s.sent], ['Received', s.received], ['Still going out', s.wayOut], ['Still coming in', s.wayIn]] as const).map(([label, p]) => <div key={label}><dt className="text-xs text-ink-500">{label}</dt><dd>{pair(p)}</dd></div>)}
                  <div><dt className="text-xs text-ink-500">Missing</dt><dd className={s.missingPieces ? 'font-medium text-red-700' : 'text-ink-900'}>{count(s.missingPieces)}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
          <div className="mt-3 hidden overflow-x-auto md:block">
            <table className="table-base">
              <thead><tr><th>Store</th><th>Pieces sent</th><th>Pieces received</th><th>Still going out</th><th>Still coming in</th><th>Missing on arrival</th></tr></thead>
              <tbody>
                {summary.stores.map((s) => (
                  <tr key={s.locationId}><td className="font-medium">{s.locationName}</td><td>{pair(s.sent)}</td><td>{pair(s.received)}</td><td>{pair(s.wayOut)}</td><td>{pair(s.wayIn)}</td><td className={s.missingPieces ? 'font-medium text-red-700' : ''}>{count(s.missingPieces)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {lateHidden && (
        <p className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Some late parcels are not in this list.
          <button type="button" className="btn-secondary btn-sm" onClick={() => setFilters({ from: daysAgo(365), to: todayDateString(), fromLocationId: '', toLocationId: '', status: 'in_transit' })}>Show late parcels</button>
        </p>
      )}

      <Card>
        {transfers.length === 0 ? <EmptyState title="No parcels in these dates" description="Send parcels with Stock Outward, or choose other dates." /> : (
          <>
            <ul className="divide-y divide-ink-100 md:hidden">
              {transfers.map((t) => <TransferCard key={t.id} transfer={t} side="both">{(t.canReceive || t.canCancel) && <div className="flex gap-2">{actions(t)}</div>}</TransferCard>)}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="table-base">
                <thead><tr><th>Transfer</th><th>From</th><th>To</th><th className="text-right">Sent</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {transfers.map((t) => (
                    <tr key={t.id}>
                      <td><span className="whitespace-nowrap font-medium">{t.transferNo}</span><span className="block text-xs text-ink-500">{formatDateTime(t.sentAt)}<br />{t.sentByName}{t.lrNumber ? ` · LR ${t.lrNumber}` : ''}</span></td>
                      <td>{placeText(t.from)}</td>
                      <td>{placeText(t.to)}</td>
                      <td className="whitespace-nowrap text-right">{pieceText(t.piecesSent, t.unit)}<span className="block text-xs text-ink-500">{[t.invoiceNo && `Invoice ${t.invoiceNo}`, t.parcelsSent > 0 && parcelText(t.parcelsSent)].filter(Boolean).join(', ')}</span></td>
                      <td><TransferBadge transfer={t} />{resultText(t) && <span className="mt-1 block max-w-64 text-xs text-ink-600 [overflow-wrap:anywhere]">{resultText(t)}</span>}</td>
                      <td><div className="flex justify-end gap-2">{actions(t)}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
      {receiving && <ReceiveModal transfer={receiving} sections={sections.filter((s) => Number(s.departmentId) === receiving.to.departmentId)} onClose={() => setReceiving(null)} onDone={done} />}
      {cancelling && <CancelModal transfer={cancelling} onClose={() => setCancelling(null)} onDone={done} />}
    </div>
  );
}
