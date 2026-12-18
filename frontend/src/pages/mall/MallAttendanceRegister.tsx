import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Badge, Card, EmptyState, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { MonthlyAttendanceMatrix } from '../../components/MonthlyAttendanceMatrix';

interface AttendanceRow {
  sl: number;
  employeeId: number;
  employeeCode: string;
  fullName: string;
  photoUrl?: string | null;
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
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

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

  useEffect(() => {
    const onRefresh = () => void load();
    window.addEventListener('app:refresh', onRefresh);
    return () => window.removeEventListener('app:refresh', onRefresh);
  }, [load]);

  useSocketEvent('mall:updated', () => {
    if (Object.keys(draft).length === 0) void load();
  });

  const effectiveStatus = (row: AttendanceRow): 'present' | 'absent' | 'not_marked' =>
    draft[row.employeeId] ?? row.status;

  const records = data?.records ?? [];
  const presentCount = records.filter((r) => effectiveStatus(r) === 'present').length;
  const absentCount = records.filter((r) => effectiveStatus(r) === 'absent').length;
  const notMarkedCount = records.filter((r) => effectiveStatus(r) === 'not_marked').length;
  const dirtyCount = Object.keys(draft).length;

  const totalPages = Math.max(1, Math.ceil(records.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleRecords = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return records.slice(start, start + pageSize);
  }, [records, safePage, pageSize]);

  const markVisiblePresent = () => {
    if (!data?.canEdit || visibleRecords.length === 0) return;
    if (!window.confirm(`Mark all ${visibleRecords.length} visible employee(s) as Present for ${data.dateFormatted}?`)) return;
    const next = { ...draft };
    for (const r of visibleRecords) {
      next[r.employeeId] = 'present';
    }
    setDraft(next);
  };

  const save = async () => {
    if (!data?.canEdit || saving) return;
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
    setPage(1);
  };

  const showLocationFilter = (structure?.locations.length ?? 0) > 1;
  const startIdx = records.length === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(records.length, safePage * pageSize);

