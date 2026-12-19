import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, EmptyState, PageHeader, Skeleton } from '../components/ui';

type DestinationType = 'store_directory' | 'website' | 'campaign' | 'custom';
type EntityType = 'location' | 'floor' | 'section' | 'general' | 'campaign';

interface QrItem {
  id: number;
  code: string;
  entityType: EntityType;
  entityId: number;
  locationId: number | null;
  label: string;
  destinationType: DestinationType;
  landingPage: string;
  customUrl: string | null;
  campaignId: number | null;
  campaignName: string | null;
  storeCode: string | null;
  animationEnabled: boolean;
  socialEnabled: boolean;
  locationName: string | null;
  locationCode: string | null;
  floorName: string | null;
  sectionName: string | null;
  status: 'active' | 'inactive' | 'revoked';
  version: number;
  scanCount: number;
  lastScannedAt: string | null;
  scanUrl: string;
}
interface Campaign { id: number; name: string; slug: string; storeCode: string | null; landingPage: string; status: string; scanCount: number }
interface QrList {
  items: QrItem[];
  locations: { id: number; code: string; name: string }[];
  campaigns: Campaign[];
  landingPages: string[];
}
interface ScanRow {
  id: number; scannedAt: string; ip: string | null; device: string; referrer: string | null;
  qrId: number; code: string; label: string; entityType: string;
}
interface Analytics {
  rangeDays: number;
  totals: { scans: number; uniqueVisitors: number };
  byStore: { storeCode: string; scans: number; uniqueVisitors: number }[];
  byCampaign: { campaign: string; scans: number; uniqueVisitors: number }[];
  byDevice: { device: string; scans: number }[];
  byDay: { day: string; scans: number; uniqueVisitors: number }[];
  topQr: { id: number; code: string; label: string; destinationType: string; storeCode: string | null; scans: number; uniqueVisitors: number; lastScan: string | null }[];
  recent: { scannedAt: string; device: string; referrer: string | null; code: string; label: string }[];
}
interface Storefront {
  brand: { tagline: string; legacy: string; about: string };
  social: { instagram: string; facebook: string; youtube: string };
  stores: {
    id: number; code: string; name: string; city: string | null; address: string | null; tagline: string | null;
    description: string | null; phone: string | null; email: string | null; hours: string | null; mapsUrl: string;
  }[];
}

const API_BASE = (import.meta.env.VITE_API_BASE ?? '/api').replace(/\/+$/, '');
const PAGE_LABELS: Record<string, string> = { home: 'Home', collections: 'Collections', stores: 'Stores', about: 'About BSC', follow: 'Follow BSC' };
const DEST_LABELS: Record<DestinationType, string> = { store_directory: 'Store directory', website: 'Website', campaign: 'Campaign', custom: 'Custom URL' };

interface QrFormState {
  label: string; destinationType: DestinationType; storeCode: string; campaignName: string; campaignId: string;
  landingPage: string; customUrl: string; animationEnabled: boolean; socialEnabled: boolean;
}
const EMPTY_FORM: QrFormState = {
  label: '', destinationType: 'website', storeCode: '', campaignName: '', campaignId: '',
  landingPage: 'home', customUrl: '', animationEnabled: true, socialEnabled: true,
};

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-ink-500">{hint}</span>}
    </label>
  );
}

