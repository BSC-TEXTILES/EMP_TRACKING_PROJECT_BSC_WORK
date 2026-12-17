import { useState } from 'react';
import { api, downloadFile, errorMessage } from '../lib/api';
import { useToast } from '../contexts/ToastContext';
import { Field, Modal } from './ui';

interface ImportResult {
  totalRows: number;
  importedRows: number;
  failedRows: number;
  duplicateRows: number;
  errors: { row: number; message: string }[];
}

export default function ExcelImportModal({
  open,
  type,
  locations,
  onClose,
  onImported,
}: {
  open: boolean;
  type: 'stock' | 'sales';
  locations: { id: number; code: string; name: string }[];
  onClose: () => void;
  onImported: () => void;
}) {
  const toast = useToast();
  const [locationId, setLocationId] = useState(() => (locations[0] ? String(locations[0].id) : ''));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const handleTemplate = async () => {
    try {
      await downloadFile(`/mall/import/template?type=${type}`, `BSC-${type}-import-template.xlsx`);
      toast.success('Sample Excel template downloaded.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setResult(null);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('type', type);
      if (locationId || locations[0]?.id) form.append('locationId', locationId || String(locations[0].id));
      const res = await api.post<ImportResult>('/mall/import', form);
      setResult(res);
      toast.success(`Imported ${res.importedRows} of ${res.totalRows} row(s).`);
      onImported();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={`Import ${type === 'stock' ? 'Stock' : 'Sales'} from Excel (.xlsx)`}>
      <form onSubmit={handleImport} className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-ink-200 bg-ink-50 p-3 text-xs">
          <span className="text-ink-700">Download the sample `.xlsx` template to ensure matching column names.</span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void handleTemplate()}>
            Download Template
          </button>
        </div>

        {locations.length > 0 && (
          <Field label="Target Store / Location" required>
            <select
              className="input"
              value={locationId || String(locations[0].id)}
              onChange={(e) => setLocationId(e.target.value)}
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
              ))}
            </select>
          </Field>
        )}

        <Field label="Select .xlsx File" required>
          <input
            type="file"
            accept=".xlsx"
            className="input text-xs"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            required
          />
        </Field>

        {result && (
          <div className="space-y-2 rounded-lg border border-ink-200 bg-ink-50 p-3 text-xs">
            <div className="grid grid-cols-4 gap-2 font-semibold">
              <div>Total: {result.totalRows}</div>
              <div className="text-emerald-700">Imported: {result.importedRows}</div>
              <div className="text-amber-700">Duplicates: {result.duplicateRows}</div>
              <div className="text-red-600">Failed: {result.failedRows}</div>
            </div>
            {result.errors.length > 0 && (
              <div className="max-h-32 overflow-y-auto border-t border-ink-200 pt-2 space-y-1 text-red-700">
                {result.errors.map((err, i) => (
                  <p key={i}>Row {err.row}: {err.message}</p>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          <button type="submit" className="btn-primary" disabled={busy || !file}>
            {busy ? 'Importing…' : 'Confirm Import'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