  return (
    <div className="w-full space-y-4">
      {/* Header & Action Toolbar */}
      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-700 text-white">
              <Icon name="clock" size={19} />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight text-ink-900">
                {viewMode === 'monthly' ? 'Monthly Attendance Sheet (P/A)' : 'Daily Attendance Register'}
              </h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-500">
                <span>
                  {viewMode === 'monthly'
                    ? 'Month-wide P/A matrix register with click-to-toggle status and daily totals.'
                    : 'Manage and monitor employee attendance across all permitted locations.'}
                </span>
                {viewMode === 'daily' && data && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-ink-200 bg-ink-50 px-2 py-0.5 font-medium tabular-nums text-ink-700">
                    Date: {data.dateFormatted}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-ink-200 bg-ink-50 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('daily')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  viewMode === 'daily' ? 'bg-brand-700 text-white shadow-xs' : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                <Icon name="check" size={13} />
                <span>Daily Register</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('monthly')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  viewMode === 'monthly' ? 'bg-brand-700 text-white shadow-xs' : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                <Icon name="calendar" size={13} />
                <span>Monthly Sheet (P/A)</span>
              </button>
            </div>
            {viewMode === 'daily' && data?.canEdit && (
              <>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={visibleRecords.length === 0 || saving}
                  onClick={markVisiblePresent}
                >
                  <Icon name="users" size={14} />
                  <span>Mark Visible Present</span>
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={saving || dirtyCount === 0}
                  onClick={() => void save()}
                >
                  <Icon name="check" size={14} />
                  <span>{saving ? 'Saving…' : dirtyCount > 0 ? `Save / Update (${dirtyCount})` : 'Save / Update'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </Card>

      {viewMode === 'monthly' ? (
        <MonthlyAttendanceMatrix
          floors={structure?.floors ?? []}
          locations={structure?.locations ?? []}
          canEdit={Boolean(data?.canEdit)}
        />
      ) : (
        <>
          {/* Three Equal-Height KPI Cards */}
          <div className="grid gap-3 sm:grid-cols-3">
            <Card className="p-4 border-l-4 border-l-emerald-600">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Present Employees</p>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-700">{presentCount}</p>
                  <p className="mt-0.5 text-xs text-ink-500">Marked present for selected filters</p>
                </div>
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                  <Icon name="users" size={20} />
                </div>
              </div>
            </Card>

            <Card className="p-4 border-l-4 border-l-red-500">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Absent Employees</p>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-red-600">{absentCount}</p>
                  <p className="mt-0.5 text-xs text-ink-500">Marked absent for selected filters</p>
                </div>
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-600">
                  <Icon name="user" size={20} />
                </div>
              </div>
            </Card>

            <Card className="p-4 border-l-4 border-l-amber-500">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Not Marked</p>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-amber-700">{notMarkedCount}</p>
                  <p className="mt-0.5 text-xs text-ink-500">Pending attendance entry</p>
                </div>
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                  <Icon name="clock" size={20} />
                </div>
              </div>
            </Card>
          </div>

          {/* Smart Filters */}
          <Card className="card-pad">
            <div className={`grid gap-3 sm:grid-cols-2 ${showLocationFilter ? 'lg:grid-cols-7' : 'lg:grid-cols-6'}`}>
              <div>
                <label className="label">Attendance Date</label>
                <input
                  type="date"
                  className="input font-medium"
                  value={date}
                  max={todayDateString()}
                  onChange={(e) => { setDate(e.target.value || todayDateString()); setPage(1); }}
                />
              </div>
              <div>
                <label className="label">Search Employee</label>
                <div className="relative">
                  <Icon name="search" size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" />
                  <input
                    className="input pl-8"
                    placeholder="Name or Employee ID…"
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                  />
                </div>
              </div>
              {showLocationFilter && (
                <div>
                  <label className="label">Location</label>
                  <select className="input" value={locationId} onChange={(e) => { setLocationId(e.target.value); setPage(1); }}>
                    <option value="">All Permitted Stores</option>
                    {structure?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label className="label">Floor</label>
                <select className="input" value={floorId} onChange={(e) => { setFloorId(e.target.value); setPage(1); }}>
                  <option value="">All Floors</option>
                  {structure?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Section</label>
                <select className="input" value={sectionId} onChange={(e) => { setSectionId(e.target.value); setPage(1); }}>
                  <option value="">All Sections</option>
                  {structure?.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Designation</label>
                <select className="input" value={designationId} onChange={(e) => { setDesignationId(e.target.value); setPage(1); }}>
                  <option value="">All Designations</option>
                  {structure?.designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                </select>
              </div>
              <div className="flex items-end">
                <button type="button" className="btn-secondary w-full" onClick={clearFilters}>
                  <Icon name="filter" size={14} />
                  <span>Clear Filters</span>
                </button>
              </div>
            </div>
          </Card>

          {/* Attendance Table */}
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 bg-ink-50/60 px-4 py-2.5 text-xs text-ink-600">
              <span>
                Showing <strong className="text-ink-900">{startIdx}–{endIdx}</strong> of <strong className="text-ink-900">{records.length}</strong> employee(s)
                {dirtyCount > 0 && (
                  <span className="ml-2 rounded bg-brand-100 px-2 py-0.5 font-semibold text-brand-800">
                    {dirtyCount} unsaved change(s)
                  </span>
                )}
              </span>
              <div className="flex items-center gap-2">
                <label className="text-ink-500">Show:</label>
                <select
                  aria-label="Rows per page"
                  className="input h-7 w-auto py-0 text-xs"
                  value={pageSize}
                  onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={200}>200</option>
                  <option value={1000}>All</option>
                </select>
              </div>
            </div>

            {error ? (
              <p role="alert" className="p-5 text-sm text-red-600">{error}</p>
            ) : loading ? (
              <div className="p-5"><Skeleton lines={6} /></div>
            ) : records.length === 0 ? (
              <EmptyState title="No employees found" description="Try adjusting the selected date or filters." />
            ) : (
              <div className="max-h-[65vh] overflow-auto">
                <table className="table-base">
                  <thead className="sticky top-0 z-10 shadow-2xs">
                    <tr>
                      <th className="w-16">SL. No.</th>
                      <th className="w-32">Employee ID</th>
                      <th>Employee</th>
                      <th>Floor</th>
                      <th>Section</th>
                      <th>Designation</th>
                      <th className="w-36">Attendance Status</th>
                      <th className="w-44 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRecords.map((row) => {
                      const st = effectiveStatus(row);
                      const isModified = Boolean(draft[row.employeeId]);
                      return (
                        <tr key={row.employeeId} className={isModified ? 'bg-brand-50/40' : undefined}>
                          <td className="text-ink-500">{row.sl}</td>
                          <td className="font-mono font-semibold text-brand-800">{row.employeeCode}</td>
                          <td>
                            <div className="flex items-center gap-2.5">
                              <Avatar name={row.fullName} src={row.photoUrl} size={32} />
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-ink-900">{row.fullName}</p>
                                {row.locationCode && (
                                  <p className="text-[11px] text-ink-500">{row.locationCode}</p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td>{row.floorName}</td>
                          <td>{row.sectionName}</td>
                          <td>{row.designationTitle}</td>
                          <td>
                            {st === 'present' ? (
                              <Badge tone="success">Present</Badge>
                            ) : st === 'absent' ? (
                              <Badge tone="danger">Absent</Badge>
                            ) : (
                              <Badge tone="warning">Not Marked</Badge>
                            )}
                          </td>
                          <td>
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                disabled={!data?.canEdit}
                                onClick={() => setDraft((d) => ({ ...d, [row.employeeId]: 'present' }))}
                                className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                                  st === 'present'
                                    ? 'bg-emerald-600 text-white shadow-xs'
                                    : 'border border-ink-300 bg-surface text-ink-600 hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-700'
                                }`}
                              >
                                Present
                              </button>
                              <button
                                type="button"
                                disabled={!data?.canEdit}
                                onClick={() => setDraft((d) => ({ ...d, [row.employeeId]: 'absent' }))}
                                className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                                  st === 'absent'
                                    ? 'bg-red-600 text-white shadow-xs'
                                    : 'border border-ink-300 bg-surface text-ink-600 hover:border-red-400 hover:bg-red-50 hover:text-red-700'
                                }`}
                              >
                                Absent
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {records.length > pageSize && (
              <div className="flex items-center justify-between border-t border-ink-200 px-4 py-2.5 text-xs text-ink-600">
                <span>Page {safePage} of {totalPages}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
