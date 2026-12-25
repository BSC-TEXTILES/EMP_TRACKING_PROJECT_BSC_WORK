import { useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { MasterData } from './types';

const APPROVED_BSC_SECTIONS = [
  'ARTIMIX SECTION',
  'ARTSILK SAREES GF',
  'BLOUSE COUNTER',
  'BOYS SEPARATES SECTION',
  'BOYS SETS SECTION',
  'CHUDI SET SECTION',
  'COSMETICS SECTION',
  'COTTON SAREES GF',
  'DHOTIES SECTION',
  'DRESS MATERIALS',
  'EXCLUSIVE SAREES SECTION',
  'FANCY COTTON SAREES',
  'FANCY SAREES SECTION',
  'GIRLS ETHNICWEAR SECTION',
  'GIRLS WESTERNWEAR SECTION',
  'HOME FURNISHING',
  'INFANTS SECTION',
  'KIDS ACCESSORIES',
  'KIDS UNDERGARMENTS',
  'LADIES ACCESSORIES',
  'LADIES BRIDAL WEAR',
  'LADIES ETHNIC WEAR',
  'LADIES FOOTWEAR',
  'LADIES MNM WEAR',
  'LADIES NIGHT WEAR',
  'LADIES UNDERGARMENTS',
  'LADIES WESTERN WEAR',
  'LOUNGEWEAR',
  'MENS ACCESSORIES',
  'MENS ETHNIC WEAR',
  'MENS READYMADE',
  'MENS UNDERGARMENTS',
  'PURE SILK SECTION',
  'RAWSILK SAREES GF',
  'SUITING & SHIRTING',
  'SYNTHETIC SAREES GF',
  'TOYS SECTION',
];

export function ImportSectionsModal({
  open,
  data,
  onClose,
  onImported,
}: {
  open: boolean;
  data: MasterData;
  onClose: () => void;
  onImported: () => void;
}) {
  const toast = useToast();
  const activeLocations = useMemo(() => data.locations.filter((l) => l.isActive), [data.locations]);
  const [locationId, setLocationId] = useState<string>(() => (activeLocations[0] ? String(activeLocations[0].id) : ''));
  const [floorId, setFloorId] = useState<string>('all');
  const [departmentId, setDepartmentId] = useState<string>('');
  const [mode, setMode] = useState<'paste' | 'file'>('paste');
  const [textInput, setTextInput] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const floorOptions = useMemo(
    () => data.floors.filter((f) => f.isActive && (!locationId || f.locationId === null || String(f.locationId) === locationId)),
    [data.floors, locationId],
  );
  const deptOptions = useMemo(
    () => data.departments.filter((d) => d.isActive && (!locationId || d.locationId === null || String(d.locationId) === locationId)),
    [data.departments, locationId],
  );

  const parsedItems = useMemo(() => {
    return textInput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, code] = line.split(',').map((s) => s.trim());
        return { name, code: code || undefined };
      })
      .filter((x) => x.name.length > 0);
  }, [textInput]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const isAllFloors = floorId === 'all' || !floorId;
    setError('');
    setBusy(true);
    try {
      let res: { createdCount: number; skippedCount: number };
      if (mode === 'file') {
        if (!file) {
          const msg = 'Please choose an Excel (.xlsx) or CSV (.csv) file.';
          setError(msg);
          toast.error(msg);
          setBusy(false);
          return;
        }
        const formData = new FormData();
        formData.append('file', file);
        formData.append('floorId', isAllFloors ? 'all' : floorId);
        if (locationId) formData.append('locationId', locationId);
        if (departmentId) formData.append('departmentId', departmentId);
        const token = localStorage.getItem('wfm_token');
        const response = await fetch('/api/store-org/sections/import-file', {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          credentials: 'include',
          body: formData,
        });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) {
          const msg =
            (typeof json?.error === 'string' ? json.error : json?.error?.message) ||
            json?.message ||
            `Import failed (${response.status})`;
          throw new Error(msg);
        }
        res = json;
      } else {
        if (parsedItems.length === 0) {
          const msg = 'Enter at least one section name or click "Load 37 BSC Sections".';
          setError(msg);
          toast.error(msg);
          setBusy(false);
          return;
        }
        res = await api.post<{ createdCount: number; skippedCount: number }>('/store-org/sections/import', {
          locationId: locationId ? Number(locationId) : null,
          floorId: isAllFloors ? null : Number(floorId),
          allFloors: isAllFloors,
          departmentId: departmentId ? Number(departmentId) : null,
          items: parsedItems,
        });
      }
      toast.success(`Imported ${res.createdCount} section(s)${res.skippedCount ? ` (${res.skippedCount} skipped as existing)` : ''}.`);
      announceStructureChange();
      setTextInput('');
      setFile(null);
      setError('');
      onImported();
      onClose();
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="Import Sections" size="lg">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Store Location">
            <select
              className="input"
              value={locationId}
              onChange={(e) => {
                setLocationId(e.target.value);
                setFloorId('all');
              }}
            >
              <option value="">All / Auto from floor</option>
              {activeLocations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} – {l.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Target Floor *">
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="all">All Floors (or match Floor column in file)</option>
              {floorOptions.map((f) => (
                <option key={f.id} value={f.id}>
                  {locationId ? f.name : `${f.locationCode ?? '—'} · ${f.name}`}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Department (Optional)">
            <select className="input" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">None</option>
              {deptOptions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.code})
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 pb-2">
          <div className="inline-flex rounded-md border border-ink-300 bg-ink-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode('paste')}
              className={`rounded px-3 py-1 font-medium ${mode === 'paste' ? 'bg-brand-700 text-white' : 'text-ink-600'}`}
            >
              Paste / Quick List
            </button>
            <button
              type="button"
              onClick={() => setMode('file')}
              className={`rounded px-3 py-1 font-medium ${mode === 'file' ? 'bg-brand-700 text-white' : 'text-ink-600'}`}
            >
              Upload Excel / CSV
            </button>
          </div>
          {mode === 'paste' && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => setTextInput(APPROVED_BSC_SECTIONS.join('\n'))}
            >
              Load 37 BSC Sections
            </button>
          )}
        </div>

        {mode === 'paste' ? (
          <Field
            label={`Section Names (${parsedItems.length} ready)`}
            hint="One section per line. Optional code after comma, e.g. MENS READYMADE, SEC-MENS"
          >
            <textarea
              className="input min-h-[200px] font-mono text-xs"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder={'ARTIMIX SECTION\nCOTTON SAREES GF\nMENS READYMADE'}
            />
          </Field>
        ) : (
          <Field
            label="Excel (.xlsx) or CSV (.csv) File"
            hint="Columns: Section Name (or Name), optional Code, and optional Floor"
          >
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              className="input py-1.5"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
        )}

        {error && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-ink-100 pt-3">
          <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary btn-sm" disabled={busy}>
            {busy ? 'Importing…' : 'Import Sections'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
