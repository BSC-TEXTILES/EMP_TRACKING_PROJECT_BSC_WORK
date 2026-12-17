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
      if (struct.locations.length > 0 && !locationId) {
        setLocationId(String(struct.locations[0].id));
      }
      setBatches(hist.batches);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoadingHistory(false);
    }
  }, [locationId, toast]);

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
    <div className="mx-auto max-w-[1200px] space-y-5">
      <PageHeader
        title="Employee Data Import"
        description="Upload an Excel (.xlsx) or CSV file to create or update employee master details in MySQL."
        actions={
          <button type="button" className="btn-secondary btn-sm" onClick={() => void handleTemplate()}>
            Download Excel Template
          </button>
        }
      />

      <Card className="card-pad">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Default Store / Location (when not specified in file)">
              <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Upload Employee Excel / CSV File" required>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                className="input text-xs"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                required
              />
            </Field>
          </div>

          <div className="rounded-lg border border-ink-200 bg-ink-50 p-3 text-xs text-ink-600">
            Supported columns: <strong>EmployeeCode</strong>, <strong>FullName</strong>, Email, Mobile, Role, Department, Designation, Location, Floor, Section, JoiningDate (YYYY-MM-DD), EmploymentType, Status. Existing employees matched by EmployeeCode or Email are updated; new employees are created with default password <code className="font-mono">Workforce@2026</code>.
          </div>

          <div className="flex justify-end">
            <button type="submit" className="btn-primary" disabled={busy || !file}>
              {busy ? 'Importing & Saving…' : 'Upload & Save Employees'}
            </button>
          </div>
        </form>

        {result && (
          <div className="mt-4 space-y-2 rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 text-xs">
            <div className="grid grid-cols-2 gap-2 font-semibold sm:grid-cols-5">
              <div>Total Rows: {result.totalRows}</div>
              <div className="text-emerald-700">Saved: {result.importedRows}</div>
              <div className="text-brand-800">Created: {result.createdCount}</div>
              <div className="text-blue-700">Updated: {result.updatedCount}</div>
              <div className="text-red-600">Failed: {result.failedRows}</div>
            </div>
            {result.errors.length > 0 && (
              <div className="max-h-40 overflow-y-auto border-t border-emerald-200 pt-2 space-y-1 text-red-700">
                {result.errors.map((err, idx) => (
                  <p key={idx}>Row {err.row}: {err.message}</p>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      <Card>
        <div className="border-b border-ink-100 px-4 py-3">
          <h2 className="text-sm font-bold text-brand-900">Recent Employee Import History</h2>
        </div>
        {loadingHistory ? (
          <div className="p-4"><Skeleton lines={4} /></div>
        ) : batches.length === 0 ? (
          <EmptyState compact title="No employee imports yet" description="Uploaded employee Excel batches will appear here." />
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
                    <td className="whitespace-nowrap">{formatDateTime(b.createdAt)}</td>
                    <td className="font-medium">{b.filename}</td>
                    <td className="text-right">{b.totalRows}</td>
                    <td className="text-right font-semibold text-emerald-700">{b.importedRows}</td>
                    <td className="text-right">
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
