import { useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { MasterData } from './types';

export type MasterImportKind = 'floor' | 'department' | 'designation';

const PRESETS: Record<MasterImportKind, { label: string; items: string[] }> = {
  floor: {
    label: 'Load 5 BSC Floors',
    items: ['Ground Floor', '1F', '2F', '3F', 'STORE'],
  },
  department: {
    label: 'Load Standard Departments',
    items: ['1F – SAREES', 'ACCOUNTS', 'BILLERS', 'CASHIERS', 'BRAND MENS', 'CRM TEAM', 'EXECUTIVE OFFICE'],
  },
  designation: {
    label: 'Load 32 BSC Designations',
    items: [
      'Accountant', 'Assistant Store Manager', 'Billing Executive', 'Brand Staff', 'CRM',
      'CRM Executive', 'CRM Manager', 'Cashier', 'Data Analyst', 'Driver', 'Floor Manager',
      'Floor Operation Manager', 'Greeter', 'HR', 'Housekeeping', 'IT Support',
      'Junior Admin Manager', 'Maintenance', 'Marketing', 'Others', 'PACKING SUPERVISOR',
      'Packer', 'Parking Attendants', 'Sales Executive', 'Saree Draping Executive',
      'Section Supervisor', 'Security', 'Software Manager', 'Store Manager', 'Tailor',
      'Visual Merchandiser', 'Warehouse',
    ],
  },
};

export function ImportMasterModal({
  kind,
  data,
  onClose,
  onImported,
}: {
  kind: MasterImportKind;
  data: MasterData;
  onClose: () => void;
  onImported: () => void;
}) {
  const toast = useToast();
  const activeLocations = useMemo(() => data.locations.filter((l) => l.isActive), [data.locations]);
  const [locationId, setLocationId] = useState<string>('');
  const [mode, setMode] = useState<'paste' | 'file'>('paste');
  const [textInput, setTextInput] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const parsedItems = useMemo(() => {
    return textInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, code] = line.split(',').map((s) => s.trim());
        return { name, code: code || undefined };
      })
      .filter((x) => x.name.length > 0);
  }, [textInput]);

  const titleLabel = kind === 'floor' ? 'Import Floors' : kind === 'department' ? 'Import Departments' : 'Import Designations';
  const endpointBase =
    kind === 'floor'
      ? '/store-org/floors'
      : kind === 'department'
        ? '/store-org/departments'
        : '/store-org/designations';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
        if (kind !== 'designation' && locationId) formData.append('locationId', locationId);
        const token = localStorage.getItem('wfm_token');
        const response = await fetch(`/api${endpointBase}/import-file`, {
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
          const msg = `Enter at least one ${kind} name or click "${PRESETS[kind].label}".`;
          setError(msg);
          toast.error(msg);
          setBusy(false);
          return;
        }
        res = await api.post<{ createdCount: number; skippedCount: number }>(`${endpointBase}/import`, {
          ...(kind !== 'designation' ? { locationId: locationId ? Number(locationId) : null } : {}),
          items: parsedItems,
        });
      }
      toast.success(`Imported ${res.createdCount} ${kind}(s)${res.skippedCount ? ` (${res.skippedCount} skipped as existing)` : ''}.`);
      announceStructureChange();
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
    <Modal open onClose={() => !busy && onClose()} title={titleLabel} size="lg">
      <form onSubmit={handleSubmit} className="space-y-4">
        {kind !== 'designation' && (
          <Field label="Store Location">
            <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">{kind === 'floor' ? 'All Active Locations' : 'All / Global'}</option>
              {activeLocations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} – {l.name}
                </option>
              ))}
            </select>
          </Field>
        )}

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
              onClick={() => setTextInput(PRESETS[kind].items.join('\n'))}
            >
              {PRESETS[kind].label}
            </button>
          )}
        </div>

        {mode === 'paste' ? (
          <Field
            label={`${kind.charAt(0).toUpperCase() + kind.slice(1)} Names (${parsedItems.length} ready)`}
            hint="One per line. Optional code after comma."
          >
            <textarea
              className="input min-h-[200px] font-mono text-xs"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder={PRESETS[kind].items.slice(0, 3).join('\n')}
            />
          </Field>
        ) : (
          <Field label="Excel (.xlsx) or CSV (.csv) File" hint="Columns: Name (or Title) and optional Code">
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
            {busy ? 'Importing…' : titleLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
