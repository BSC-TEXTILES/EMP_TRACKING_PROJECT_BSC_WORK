import { useCallback, useEffect, useState } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Skeleton } from '../../components/ui';

interface RowIssue {
  row: number;
  message: string;
}

interface ImportBatch {
  id: number;
  filename: string;
  totalRows: number;
  importedRows: number;
  failedRows: number;
  duplicateRows: number;
  importedByName: string | null;
  createdAt: string;
  errors?: RowIssue[];
}

interface PreviewResult {
  filename: string;
  headerRow: number;
  detectedHeaders: string[];
  totalRows: number;
  validRows: number;
  failedRows: number;
  errors: RowIssue[];
}

interface ImportResult {
  totalRows: number;
  importedRows: number;
  createdCount: number;
  updatedCount: number;
  failedRows: number;
  errors: RowIssue[];
}

export default function EmployeeDataImport() {
  const toast = useToast();
  const [locations, setLocations] = useState<{ id: number; code: string; name: string }[]>([]);
  const [locationId, setLocationId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [inspectBatch, setInspectBatch] = useState<ImportBatch | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const [struct, hist] = await Promise.all([
        api.get<{ locations: { id: number; code: string; name: string }[] }>('/mall/structure'),
        api.get<{ batches: ImportBatch[] }>('/mall/employees/import/history'),
      ]);
      setLocations(struct.locations);
      setLocationId((prev) => prev || (struct.locations.length > 0 ? String(struct.locations[0].id) : ''));
      setBatches(hist.batches);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoadingHistory(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleTemplate = async (format: 'xlsx' | 'csv' = 'xlsx') => {
    try {
      const path = format === 'csv' ? '/mall/employees/import/template?format=csv' : '/mall/employees/import/template';
      const filename = format === 'csv' ? 'BSC-employee-import-template.csv' : 'BSC-employee-import-template.xlsx';
      await downloadFile(path, filename);
      toast.success(`Sample ${format.toUpperCase()} template downloaded.`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleFileChange = async (selected: File | null) => {
    setFile(selected);
    setResult(null);
    setPreview(null);
    if (!selected) return;
    setPreviewing(true);
    try {
      const form = new FormData();
      form.append('file', selected);
      const res = await api.post<PreviewResult>('/mall/employees/import/preview', form);
      setPreview(res);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPreviewing(false);
    }
  };

  const handleDeleteBatch = async (batch: ImportBatch) => {
    if (!window.confirm(`Delete import history record for "${batch.filename}"?`)) return;
    setDeletingId(batch.id);
    try {
      await api.del(`/mall/employees/import/history/${batch.id}`);
      toast.success(`Deleted "${batch.filename}" from import history.`);
      if (inspectBatch?.id === batch.id) setInspectBatch(null);
      await loadHistory();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      toast.error('Please select an .xlsx or .csv file.');
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const form = new FormData();
      form.append('file', file);
      if (locationId) form.append('locationId', locationId);
      const res = await api.post<ImportResult>('/mall/employees/import', form);
      setResult(res);
      setFile(null);
      toast.success(`Saved ${res.importedRows} employee(s) to MySQL (${res.createdCount} created, ${res.updatedCount} updated).`);
      await loadHistory();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title="Employee Data Import"
        description="Upload an Excel (.xlsx) or CSV file to create or update employee master records in MySQL."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={() => void handleTemplate('xlsx')}>
              Sample Excel (.xlsx)
            </button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void handleTemplate('csv')}>
              Sample CSV (.csv)
            </button>
          </div>
        }
      />

      <Card className="p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-200 bg-ink-50/70 px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-ink-800">Sample Template Files</p>
            <p className="text-xs text-ink-500">
              Download a ready-to-use template with valid columns and sample rows before uploading.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={() => void handleTemplate('xlsx')}>
              Download Sample .xlsx
            </button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void handleTemplate('csv')}>
              Download Sample .csv
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid items-end gap-3 md:grid-cols-[280px_1fr_auto]">
            <Field label="Default Store (when omitted in file)">
              <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Employee Excel / CSV File" required>
              <input
                type="file"
                accept=".xlsx,.csv"
                className="input text-xs"
                onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
                required
              />
            </Field>
            <button type="submit" className="btn-primary whitespace-nowrap" disabled={busy || !file}>
              {busy ? 'Importing…' : 'Upload & Save Employees'}
            </button>
          </div>

          <p className="text-xs leading-relaxed text-ink-500">
            Required columns: <span className="font-medium text-ink-700">EmployeeCode, FullName</span>. Optional: Email, Mobile, Role, Department, Designation, Location, Floor, Section, JoiningDate (YYYY-MM-DD), EmploymentType, Status. Existing records matched by code or email are updated; new accounts default to <code className="font-mono text-ink-700">Workforce@2026</code>.
          </p>
        </form>

        {previewing && (
          <div className="mt-4 rounded-lg border border-ink-200 bg-ink-50 p-3 text-xs text-ink-600">
            Scanning uploaded file rows &amp; checking column headers…
          </div>
        )}

        {preview && !result && (
          <div className={`mt-4 space-y-2 rounded-lg border p-3.5 text-xs ${preview.failedRows > 0 ? 'border-amber-200 bg-amber-50/40' : 'border-emerald-200 bg-emerald-50/40'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink-900">
                Live File Check · {preview.filename} (Header row #{preview.headerRow})
              </span>
              <div className="flex items-center gap-3 font-medium tabular-nums">
                <span>Total: {preview.totalRows}</span>
                <span className="text-emerald-700">Valid: {preview.validRows}</span>
                <span className={preview.failedRows > 0 ? 'text-red-600' : 'text-emerald-700'}>
                  Issues: {preview.failedRows}
                </span>
              </div>
            </div>
            {preview.detectedHeaders.length > 0 && (
              <p className="text-[11px] text-ink-500">
                Detected columns: {preview.detectedHeaders.join(', ')}
              </p>
            )}
            {preview.errors.length > 0 && (
              <div className="max-h-40 space-y-1 overflow-y-auto border-t border-amber-200 pt-2 text-red-700">
                {preview.errors.map((err, idx) => (
                  <p key={idx}>Row {err.row}: {err.message}</p>
                ))}
              </div>
            )}
          </div>
        )}

        {result && (
          <div className="mt-4 space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3.5 text-xs">
            <div className="grid grid-cols-2 gap-2 font-medium tabular-nums sm:grid-cols-5">
              <div>Total rows: {result.totalRows}</div>
              <div className="text-emerald-700">Saved: {result.importedRows}</div>
              <div className="text-brand-800">Created: {result.createdCount}</div>
              <div className="text-ink-700">Updated: {result.updatedCount}</div>
              <div className="text-red-600">Failed: {result.failedRows}</div>
            </div>
            {result.errors.length > 0 && (
              <div className="max-h-36 space-y-1 overflow-y-auto border-t border-emerald-200 pt-2 text-red-700">
                {result.errors.map((err, idx) => (
                  <p key={idx}>Row {err.row}: {err.message}</p>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      <Card>
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-brand-900">Import History</h2>
          <span className="text-xs tabular-nums text-ink-400">{batches.length} {batches.length === 1 ? 'batch' : 'batches'}</span>
        </div>
        {loadingHistory ? (
          <div className="p-4"><Skeleton lines={3} /></div>
        ) : batches.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-ink-500">
            No employee imports recorded yet. Upload an .xlsx or .csv file above to create a batch.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Date &amp; Time</th>
                  <th>File</th>
                  <th className="text-right">Total</th>
                  <th className="text-right">Saved</th>
                  <th className="text-right">Failed</th>
                  <th>Imported By</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="whitespace-nowrap tabular-nums">{formatDateTime(b.createdAt)}</td>
                    <td className="font-medium">{b.filename}</td>
                    <td className="text-right tabular-nums">{b.totalRows}</td>
                    <td className="text-right font-medium tabular-nums text-emerald-700">{b.importedRows}</td>
                    <td className="text-right tabular-nums">
                      <Badge tone={b.failedRows > 0 ? 'danger' : 'success'}>{b.failedRows}</Badge>
                    </td>
                    <td>{b.importedByName ?? '—'}</td>
                    <td className="text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {b.failedRows > 0 && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => setInspectBatch(b)}
                          >
                            View Issues ({b.failedRows})
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-danger btn-sm"
                          disabled={deletingId === b.id}
                          onClick={() => void handleDeleteBatch(b)}
                        >
                          {deletingId === b.id ? 'Deleting…' : 'Delete'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(inspectBatch)}
        onClose={() => setInspectBatch(null)}
        title={`Import Issues · ${inspectBatch?.filename ?? ''}`}
        description={inspectBatch ? `${inspectBatch.failedRows} failed row(s) out of ${inspectBatch.totalRows}` : undefined}
        size="lg"
        footer={
          <button type="button" className="btn-secondary btn-sm" onClick={() => setInspectBatch(null)}>
            Close
          </button>
        }
      >
        {inspectBatch && (
          <div className="space-y-1.5 text-xs">
            {inspectBatch.errors && inspectBatch.errors.length > 0 ? (
              inspectBatch.errors.map((err, idx) => (
                <div key={idx} className="rounded border border-red-200 bg-red-50/50 px-3 py-2 text-red-700">
                  <span className="font-semibold">Row {err.row}:</span> {err.message}
                </div>
              ))
            ) : (
              <p className="py-4 text-center text-ink-500">
                Row-level error details were not stored for this older batch. Re-select the file above to inspect its rows live.
              </p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
