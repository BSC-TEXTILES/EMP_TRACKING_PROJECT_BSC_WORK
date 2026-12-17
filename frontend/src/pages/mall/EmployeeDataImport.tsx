import { useCallback, useEffect, useState } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, PageHeader, Skeleton } from '../../components/ui';

interface ImportBatch {
  id: number;
  filename: string;
  totalRows: number;
  importedRows: number;
  failedRows: number;
  duplicateRows: number;
  importedByName: string | null;
  createdAt: string;
}

interface ImportResult {
  totalRows: number;
  importedRows: number;
  createdCount: number;
  updatedCount: number;
  failedRows: number;
  errors: { row: number; message: string }[];
}

export default function EmployeeDataImport() {
  const toast = useToast();
  const [locations, setLocations] = useState<{ id: number; code: string; name: string }[]>([]);
  const [locationId, setLocationId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);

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

  const handleTemplate = async () => {
    try {
      await downloadFile('/mall/employees/import/template', 'BSC-employee-import-template.xlsx');
      toast.success('Employee import template downloaded.');
    } catch (err) {
      toast.error(errorMessage(err));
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
          <button type="button" className="btn-secondary btn-sm" onClick={() => void handleTemplate()}>
            Download Template (.xlsx)
          </button>
        }
      />

      <Card className="p-4 sm:p-5">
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
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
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
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
