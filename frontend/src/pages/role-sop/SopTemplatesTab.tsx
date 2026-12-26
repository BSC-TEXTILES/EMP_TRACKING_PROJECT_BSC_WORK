import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useDebounced } from '../../lib/hooks';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, ConfirmDialog, EmptyState, Field, Skeleton } from '../../components/ui';
import SopFormModal, { type FormMode } from './SopFormModal';
import { SHIFT_LABEL, TARGET_LABELS, type AudienceOptions, type SopTemplate } from './types';

function Targets({ sop }: { sop: SopTemplate }) {
  if (sop.audience === 'everyone') return <Badge tone="info">Everyone</Badge>;
  if (sop.targets.length + sop.hiddenTargets === 0) return <Badge tone="danger">Nobody. Assign it to someone.</Badge>;
  return (
    <dl className="space-y-1 text-sm">
      {TARGET_LABELS.map(([type, label]) => {
        const list = sop.targets.filter((t) => t.type === type);
        const hidden = type === 'employee' ? sop.hiddenTargets : 0;
        if (list.length + hidden === 0) return null;
        // The same section or department name exists in every store, so name the store too.
        const text = list.map((t) => (['floor', 'department', 'section'].includes(type) && t.locationName ? `${t.name} (${t.locationName})` : t.name));
        if (hidden) text.push(`${hidden} from other stores`);
        return (
          <div key={type} className="flex gap-2">
            <dt className="w-24 shrink-0 text-xs leading-5 text-ink-500">{label}</dt>
            <dd className="min-w-0 break-words text-ink-800">{text.join(', ')}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export default function SopTemplatesTab() {
  const toast = useToast();
  const [options, setOptions] = useState<AudienceOptions | null>(null);
  const [sops, setSops] = useState<SopTemplate[] | null>(null);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState({ search: '', locationId: '', sectionId: '', roleId: '', includeInactive: false });
  const search = useDebounced(filters.search, 300);
  const [form, setForm] = useState<{ mode: FormMode; source: SopTemplate | null } | null>(null);
  const [closing, setClosing] = useState<SopTemplate | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.get<AudienceOptions>('/role-sop/options').then(setOptions).catch((e) => setError(errorMessage(e))); }, []);

  const { locationId, sectionId, roleId, includeInactive } = filters;
  const load = useCallback(async () => {
    const q = new URLSearchParams({ includeInactive: String(includeInactive) });
    for (const [k, v] of Object.entries({ search, locationId, sectionId, roleId })) if (v) q.set(k, v);
    try {
      setSops((await api.get<{ templates: SopTemplate[] }>(`/role-sop/templates?${q}`)).templates);
      setError('');
    } catch (e) { setError(errorMessage(e)); }
  }, [search, locationId, sectionId, roleId, includeInactive]);
  useEffect(() => { void load(); }, [load]);

  const setActive = async (sop: SopTemplate, isActive: boolean) => {
    setBusy(true);
    try {
      await api.patch(`/role-sop/templates/${sop.id}`, { isActive });
      toast.success(isActive ? 'SOP activated.' : 'SOP deactivated.');
      setClosing(null);
      await load();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  const manyStores = (options?.locations.length ?? 0) > 1;
  const sections = options?.sections.filter((s) => !locationId || s.locationId === null || String(s.locationId) === locationId) ?? [];
  const storeName = (id: number | null) => options?.locations.find((l) => l.id === id)?.name;

  return (
    <div className="space-y-4">
      <Card className="card-pad">
        <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Search"><input className="input" type="search" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} placeholder="Title, code or category" /></Field>
          <Field label="Store">
            <select className="input" value={locationId} onChange={(e) => setFilters({ ...filters, locationId: e.target.value, sectionId: '' })}>
              <option value="">All stores</option>{options?.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <Field label="Section">
            <select className="input" value={sectionId} onChange={(e) => setFilters({ ...filters, sectionId: e.target.value })}>
              <option value="">All sections</option>{sections.map((s) => <option key={s.id} value={s.id}>{s.name}{manyStores && storeName(s.locationId) ? ` (${storeName(s.locationId)})` : ''}</option>)}
            </select>
          </Field>
          <Field label="Role">
            <select className="input" value={roleId} onChange={(e) => setFilters({ ...filters, roleId: e.target.value })}>
              <option value="">All roles</option>{options?.roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </Field>
          <button type="button" className="btn-primary" disabled={!options} onClick={() => setForm({ mode: 'new', source: null })}>New SOP</button>
        </div>
        <label className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm text-ink-700 sm:min-h-0">
          <input type="checkbox" className="h-4 w-4" checked={includeInactive} onChange={(e) => setFilters({ ...filters, includeInactive: e.target.checked })} />Show deactivated SOPs
        </label>
      </Card>

      {error && <Card className="card-pad text-sm text-red-700">{error}</Card>}
      {!sops && !error && <Card className="card-pad"><Skeleton lines={6} /></Card>}
      {sops && (
        <Card>
          <p className="border-b border-ink-100 px-4 py-2.5 text-xs text-ink-600">{sops.length} {sops.length === 1 ? 'SOP' : 'SOPs'}</p>
          {sops.length === 0 && <EmptyState compact title="No SOPs match" description="Change the filters, or add one with New SOP." />}
          <ul className="divide-y divide-ink-100">
            {sops.map((sop) => (
              <li key={sop.id} className="grid gap-3 px-4 py-3.5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] lg:gap-6">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-ink-900">{sop.title} {!sop.isActive && <Badge tone="neutral">Deactivated</Badge>}</p>
                  <p className="text-xs text-ink-600">
                    {[sop.category, SHIFT_LABEL[sop.shift], sop.timeSlot, sop.deadlineTime && `by ${sop.deadlineTime.slice(0, 5)}`].filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-xs text-ink-500">{sop.code}</p>
                </div>
                <div className="min-w-0"><Targets sop={sop} /></div>
                <div>
                  <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap lg:justify-end">
                    {sop.canEdit && <button type="button" className="btn-secondary btn-sm" disabled={!options} onClick={() => setForm({ mode: 'edit', source: sop })}>Edit</button>}
                    {sop.canEdit && <button type="button" className="btn-secondary btn-sm" disabled={!options} onClick={() => setForm({ mode: 'assign', source: sop })}>Assign</button>}
                    <button type="button" className="btn-secondary btn-sm" disabled={!options} onClick={() => setForm({ mode: 'duplicate', source: sop })}>Duplicate</button>
                    {sop.canEdit && (
                      <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => (sop.isActive ? setClosing(sop) : void setActive(sop, true))}>{sop.isActive ? 'Deactivate' : 'Activate'}</button>
                    )}
                  </div>
                  {!sop.canEdit && <p className="mt-1.5 text-xs text-ink-500 lg:max-w-48 lg:text-right">Used outside your stores. Duplicate it to make your own.</p>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {form && options && (
        <SopFormModal key={`${form.mode}-${form.source?.id ?? 0}`} mode={form.mode} source={form.source} options={options} onClose={() => setForm(null)}
          onSaved={(message) => { setForm(null); toast.success(message); void load(); }} />
      )}
      <ConfirmDialog open={Boolean(closing)} title="Deactivate this SOP?" confirmLabel="Deactivate" busy={busy}
        description={closing ? `${closing.title} will leave everyone's daily list. Past entries stay, and you can activate it again.` : undefined}
        onClose={() => setClosing(null)} onConfirm={() => { if (closing) void setActive(closing, false); }} />
    </div>
  );
}