export default function QrManagement() {
  const toast = useToast();
  const [data, setData] = useState<QrList | null>(null);
  const [history, setHistory] = useState<ScanRow[]>([]);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [analyticsDays, setAnalyticsDays] = useState(30);
  const [storefront, setStorefront] = useState<Storefront | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [entityType, setEntityType] = useState('');
  const [locationId, setLocationId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'codes' | 'analytics' | 'storefront' | 'history'>('codes');
  const [selected, setSelected] = useState<QrItem | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [savingDestination, setSavingDestination] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<QrFormState>(EMPTY_FORM);
  const [creating, setCreating] = useState(false);
  const [editForm, setEditForm] = useState<QrFormState>(EMPTY_FORM);
  const [savingStorefront, setSavingStorefront] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (entityType) params.set('entityType', entityType);
      if (locationId) params.set('locationId', locationId);
      if (status) params.set('status', status);
      const [result, scans, stats, front] = await Promise.all([
        api.get<QrList>(`/qr?${params.toString()}`),
        tab === 'history' ? api.get<{ items: ScanRow[] }>('/qr/history/all?limit=200') : Promise.resolve(null),
        tab === 'analytics' ? api.get<Analytics>(`/qr/analytics?days=${analyticsDays}`) : Promise.resolve(null),
        tab === 'storefront' ? api.get<Storefront>('/qr/storefront') : Promise.resolve(null),
      ]);
      setData(result);
      setSelected((prev) => (prev ? result.items.find((i) => i.id === prev.id) ?? null : null));
      if (scans) setHistory(scans.items);
      if (stats) setAnalytics(stats);
      if (front) setStorefront(front);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [entityType, locationId, status, tab, analyticsDays]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 120);
    return () => window.clearTimeout(timer);
  }, [load]);

  // Keep the destination editor in sync with the selected QR code.
  useEffect(() => {
    if (!selected) return;
    setEditForm({
      label: selected.label,
      destinationType: selected.destinationType,
      storeCode: selected.storeCode ?? '',
      campaignName: '',
      campaignId: selected.campaignId ? String(selected.campaignId) : '',
      landingPage: selected.landingPage || 'home',
      customUrl: selected.customUrl ?? '',
      animationEnabled: selected.animationEnabled,
      socialEnabled: selected.socialEnabled,
    });
  }, [selected]);

  const visible = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    return data.items.filter((item) => !term || [item.label, item.code, item.locationName, item.locationCode, item.floorName, item.sectionName, item.campaignName, item.storeCode]
      .some((v) => v?.toLowerCase().includes(term)));
  }, [data, search]);

  const imageUrl = (item: QrItem, format: 'png' | 'svg' | 'pdf' = 'png', download = false) =>
    `${API_BASE}/qr/${item.id}/image?format=${format}&v=${item.version}${download ? '&download=1' : ''}`;

  const runAction = async (item: QrItem, action: 'regenerate' | 'active' | 'inactive' | 'revoked') => {
    const verb = action === 'regenerate' ? 'Regenerate' : action === 'revoked' ? 'Revoke' : action === 'active' ? 'Activate' : 'Deactivate';
    if (!window.confirm(`${verb} QR code "${item.label}"?`)) return;
    setBusyId(item.id);
    try {
      if (action === 'regenerate') {
        const updated = await api.post<QrItem>(`/qr/${item.id}/regenerate`);
        setSelected(updated);
        toast.success('QR code regenerated. Only the new printed code will work.');
      } else {
        const updated = await api.patch<QrItem>(`/qr/${item.id}/status`, { status: action });
        setSelected(updated);
        toast.success(`QR code marked ${action}.`);
      }
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const createQr = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    try {
      const payload = {
        label: createForm.label.trim(),
        destinationType: createForm.destinationType,
        storeCode: createForm.storeCode || null,
        campaignName: createForm.destinationType === 'campaign' ? createForm.campaignName.trim() : undefined,
        landingPage: createForm.landingPage,
        customUrl: createForm.destinationType === 'custom' ? createForm.customUrl.trim() : null,
        animationEnabled: createForm.animationEnabled,
        socialEnabled: createForm.socialEnabled,
      };
      const created = await api.post<QrItem>('/qr', payload);
      toast.success('QR code created. Its printed destination can be changed later without reprinting.');
      setShowCreate(false);
      setCreateForm(EMPTY_FORM);
      setSelected(created);
      setTab('codes');
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const saveDestination = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    setSavingDestination(true);
    try {
      const updated = await api.patch<QrItem>(`/qr/${selected.id}/destination`, {
        label: editForm.label.trim(),
        destinationType: editForm.destinationType,
        storeCode: editForm.storeCode || null,
        landingPage: editForm.landingPage,
        customUrl: editForm.destinationType === 'custom' ? editForm.customUrl.trim() : null,
        campaignId: editForm.destinationType === 'campaign' ? Number(editForm.campaignId) : null,
        animationEnabled: editForm.animationEnabled,
        socialEnabled: editForm.socialEnabled,
      });
      setSelected(updated);
      toast.success('Destination updated. The existing QR code keeps working — no reprint needed.');
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingDestination(false);
    }
  };

  const saveStorefront = async (event: FormEvent) => {
    event.preventDefault();
    if (!storefront) return;
    setSavingStorefront(true);
    try {
      const updated = await api.put<Storefront>('/qr/storefront', {
        brand: storefront.brand,
        social: storefront.social,
        stores: storefront.stores.map((s) => ({
          locationId: s.id, address: s.address, phone: s.phone, email: s.email, hours: s.hours,
          mapsUrl: s.mapsUrl, tagline: s.tagline, description: s.description,
        })),
      });
      setStorefront(updated);
      toast.success('Storefront settings saved. Empty fields stay hidden on the public website.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingStorefront(false);
    }
  };

  const printQr = (item: QrItem) => {
    const win = window.open('', '_blank', 'width=720,height=900');
    if (!win) {
      toast.error('Allow pop-ups for this site to print a QR code.');
      return;
    }
    win.document.write(`<!doctype html><html><head><title>${item.label}</title><style>body{font-family:Arial,sans-serif;text-align:center;padding:40px}h1{font-size:22px}p{color:#555;font-size:13px}img{width:360px;height:360px;margin:24px auto;display:block}</style></head><body><h1>BSC Textiles</h1><h2>${item.label}</h2><img src="${window.location.origin}${imageUrl(item, 'png')}" alt="QR code" /><p>Scan to open the BSC Textiles experience</p><p>${item.code}</p><script>window.onload=function(){window.print()}</script></body></html>`);
    win.document.close();
  };

  const maxDay = analytics ? Math.max(1, ...analytics.byDay.map((d) => d.scans)) : 1;
  const maxDevice = analytics ? Math.max(1, ...analytics.byDevice.map((d) => d.scans)) : 1;

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title="QR Code Management"
        description="Store, campaign and custom QR codes with dynamic destinations, cinematic landing settings and privacy-conscious scan analytics."
      />

      <Card className="card-pad">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="QR management sections">
            {([['codes', 'QR codes'], ['analytics', 'Analytics'], ['storefront', 'Storefront & Social'], ['history', 'Scan history']] as const).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} className={`btn-sm ${tab === key ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab(key)}>{label}</button>
            ))}
          </div>
          <div className="ml-auto flex gap-2">
            <button type="button" className="btn-primary btn-sm" onClick={() => setShowCreate((v) => !v)}>{showCreate ? 'Close form' : '+ Create QR'}</button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>Refresh</button>
          </div>
        </div>
        {tab === 'codes' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input className="input max-w-xs" placeholder="Search label, code, campaign or store…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <select className="input h-9 w-auto py-0 text-xs" value={entityType} onChange={(e) => setEntityType(e.target.value)} aria-label="Filter by QR type">
              <option value="">All types</option>
              <option value="general">General / Web</option>
              <option value="location">Location / Store QR</option>
              <option value="floor">Floor QR</option>
              <option value="section">Section QR</option>
              <option value="campaign">Campaign QR</option>
            </select>
            <select className="input h-9 w-auto py-0 text-xs" value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Filter by location">
              <option value="">All locations</option>
              {data?.locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.code})</option>)}
            </select>
            <select className="input h-9 w-auto py-0 text-xs" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="revoked">Revoked</option>
            </select>
          </div>
        )}
        <p className="mt-2 text-xs text-ink-500">
          {tab === 'codes' && 'Location, floor, section and general QR codes are generated automatically. Changing a destination keeps the same printed QR code; regenerating invalidates the old code.'}
          {tab === 'analytics' && 'Unique visitors are estimated from a salted daily one-way hash; no personal identity is stored. Scans are recorded when the landing endpoint serves the experience.'}
          {tab === 'storefront' && 'These approved details power the public BSC website. Empty optional fields stay hidden; no contact details or social links are invented.'}
          {tab === 'history' && 'Recent public scans with device category and referrer. IP addresses are shown only to authorized administrators.'}
        </p>
      </Card>

      {error && <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {showCreate && (
        <Card className="card-pad">
          <h3 className="text-sm font-bold text-ink-900">Create a QR code</h3>
          <p className="mt-1 text-xs text-ink-500">Create a general website, store-specific, campaign or custom destination QR code. The QR code keeps a stable URL even when its destination changes.</p>
          <form onSubmit={(e) => void createQr(e)} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="QR label">
              <input required minLength={2} maxLength={160} className="input" placeholder="e.g. Wedding Season 2026" value={createForm.label} onChange={(e) => setCreateForm({ ...createForm, label: e.target.value })} />
            </Field>
            <Field label="Destination type">
              <select className="input" value={createForm.destinationType} onChange={(e) => setCreateForm({ ...createForm, destinationType: e.target.value as DestinationType })}>
                <option value="website">BSC website (dynamic landing)</option>
                <option value="store_directory">Store directory / store landing</option>
                <option value="campaign">Campaign landing</option>
                <option value="custom">Custom secure URL</option>
              </select>
            </Field>
            <Field label="Store" hint="Leave as all stores for a general website QR.">
              <select className="input" value={createForm.storeCode} onChange={(e) => setCreateForm({ ...createForm, storeCode: e.target.value })}>
                <option value="">All stores (General BSC)</option>
                {data?.locations.filter((l) => ['BEL', 'DAV', 'SHI'].includes(l.code)).map((l) => <option key={l.code} value={l.code}>{l.code} — {l.name}</option>)}
              </select>
            </Field>
            {createForm.destinationType === 'campaign' && (
              <Field label="Campaign name">
                <input required maxLength={160} className="input" placeholder="e.g. Deepavali Collections" value={createForm.campaignName} onChange={(e) => setCreateForm({ ...createForm, campaignName: e.target.value })} />
              </Field>
            )}
            {createForm.destinationType === 'custom' && (
              <Field label="Custom URL (HTTPS only)">
                <input required type="url" className="input" placeholder="https://…" value={createForm.customUrl} onChange={(e) => setCreateForm({ ...createForm, customUrl: e.target.value })} />
              </Field>
            )}
            <Field label="Landing page">
              <select className="input" value={createForm.landingPage} onChange={(e) => setCreateForm({ ...createForm, landingPage: e.target.value })}>
                {(data?.landingPages ?? ['home', 'collections', 'stores', 'about', 'follow']).map((p) => <option key={p} value={p}>{PAGE_LABELS[p] ?? p}</option>)}
              </select>
            </Field>
            <div className="flex flex-col justify-center gap-2 pt-2">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-700"><input type="checkbox" checked={createForm.animationEnabled} onChange={(e) => setCreateForm({ ...createForm, animationEnabled: e.target.checked })} /> Play cinematic opening animation</label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-700"><input type="checkbox" checked={createForm.socialEnabled} onChange={(e) => setCreateForm({ ...createForm, socialEnabled: e.target.checked })} /> Show follow invitation</label>
            </div>
            <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-3">
              <button type="submit" className="btn-primary" disabled={creating}>{creating ? 'Creating…' : 'Create QR code'}</button>
              <button type="button" className="btn-secondary" onClick={() => setShowCreate(false)}>Cancel</button>
            </div>
          </form>
        </Card>
      )}

      {tab === 'analytics' && (
        <div className="space-y-4">
          <Card className="card-pad flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-ink-900">QR scan analytics</p>
              <p className="mt-0.5 text-xs text-ink-500">Real scans recorded by the public QR landing endpoint.</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-ink-500">Range</span>
              <select className="input h-9 w-auto py-0 text-xs" value={analyticsDays} onChange={(e) => setAnalyticsDays(Number(e.target.value))} aria-label="Analytics date range">
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
                <option value={365}>Last 365 days</option>
              </select>
            </div>
          </Card>
          {loading && !analytics ? <Card className="card-pad"><Skeleton lines={8} /></Card> : !analytics ? <EmptyState title="No analytics yet" description="Scan data will appear here." /> : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Card className="card-pad"><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">Total scans</p><p className="mt-1 text-2xl font-bold text-ink-900">{analytics.totals.scans}</p><p className="mt-1 text-[11px] text-ink-500">Last {analytics.rangeDays} days</p></Card>
                <Card className="card-pad"><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">Unique visitors (est.)</p><p className="mt-1 text-2xl font-bold text-ink-900">{analytics.totals.uniqueVisitors}</p><p className="mt-1 text-[11px] text-ink-500">Daily salted hash, no identity</p></Card>
                <Card className="card-pad"><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">Top store</p><p className="mt-1 text-2xl font-bold text-ink-900">{analytics.byStore[0]?.storeCode ?? '—'}</p><p className="mt-1 text-[11px] text-ink-500">{analytics.byStore[0] ? `${analytics.byStore[0].scans} scan(s)` : 'No store scans yet'}</p></Card>
                <Card className="card-pad"><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">Top campaign</p><p className="mt-1 truncate text-lg font-bold text-ink-900">{analytics.byCampaign[0]?.campaign ?? '—'}</p><p className="mt-1 text-[11px] text-ink-500">{analytics.byCampaign[0] ? `${analytics.byCampaign[0].scans} scan(s)` : 'No campaign scans yet'}</p></Card>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <Card className="card-pad">
                  <h3 className="text-sm font-bold text-ink-900">Scans by day</h3>
                  {analytics.byDay.length === 0 ? <p className="mt-4 text-sm text-ink-500">No scans in this period.</p> : (
                    <div className="mt-4 flex h-44 items-end gap-1 overflow-x-auto pb-1" role="img" aria-label="Daily QR scans bar chart">
                      {analytics.byDay.map((d) => (
                        <div key={d.day} className="flex min-w-[10px] flex-1 flex-col items-center gap-1" title={`${d.day}: ${d.scans} scan(s), ${d.uniqueVisitors} unique`}>
                          <div className="w-full rounded-t bg-brand-600/80" style={{ height: `${Math.max(4, Math.round((d.scans / maxDay) * 140))}px` }} />
                          <span className="text-[9px] text-ink-400">{d.day.slice(8)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
                <Card className="card-pad">
                  <h3 className="text-sm font-bold text-ink-900">Device category</h3>
                  {analytics.byDevice.length === 0 ? <p className="mt-4 text-sm text-ink-500">No device data yet.</p> : (
                    <div className="mt-4 space-y-3">
                      {analytics.byDevice.map((d) => (
                        <div key={d.device}>
                          <div className="flex justify-between text-xs"><span className="font-medium capitalize text-ink-700">{d.device}</span><span className="text-ink-500">{d.scans}</span></div>
                          <div className="mt-1 h-2 rounded-full bg-ink-100"><div className="h-2 rounded-full bg-brand-500" style={{ width: `${Math.round((d.scans / maxDevice) * 100)}%` }} /></div>
                        </div>
                      ))}
                    </div>
                  )}
                  <h3 className="mt-5 text-sm font-bold text-ink-900">Store-wise scans</h3>
                  <div className="mt-2 overflow-x-auto">
                    <table className="table-base">
                      <thead><tr><th>Store</th><th>Scans</th><th>Unique (est.)</th></tr></thead>
                      <tbody>
                        {analytics.byStore.length === 0 ? <tr><td colSpan={3} className="text-ink-500">No scans yet.</td></tr> : analytics.byStore.map((s) => <tr key={s.storeCode}><td>{s.storeCode}</td><td>{s.scans}</td><td>{s.uniqueVisitors}</td></tr>)}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </div>

              <Card className="card-pad">
                <h3 className="text-sm font-bold text-ink-900">QR code performance</h3>
                <div className="mt-3 overflow-x-auto">
                  <table className="table-base">
                    <thead><tr><th>QR code</th><th>Destination</th><th>Store</th><th>Scans</th><th>Unique (est.)</th><th>Last scan</th></tr></thead>
                    <tbody>
                      {analytics.topQr.map((q) => (
                        <tr key={q.id}>
                          <td><p className="font-semibold text-ink-800">{q.label}</p><p className="font-mono text-[10px] text-ink-500">{q.code}</p></td>
                          <td className="capitalize">{DEST_LABELS[q.destinationType as DestinationType] ?? q.destinationType}</td>
                          <td>{q.storeCode ?? '—'}</td><td>{q.scans}</td><td>{q.uniqueVisitors}</td>
                          <td className="text-xs">{q.lastScan ? formatDateTime(q.lastScan) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card className="card-pad">
                <h3 className="text-sm font-bold text-ink-900">Campaign-wise scans</h3>
                <div className="mt-3 overflow-x-auto">
                  <table className="table-base">
                    <thead><tr><th>Campaign</th><th>Scans</th><th>Unique (est.)</th></tr></thead>
                    <tbody>
                      {analytics.byCampaign.length === 0 ? <tr><td colSpan={3} className="text-ink-500">No campaign scans yet.</td></tr> : analytics.byCampaign.map((c) => <tr key={c.campaign}><td>{c.campaign}</td><td>{c.scans}</td><td>{c.uniqueVisitors}</td></tr>)}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </div>
      )}

      {tab === 'storefront' && (
        <Card className="card-pad">
          {!storefront ? <Skeleton lines={8} /> : (
            <form onSubmit={(e) => void saveStorefront(e)} className="space-y-6">
              <section>
                <h3 className="text-sm font-bold text-ink-900">Brand content</h3>
                <p className="mt-1 text-xs text-ink-500">Shown in the cinematic intro and the About page.</p>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <Field label="Tagline"><input className="input" value={storefront.brand.tagline} onChange={(e) => setStorefront({ ...storefront, brand: { ...storefront.brand, tagline: e.target.value } })} /></Field>
                  <Field label="Legacy line"><input className="input" value={storefront.brand.legacy} onChange={(e) => setStorefront({ ...storefront, brand: { ...storefront.brand, legacy: e.target.value } })} /></Field>
                  <div className="md:col-span-2"><Field label="About BSC"><textarea rows={4} className="input" value={storefront.brand.about} onChange={(e) => setStorefront({ ...storefront, brand: { ...storefront.brand, about: e.target.value } })} /></Field></div>
                </div>
              </section>
              <section>
                <h3 className="text-sm font-bold text-ink-900">Official social media</h3>
                <p className="mt-1 text-xs text-ink-500">Leave blank until an official page exists. Only full HTTPS links on the official platform domain are accepted, and links open in a new tab. Nothing is auto-followed.</p>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  {(['instagram', 'facebook', 'youtube'] as const).map((key) => (
                    <Field key={key} label={`${key[0].toUpperCase()}${key.slice(1)} URL`}>
                      <input type="url" className="input" placeholder={key === 'instagram' ? 'https://www.instagram.com/…' : key === 'facebook' ? 'https://www.facebook.com/…' : 'https://www.youtube.com/@…'} value={storefront.social[key]} onChange={(e) => setStorefront({ ...storefront, social: { ...storefront.social, [key]: e.target.value } })} />
                    </Field>
                  ))}
                </div>
              </section>
              <section>
                <h3 className="text-sm font-bold text-ink-900">Store details</h3>
                <p className="mt-1 text-xs text-ink-500">Fields left blank are hidden or shown as “not published online yet”. Google Maps directions work from the store name and city even without a custom maps URL.</p>
                <div className="mt-3 space-y-4">
                  {storefront.stores.map((store, index) => (
                    <div key={store.id} className="rounded-lg border border-ink-200 p-4">
                      <div className="flex items-center gap-2"><Badge tone="brand">{store.code}</Badge><h4 className="text-sm font-bold text-ink-900">{store.name}</h4><span className="text-xs text-ink-500">{store.city}</span></div>
                      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <div className="sm:col-span-2 lg:col-span-3">
                          <Field label="Store address"><input className="input" placeholder="Approved street address" value={store.address ?? ''} onChange={(e) => { const stores = [...storefront.stores]; stores[index] = { ...store, address: e.target.value }; setStorefront({ ...storefront, stores }); }} /></Field>
                        </div>
                        <Field label="Phone"><input className="input" placeholder="Approved store phone" value={store.phone ?? ''} onChange={(e) => { const stores = [...storefront.stores]; stores[index] = { ...store, phone: e.target.value }; setStorefront({ ...storefront, stores }); }} /></Field>
                        <Field label="Email"><input type="email" className="input" placeholder="Approved store email" value={store.email ?? ''} onChange={(e) => { const stores = [...storefront.stores]; stores[index] = { ...store, email: e.target.value }; setStorefront({ ...storefront, stores }); }} /></Field>
                        <Field label="Store timings"><input className="input" placeholder="e.g. 10:00 AM – 9:00 PM, Monday–Sunday" value={store.hours ?? ''} onChange={(e) => { const stores = [...storefront.stores]; stores[index] = { ...store, hours: e.target.value }; setStorefront({ ...storefront, stores }); }} /></Field>
                        <Field label="Google Maps URL (optional)"><input type="url" className="input" placeholder="Leave blank for automatic maps search" value={store.mapsUrl.startsWith('https://www.google.com/maps/search/?api=1') ? '' : store.mapsUrl} onChange={(e) => { const stores = [...storefront.stores]; stores[index] = { ...store, mapsUrl: e.target.value || 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent([store.name, store.address, store.city, 'BSC Textiles'].filter(Boolean).join(', ')) }; setStorefront({ ...storefront, stores }); }} /></Field>
                        <Field label="Short tagline"><input className="input" placeholder="Optional" value={store.tagline ?? ''} onChange={(e) => { const stores = [...storefront.stores]; stores[index] = { ...store, tagline: e.target.value }; setStorefront({ ...storefront, stores }); }} /></Field>
                        <div className="sm:col-span-2 lg:col-span-2"><Field label="Store description"><textarea rows={2} className="input" placeholder="Optional approved description" value={store.description ?? ''} onChange={(e) => { const stores = [...storefront.stores]; stores[index] = { ...store, description: e.target.value }; setStorefront({ ...storefront, stores }); }} /></Field></div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
              <button type="submit" className="btn-primary" disabled={savingStorefront}>{savingStorefront ? 'Saving…' : 'Save storefront settings'}</button>
            </form>
          )}
        </Card>
      )}

      {tab === 'history' && (
        <Card>
          {loading ? <div className="p-5"><Skeleton lines={6} /></div> : history.length === 0 ? <EmptyState title="No scans yet" description="Public scans will appear here." /> : (
            <div className="overflow-x-auto">
              <table className="table-base">
                <thead><tr><th>Scanned at</th><th>QR label</th><th>Type</th><th>Code</th><th>Device</th><th>Referrer</th><th>IP address</th></tr></thead>
                <tbody>
                  {history.map((row) => (
                    <tr key={row.id}>
                      <td>{formatDateTime(row.scannedAt)}</td><td>{row.label}</td><td className="capitalize">{row.entityType}</td>
                      <td className="font-mono text-xs">{row.code}</td><td className="capitalize">{row.device}</td>
                      <td className="max-w-[140px] truncate text-xs" title={row.referrer ?? ''}>{row.referrer ?? '—'}</td><td>{row.ip ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {tab === 'codes' && (
        <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
          <Card>
            {loading && !data ? <div className="p-5"><Skeleton lines={8} /></div> : visible.length === 0 ? <EmptyState title="No QR codes found" description="Clear the filters or create a QR code." /> : (
              <div className="overflow-x-auto">
                <table className="table-base">
                  <thead><tr><th>QR label</th><th>Destination</th><th>Type</th><th>Store / Floor / Section</th><th>Status</th><th>Scans</th><th>Last scan</th><th className="text-right">Actions</th></tr></thead>
                  <tbody>
                    {visible.map((item) => (
                      <tr key={item.id} className={selected?.id === item.id ? 'bg-brand-50/40' : undefined}>
                        <td>
                          <p className="font-semibold text-ink-900">{item.label}</p>
                          <p className="font-mono text-[11px] text-ink-500">{item.code}</p>
                        </td>
                        <td>
                          <Badge tone={item.destinationType === 'custom' ? 'info' : item.destinationType === 'campaign' ? 'brand' : 'neutral'}>{DEST_LABELS[item.destinationType] ?? item.destinationType}</Badge>
                          <p className="mt-1 text-[11px] text-ink-500">{item.campaignName ?? (item.destinationType === 'custom' ? 'External HTTPS' : PAGE_LABELS[item.landingPage] ?? item.landingPage)}</p>
                        </td>
                        <td className="capitalize">{item.entityType.replace('_', ' ')}</td>
                        <td className="text-xs text-ink-600">{[item.storeCode ?? item.locationName, item.floorName, item.sectionName].filter(Boolean).join(' › ') || '—'}</td>
                        <td><Badge tone={item.status === 'active' ? 'success' : item.status === 'inactive' ? 'warning' : 'danger'}>{item.status}</Badge></td>
                        <td>{item.scanCount}</td>
                        <td className="text-xs">{item.lastScannedAt ? formatDateTime(item.lastScannedAt) : '—'}</td>
                        <td className="text-right">
                          <button type="button" className="btn-secondary btn-sm" onClick={() => setSelected(item)}>Manage</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card className="card-pad h-fit xl:sticky xl:top-20">
            {selected ? (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-ink-900">{selected.label}</h3>
                    <p className="font-mono text-[11px] text-ink-500">{selected.code}</p>
                  </div>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setSelected(null)} aria-label="Close preview">✕</button>
                </div>
                <div className="flex justify-center rounded-lg border border-ink-200 bg-white p-3">
                  <img src={imageUrl(selected, 'png')} alt={`QR code for ${selected.label}`} className="h-44 w-44" />
                </div>
                <p className="break-all rounded-md bg-ink-50 px-2 py-1.5 font-mono text-[10px] text-ink-600">{selected.scanUrl}</p>
                <div className="grid grid-cols-3 gap-2">
                  <a className="btn-secondary btn-sm justify-center" href={imageUrl(selected, 'png', true)} download>PNG</a>
                  <a className="btn-secondary btn-sm justify-center" href={imageUrl(selected, 'svg', true)} download>SVG</a>
                  <a className="btn-secondary btn-sm justify-center" href={imageUrl(selected, 'pdf', true)} download>PDF</a>
                </div>
                <button type="button" className="btn-secondary btn-sm w-full justify-center" onClick={() => printQr(selected)}>Print QR</button>
                <button type="button" className="btn-secondary btn-sm w-full justify-center" disabled={busyId === selected.id} onClick={() => void runAction(selected, 'regenerate')}>Regenerate code</button>
                <div className="flex flex-wrap gap-2">
                  {selected.status === 'active' ? (
                    <button type="button" className="btn-secondary btn-sm flex-1 justify-center" disabled={busyId === selected.id} onClick={() => void runAction(selected, 'inactive')}>Deactivate</button>
                  ) : (
                    <button type="button" className="btn-secondary btn-sm flex-1 justify-center" disabled={busyId === selected.id} onClick={() => void runAction(selected, 'active')}>Activate</button>
                  )}
                  {selected.status !== 'revoked' && (
                    <button type="button" className="btn-secondary btn-sm flex-1 justify-center text-red-700" disabled={busyId === selected.id} onClick={() => void runAction(selected, 'revoked')}>Revoke</button>
                  )}
                </div>
                <p className="text-[11px] text-ink-500">Version {selected.version} · {selected.scanCount} scan(s). Regenerating invalidates the previous printed code instantly.</p>

                <form onSubmit={(e) => void saveDestination(e)} className="space-y-3 border-t border-ink-200 pt-3">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-ink-600">Dynamic destination & experience</h4>
                  <Field label="Label"><input required minLength={2} className="input" value={editForm.label} onChange={(e) => setEditForm({ ...editForm, label: e.target.value })} /></Field>
                  <Field label="Destination type">
                    <select className="input" value={editForm.destinationType} onChange={(e) => setEditForm({ ...editForm, destinationType: e.target.value as DestinationType })}>
                      <option value="store_directory">Store directory / store landing</option>
                      <option value="website">BSC website</option>
                      <option value="campaign">Campaign landing</option>
                      <option value="custom">Custom secure URL</option>
                    </select>
                  </Field>
                  <Field label="Store">
                    <select className="input" value={editForm.storeCode} onChange={(e) => setEditForm({ ...editForm, storeCode: e.target.value })}>
                      <option value="">All stores (General BSC)</option>
                      {data?.locations.filter((l) => ['BEL', 'DAV', 'SHI'].includes(l.code)).map((l) => <option key={l.code} value={l.code}>{l.code} — {l.name}</option>)}
                    </select>
                  </Field>
                  {editForm.destinationType === 'campaign' && (
                    <Field label="Campaign" hint={data && data.campaigns.length === 0 ? 'No campaigns yet. Create a campaign QR from the Create QR form.' : undefined}>
                      <select required className="input" value={editForm.campaignId} onChange={(e) => setEditForm({ ...editForm, campaignId: e.target.value })}>
                        <option value="">Select campaign</option>
                        {data?.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status !== 'active' ? ` (${c.status})` : ''}</option>)}
                      </select>
                    </Field>
                  )}
                  {editForm.destinationType === 'custom' && (
                    <Field label="Custom URL (HTTPS only)"><input required type="url" className="input" value={editForm.customUrl} onChange={(e) => setEditForm({ ...editForm, customUrl: e.target.value })} /></Field>
                  )}
                  <Field label="Landing page">
                    <select className="input" value={editForm.landingPage} onChange={(e) => setEditForm({ ...editForm, landingPage: e.target.value })}>
                      {(data?.landingPages ?? ['home', 'collections', 'stores', 'about', 'follow']).map((p) => <option key={p} value={p}>{PAGE_LABELS[p] ?? p}</option>)}
                    </select>
                  </Field>
                  <label className="flex items-center gap-2 text-xs font-medium text-ink-700"><input type="checkbox" checked={editForm.animationEnabled} onChange={(e) => setEditForm({ ...editForm, animationEnabled: e.target.checked })} /> Cinematic opening animation</label>
                  <label className="flex items-center gap-2 text-xs font-medium text-ink-700"><input type="checkbox" checked={editForm.socialEnabled} onChange={(e) => setEditForm({ ...editForm, socialEnabled: e.target.checked })} /> Follow invitation</label>
                  <button type="submit" className="btn-primary btn-sm w-full justify-center" disabled={savingDestination}>{savingDestination ? 'Saving…' : 'Save destination'}</button>
                  <p className="text-[11px] text-ink-500">Saving keeps the same QR code and printed image. No reprint is needed.</p>
                </form>
              </div>
            ) : (
              <div className="py-10 text-center">
                <p className="text-sm font-semibold text-ink-700">Select a QR code</p>
                <p className="mt-1 text-xs text-ink-500">Preview, download, edit the dynamic destination, toggle animation/social, activate or revoke it here.</p>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
