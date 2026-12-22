import { useCallback, useEffect, useRef, useState } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Modal, Skeleton } from '../ui';
import { Icon } from '../icons';

interface Holiday {
  groupKey: string;
  name: string;
  date: string;
  dateFormatted: string;
  type: 'government' | 'company';
  description: string | null;
  allLocations: boolean;
  locations: { id: number; code: string; name: string }[];
  isUpcoming: boolean;
}

interface HolidayForm {
  groupKey?: string;
  name: string;
  date: string;
  type: 'government' | 'company';
  description: string;
  allLocations: boolean;
  locationIds: number[];
}

const EMPTY_FORM: HolidayForm = { name: '', date: '', type: 'government', description: '', allLocations: false, locationIds: [] };

export function HolidayCalendar({ locations }: { locations: { id: number; code: string; name: string }[] }) {
  const toast = useToast();
  const [year, setYear] = useState(() => Number(todayDateString().slice(0, 4)));
  const [locationId, setLocationId] = useState('');
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<HolidayForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [importResult, setImportResult] = useState<{ created: number; failed: number; errors: { row: number; message: string }[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ from: `${year}-01-01`, to: `${year}-12-31` });
      if (locationId) params.set('locationId', locationId);
      const res = await api.get<{ holidays: Holiday[]; canManage: boolean }>(`/mall/holidays?${params.toString()}`);
      setHolidays(res.holidays);
      setCanManage(res.canManage);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [year, locationId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!form) return;
    if (form.name.trim().length < 2 || !form.date) {
      toast.error('Enter a holiday name and date.');
      return;
    }
    if (!form.allLocations && form.locationIds.length === 0) {
      toast.error('Select at least one location, or All Locations.');
      return;
    }
    const body = {
      name: form.name.trim(),
      date: form.date,
      type: form.type,
      description: form.description.trim() || null,
      locationIds: form.allLocations ? null : form.locationIds,
    };
    setSaving(true);
    try {
      if (form.groupKey) await api.put(`/mall/holidays/${encodeURIComponent(form.groupKey)}`, body);
      else await api.post('/mall/holidays', body);
      toast.success(form.groupKey ? 'Holiday updated.' : 'Holiday added.');
      setForm(null);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (h: Holiday) => {
    if (!window.confirm(`Delete "${h.name}" on ${h.dateFormatted}? Attendance already recorded is not changed.`)) return;
    try {
      await api.del(`/mall/holidays/${encodeURIComponent(h.groupKey)}`);
      toast.success('Holiday deleted.');
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await api.post<{ created: number; failed: number; errors: { row: number; message: string }[] }>('/mall/holidays/import', fd);
      setImportResult(res);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const upcoming = holidays.filter((h) => h.isUpcoming).slice(0, 5);

  return (
    <div className="space-y-4">
      <Card className="card-pad">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label" htmlFor="hol-year">Year</label>
            <select id="hol-year" className="input" value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {Array.from({ length: 5 }, (_, i) => Number(todayDateString().slice(0, 4)) - 1 + i).map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="hol-loc">Location</label>
            <select id="hol-loc" className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All Permitted Locations</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
            </select>
          </div>
          {canManage && (
            <div className="ml-auto flex flex-wrap gap-2">
              <button type="button" className="btn-secondary btn-sm" onClick={() => void downloadFile('/mall/holidays/template', 'holiday-calendar-template.xlsx').catch((e) => toast.error(errorMessage(e)))}>
                <Icon name="download" size={14} />
                <span>Template</span>
              </button>
              <button type="button" className="btn-secondary btn-sm" onClick={() => fileRef.current?.click()}>
                <Icon name="file" size={14} />
                <span>Upload holiday list</span>
              </button>
              <input ref={fileRef} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
              <button type="button" className="btn-primary btn-sm" onClick={() => setForm({ ...EMPTY_FORM, date: todayDateString() })}>
                <Icon name="plus" size={14} />
                <span>Add holiday</span>
              </button>
            </div>
          )}
        </div>
      </Card>

      {upcoming.length > 0 && (
        <Card className="card-pad">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500">Upcoming holidays</p>
          <div className="flex flex-wrap gap-2">
            {upcoming.map((h) => (
              <span key={h.groupKey} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                <strong>{h.dateFormatted}</strong> · {h.name} · {h.allLocations ? 'All' : h.locations.map((l) => l.code).join(', ')}
              </span>
            ))}
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        {loading ? (
          <div className="p-5"><Skeleton lines={5} /></div>
        ) : holidays.length === 0 ? (
          <EmptyState title="No holidays" description={`No holidays configured for ${year}${locationId ? ' at this location' : ''}.`} />
        ) : (
          <div className="overflow-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Holiday</th>
                  <th>Type</th>
                  <th>Applies to</th>
                  <th>Description</th>
                  {canManage && <th className="w-32 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {holidays.map((h) => (
                  <tr key={h.groupKey} className={h.isUpcoming ? undefined : 'text-ink-500'}>
                    <td className="whitespace-nowrap font-medium tabular-nums">{h.dateFormatted}</td>
                    <td className="font-semibold text-ink-900">{h.name}</td>
                    <td><Badge tone={h.type === 'company' ? 'brand' : 'warning'}>{h.type === 'company' ? 'Company Holiday' : 'Government Holiday'}</Badge></td>
                    <td>{h.allLocations ? <Badge tone="info">All locations</Badge> : h.locations.map((l) => <Badge key={l.id} className="mr-1">{l.code}</Badge>)}</td>
                    <td className="max-w-xs truncate">{h.description ?? '—'}</td>
                    {canManage && (
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          aria-label={`Edit ${h.name}`}
                          onClick={() =>
                            setForm({
                              groupKey: h.groupKey,
                              name: h.name,
                              date: h.date,
                              type: h.type,
                              description: h.description ?? '',
                              allLocations: h.allLocations,
                              locationIds: h.locations.map((l) => l.id),
                            })
                          }
                        >
                          <Icon name="edit" size={14} />
                        </button>
                        <button type="button" className="btn-ghost btn-sm text-red-600" aria-label={`Delete ${h.name}`} onClick={() => void remove(h)}>
                          <Icon name="trash" size={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(form)}
        onClose={() => setForm(null)}
        title={form?.groupKey ? 'Edit holiday' : 'Add holiday'}
        description="A location-specific holiday affects only employees of the selected locations."
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setForm(null)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save holiday'}</button>
          </>
        }
      >
        {form && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="hf-name">Holiday name</label>
                <input id="hf-name" className="input" maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="hf-date">Date</label>
                <input id="hf-date" type="date" className="input" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="hf-type">Type</label>
              <select id="hf-type" className="input" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as HolidayForm['type'] })}>
                <option value="government">Government Holiday</option>
                <option value="company">Company Holiday</option>
              </select>
            </div>
            <fieldset>
              <legend className="label">Applicable locations</legend>
              <label className="mb-1 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.allLocations} onChange={(e) => setForm({ ...form, allLocations: e.target.checked })} />
                All locations
              </label>
              <div className="flex flex-wrap gap-3">
                {locations.map((l) => (
                  <label key={l.id} className={`flex items-center gap-2 text-sm ${form.allLocations ? 'opacity-40' : ''}`}>
                    <input
                      type="checkbox"
                      disabled={form.allLocations}
                      checked={form.locationIds.includes(l.id)}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          locationIds: e.target.checked ? [...form.locationIds, l.id] : form.locationIds.filter((x) => x !== l.id),
                        })
                      }
                    />
                    {l.code} – {l.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <div>
              <label className="label" htmlFor="hf-desc">Description</label>
              <textarea id="hf-desc" className="input min-h-[70px]" maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(importResult)} onClose={() => setImportResult(null)} title="Holiday upload result" size="sm">
        {importResult && (
          <div className="space-y-2 text-sm">
            <p><strong>{importResult.created}</strong> holiday(s) added, <strong>{importResult.failed}</strong> row(s) skipped.</p>
            {importResult.errors.length > 0 && (
              <ul className="max-h-60 space-y-1 overflow-auto text-xs text-red-700">
                {importResult.errors.map((e) => <li key={e.row}>Row {e.row}: {e.message}</li>)}
              </ul>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
