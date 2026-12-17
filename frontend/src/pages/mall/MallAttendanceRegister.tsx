import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, PageHeader, Skeleton } from '../../components/ui';
import { MonthlyAttendanceMatrix } from '../../components/MonthlyAttendanceMatrix';

interface AttendanceRow {
  sl: number;
  employeeId: number;
  employeeCode: string;
  fullName: string;
  locationCode: string | null;
  floorName: string;
  sectionName: string;
  designationTitle: string;
  status: 'present' | 'absent' | 'not_marked';
  notes: string | null;
}

interface RegisterResponse {
  date: string;
  dateFormatted: string;
  canEdit: boolean;
  summary: {
    total: number;
    presentCount: number;
    absentCount: number;
    notMarkedCount: number;
  };
  records: AttendanceRow[];
}

interface StructureData {
  floors: { id: number; name: string }[];
  sections: { id: number; name: string }[];
  designations: { id: number; title: string }[];
  locations: { id: number; code: string; name: string }[];
}

export default function MallAttendanceRegister() {
  const toast = useToast();
  const [date, setDate] = useState(() => todayDateString());
  const [search, setSearch] = useState('');
  const [floorId, setFloorId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [locationId, setLocationId] = useState('');

  const [structure, setStructure] = useState<StructureData | null>(null);
  const [data, setData] = useState<RegisterResponse | null>(null);
  const [draft, setDraft] = useState<Record<number, 'present' | 'absent'>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState<'daily' | 'monthly'>('daily');

  useEffect(() => {
    api.get<StructureData>('/mall/structure').then(setStructure).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ date });
      if (search.trim()) params.set('search', search.trim());
      if (floorId) params.set('floorId', floorId);
      if (sectionId) params.set('sectionId', sectionId);
      if (designationId) params.set('designationId', designationId);
      if (locationId) params.set('locationId', locationId);

      const res = await api.get<RegisterResponse>(`/mall/attendance-register?${params.toString()}`);
      setData(res);
      setDraft({});
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [date, search, floorId, sectionId, designationId, locationId]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);

  const effectiveStatus = (row: AttendanceRow): 'present' | 'absent' | 'not_marked' =>
    draft[row.employeeId] ?? row.status;

  const records = data?.records ?? [];
  const presentCount = records.filter((r) => effectiveStatus(r) === 'present').length;
  const absentCount = records.filter((r) => effectiveStatus(r) === 'absent').length;
  const notMarkedCount = records.filter((r) => effectiveStatus(r) === 'not_marked').length;
  const dirtyCount = Object.keys(draft).length;

  const markVisiblePresent = () => {
    if (!data?.canEdit || records.length === 0) return;
    if (!window.confirm(`Mark all ${records.length} visible employee(s) as Present for ${data.dateFormatted}?`)) return;
    const next = { ...draft };
    for (const r of records) {
      next[r.employeeId] = 'present';
    }
    setDraft(next);
  };

  const save = async () => {
    if (!data?.canEdit) return;
    const entries = Object.entries(draft).map(([empId, status]) => ({
      employeeId: Number(empId),
      status,
    }));
    if (entries.length === 0) {
      toast.info('No attendance changes to save.');
      return;
    }
    setSaving(true);
    try {
      await api.post('/mall/attendance-register', { date, entries });
      toast.success(`Saved attendance for ${entries.length} employee(s) on ${data.dateFormatted}.`);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const clearFilters = () => {
    setSearch('');
    setFloorId('');
    setSectionId('');
    setDesignationId('');
    setLocationId('');
  };

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title={viewMode === 'monthly' ? 'Monthly Attendance Sheet (P/A)' : 'Daily Attendance Register'}
        description={
          viewMode === 'monthly'
            ? 'Month-wide P/A matrix register with click-to-toggle status and daily totals.'
            : data
              ? `Selected Attendance Date: ${data.dateFormatted}`
              : 'Mark and manage daily employee attendance.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-ink-300 bg-ink-50 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('daily')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                  viewMode === 'daily' ? 'bg-brand-700 text-white' : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                Daily Register
              </button>
              <button
                type="button"
                onClick={() => setViewMode('monthly')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                  viewMode === 'monthly' ? 'bg-brand-700 text-white' : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                Monthly Sheet (P/A)
              </button>
            </div>
            {viewMode === 'daily' && data?.canEdit && (
              <>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={records.length === 0}
                  onClick={markVisiblePresent}
                >
                  Mark Visible Present
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={saving || dirtyCount === 0}
                  onClick={() => void save()}
                >
                  {saving ? 'Saving…' : dirtyCount > 0 ? `Save / Update (${dirtyCount})` : 'Save / Update'}
                </button>
              </>
            )}
          </div>
        }
      />

      {viewMode === 'monthly' ? (
        <MonthlyAttendanceMatrix
          floors={structure?.floors ?? []}
          locations={structure?.locations ?? []}
          canEdit={Boolean(data?.canEdit)}
        />
      ) : (
        <>

      {/* Live Summary Strip */}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="card-pad border-l-4 border-l-emerald-600">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Present Count</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">{presentCount}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-red-500">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Absent Count</p>
          <p className="mt-1 text-2xl font-bold text-red-600">{absentCount}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-amber-500">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Not Marked Count</p>
          <p className="mt-1 text-2xl font-bold text-amber-700">{notMarkedCount}</p>
        </Card>
      </div>

      {/* Date, Search & Filters */}
      <Card className="card-pad space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <label className="label">Attendance Date</label>
            <input type="date" className="input font-semibold" value={date} max={todayDateString()} onChange={(e) => setDate(e.target.value || todayDateString())} />
          </div>
          <div>
            <label className="label">Search Employee</label>
            <input className="input" placeholder="Name or Employee ID…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div>
            <label className="label">Floor</label>
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">All Floors</option>
              {structure?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Section</label>
            <select className="input" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
              <option value="">All Sections</option>
              {structure?.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Designation</label>
            <select className="input" value={designationId} onChange={(e) => setDesignationId(e.target.value)}>
              <option value="">All Designations</option>
              {structure?.designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
          </div>
          <div className="flex items-end">
            <button type="button" className="btn-secondary w-full" onClick={clearFilters}>
              Clear Filters
            </button>
          </div>
        </div>
      </Card>

      {/* Attendance Table */}
      <Card>
        {error ? (
          <p role="alert" className="p-5 text-sm text-red-600">{error}</p>
        ) : loading ? (
          <div className="p-5"><Skeleton lines={6} /></div>
        ) : records.length === 0 ? (
          <EmptyState title="No employees found" description="Try adjusting the selected filters." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-14">SL.</th>
                  <th>Employee ID</th>
                  <th>Employee Name</th>
                  <th>Floor</th>
                  <th>Section</th>
                  <th>Designation</th>
                  <th className="text-center">Present</th>
                  <th className="text-center">Absent</th>
                </tr>
              </thead>
              <tbody>
                {records.map((row) => {
                  const st = effectiveStatus(row);
                  return (
                    <tr key={row.employeeId}>
                      <td className="text-ink-500">{row.sl}</td>
                      <td className="font-mono font-semibold text-brand-800">{row.employeeCode}</td>
                      <td>
                        <p className="font-semibold text-ink-900">{row.fullName}</p>
                        {st === 'not_marked' && <Badge tone="warning" className="mt-0.5">Not Marked</Badge>}
                      </td>
                      <td>{row.floorName}</td>
                      <td>{row.sectionName}</td>
                      <td>{row.designationTitle}</td>
                      <td className="text-center">
                        <button
                          type="button"
                          disabled={!data?.canEdit}
                          onClick={() => setDraft((d) => ({ ...d, [row.employeeId]: 'present' }))}
                          className={`rounded-md px-3 py-1 text-xs font-bold transition ${
                            st === 'present'
                              ? 'bg-emerald-600 text-white shadow-xs'
                              : 'border border-ink-300 bg-white text-ink-600 hover:bg-emerald-50'
                          }`}
                        >
                          Present
                        </button>
                      </td>
                      <td className="text-center">
                        <button
                          type="button"
                          disabled={!data?.canEdit}
                          onClick={() => setDraft((d) => ({ ...d, [row.employeeId]: 'absent' }))}
                          className={`rounded-md px-3 py-1 text-xs font-bold transition ${
                            st === 'absent'
                              ? 'bg-red-600 text-white shadow-xs'
                              : 'border border-ink-300 bg-white text-ink-600 hover:bg-red-50'
                          }`}
                        >
                          Absent
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
        </>
      )}
    </div>
  );
}
