import { useCallback, useEffect, useState } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, EmptyState, PageHeader, Skeleton } from '../../components/ui';

type ReportType = 'employee' | 'attendance' | 'checklist' | 'stock' | 'sales' | 'stock_vs_sales';

interface ReportPreview {
  title: string;
  columns: string[];
  rows: string[][];
}

interface StructureData {
  floors: { id: number; name: string }[];
  locations: { id: number; code: string; name: string }[];
}

export default function MallReports() {
  const toast = useToast();
  const { canAny, user } = useAuth();
  const isUnitHead = Boolean(user?.isSectionHead) && (user?.roleLevel ?? 0) < 40;
  const [structure, setStructure] = useState<StructureData | null>(null);
  const [reportType, setReportType] = useState<ReportType>('attendance');
  const [fromDate, setFromDate] = useState(() => todayDateString());
  const [toDate, setToDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');

  const [preview, setPreview] = useState<ReportPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get<StructureData>('/mall/structure').then(setStructure).catch(() => {});
  }, []);

  const buildParams = useCallback(() => {
    const params = new URLSearchParams({ reportType, fromDate, toDate });
    if (locationId) params.set('locationId', locationId);
    if (floorId) params.set('floorId', floorId);
    return params;
  }, [reportType, fromDate, toDate, locationId, floorId]);

  const load = useCallback(async () => {
    if (fromDate > toDate) {
      setError('From Date cannot be later than To Date.');
      setPreview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get<ReportPreview>(`/mall/reports/preview?${buildParams().toString()}`);
      setPreview(res);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, buildParams]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleExport = async (format: 'csv' | 'excel' | 'pdf') => {
    if (fromDate > toDate) {
      toast.error('From Date cannot be later than To Date.');
      return;
    }
    setExporting(format);
    try {
      const params = buildParams();
      params.set('format', format);
      const ext = format === 'excel' ? 'xlsx' : format;
      await downloadFile(`/mall/reports/export?${params.toString()}`, `BSC-${reportType}-report-${fromDate}-to-${toDate}.${ext}`);
      toast.success(`Exported ${format.toUpperCase()} report successfully.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="touch w-full space-y-4">
      <PageHeader
        title="Reports & Exports"
        description="Generate filtered operational reports from MySQL and export in CSV, Excel, or PDF."
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary btn-sm" disabled={Boolean(exporting)} onClick={() => void handleExport('csv')}>
              {exporting === 'csv' ? 'Exporting…' : 'Export CSV'}
            </button>
            <button type="button" className="btn-secondary btn-sm" disabled={Boolean(exporting)} onClick={() => void handleExport('excel')}>
              {exporting === 'excel' ? 'Exporting…' : 'Export Excel'}
            </button>
            <button type="button" className="btn-primary btn-sm" disabled={Boolean(exporting)} onClick={() => void handleExport('pdf')}>
              {exporting === 'pdf' ? 'Exporting…' : 'Export PDF'}
            </button>
          </div>
        }
      />

      {/* Report Controls */}
      <Card className="card-pad">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="label">Report Type</label>
            <select className="input font-semibold" value={reportType} onChange={(e) => setReportType(e.target.value as ReportType)}>
              <option value="employee">Employee</option>
              <option value="attendance">Attendance</option>
              {canAny('*', 'audit.conduct', 'audit.verify') && <option value="checklist">Daily Checklist</option>}
              {!isUnitHead && <option value="stock">Stock</option>}
              {(!isUnitHead || canAny('sales.view', 'sales.manage')) && <option value="sales">Sales</option>}
              {!isUnitHead && <option value="stock_vs_sales">Stock vs Sales</option>}
            </select>
          </div>
          <div>
            <label className="label">From Date</label>
            <input type="date" className="input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </div>
          <div>
            <label className="label">To Date</label>
            <input type="date" className="input" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>
          <div>
            <label className="label">Location</label>
            <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All Permitted Locations</option>
              {structure?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Floor</label>
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">All Floors</option>
              {structure?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
        </div>
      </Card>

      {/* Live Preview Table */}
      <Card>
        {error ? (
          <p role="alert" className="p-5 text-sm font-medium text-red-600">{error}</p>
        ) : loading ? (
          <div className="p-5"><Skeleton lines={6} /></div>
        ) : !preview || preview.rows.length === 0 ? (
          <EmptyState title="No matching records" description="No database records matched the selected report type and date range." />
        ) : (
          <div className="overflow-x-auto">
            <div className="border-b border-ink-100 px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-brand-900">{preview.title}</h2>
              <span className="text-xs text-ink-500">{preview.rows.length} record(s)</span>
            </div>
            <table className="table-base">
              <thead>
                <tr>
                  {preview.columns.map((col) => <th key={col}>{col}</th>)}
                </tr>
              </thead>
              <tbody>
                {preview.rows.slice(0, 200).map((row, idx) => (
                  <tr key={idx}>
                    {row.map((cell, cIdx) => <td key={cIdx}>{cell}</td>)}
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
