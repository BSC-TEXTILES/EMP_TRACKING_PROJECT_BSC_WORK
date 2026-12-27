import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, downloadFile, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Card, Modal, Skeleton } from './ui';
import { Icon } from './icons';
import { BULK_OPTIONS, MONTH_CODES, type FilterOptions } from './attendance/attendanceShared';

interface Totals {
  /** Includes holidayPresent. */
  present: number;
  holidayPresent: number;
  morningHalf: number;
  afternoonHalf: number;
  absent: number;
  leave: number;
  onDuty: number;
  weeklyOff: number;
  holidays: number;
  notMarked: number;
  workingDays: number;
  attendedDays: number;
}

interface MatrixRow {
  sl: number;
  employeeId: number;
  employeeCode: string;
  fullName: string;
  locationCode: string;
  floorName: string;
  sectionName: string;
  days: Record<number, { code: string; auto: boolean; holiday?: string }>;
  totals: Totals;
  attendancePct: number | null;
}

interface MatrixResponse {
  month: string;
  daysInMonth: number;
  canEdit: boolean;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  dailyTotals: { day: number; date: string; present: number; half: number; absent: number; leave: number; onDuty: number }[];
  rows: MatrixRow[];
}

export function MonthlyAttendanceMatrix({ options }: { options: FilterOptions | null }) {
  const toast = useToast();
  const [month, setMonth] = useState(() => todayDateString().slice(0, 7));
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<MatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [editCell, setEditCell] = useState<{ row: MatrixRow; day: number; date: string } | null>(null);
  const [editValue, setEditValue] = useState('present');
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState<'' | 'xlsx' | 'pdf' | 'salary'>('');

  useEffect(() => {
    const t = window.setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 350);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const queryString = useCallback(
    (extra: Record<string, string> = {}) => {
      const params = new URLSearchParams({ month, ...extra });
      if (locationId) params.set('locationId', locationId);
      if (floorId) params.set('floorId', floorId);
      if (sectionId) params.set('sectionId', sectionId);
      if (departmentId) params.set('departmentId', departmentId);
      if (search) params.set('search', search);
      return params.toString();
    },
    [month, locationId, floorId, sectionId, departmentId, search],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<MatrixResponse>(`/mall/attendance/monthly?${queryString({ page: String(page), pageSize: String(pageSize) })}`);
      setData(res);
      if (res.page !== page) setPage(res.page);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [queryString, page, pageSize, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useSocketEvent('attendance:updated', () => { if (!editCell) void load(); });

  const saveCell = async (override?: { reason: string }) => {
    if (!editCell) return;
    const opt = BULK_OPTIONS.find((o) => o.value === editValue);
    if (!opt) return;
    setSaving(true);
    try {
      await api.post('/mall/attendance-register', {
        date: editCell.date,
        source: 'monthly',
        entries: [{ employeeId: editCell.row.employeeId, status: opt.status, halfDaySession: opt.session }],
        ...(override ? { override } : {}),
      });
      toast.success(`${editCell.row.fullName}: ${opt.label} on ${editCell.date}.`);
      setEditCell(null);
      await load();
    } catch (err) {
      const details = err instanceof ApiError ? (err.details as { holiday?: boolean } | undefined) : undefined;
      if (err instanceof ApiError && err.status === 409 && details?.holiday && !override) {
        const reason = window.prompt(`${err.message}\n\nEnter a reason to override (HR / Super Admin only):`);
        if (reason && reason.trim().length >= 5) {
          setSaving(false);
          await saveCell({ reason: reason.trim() });
          return;
        }
      } else {
        toast.error(errorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  const doExport = async (format: 'xlsx' | 'pdf') => {
    setExporting(format);
    try {
      await downloadFile(`/mall/attendance/monthly/export?${queryString({ format })}`, `BSC-monthly-attendance-${month}.${format}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting('');
    }
  };

  const salarySheet = async () => {
    setExporting('salary');
    try {
      await downloadFile(`/mall/attendance/monthly/salary?${queryString({})}`, `BSC-salary-attendance-${month}.xlsx`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting('');
    }
  };

  const floors = (options?.floors ?? []).filter((f) => !locationId || f.locationId === null || String(f.locationId) === locationId);
  const sections = (options?.sections ?? []).filter(
    (s) => (!floorId || String(s.floorId) === floorId) && (!locationId || s.locationId === null || String(s.locationId) === locationId),
  );
  const departments = (options?.departments ?? []).filter((d) => !locationId || d.locationId === null || String(d.locationId) === locationId);
  const todayStr = todayDateString();

  return (
    <div className="space-y-4">
      <Card className="card-pad space-y-3">
        <div className="grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-7">
          <div>
            <label className="label" htmlFor="m-month">Month</label>
            <input id="m-month" type="month" className="input" value={month} onChange={(e) => { setMonth(e.target.value || todayStr.slice(0, 7)); setPage(1); }} />
          </div>
          <div>
            <label className="label" htmlFor="m-loc">Location</label>
            <select id="m-loc" className="input" value={locationId} onChange={(e) => { setLocationId(e.target.value); setFloorId(''); setSectionId(''); setDepartmentId(''); setPage(1); }}>
              <option value="">All Permitted Stores</option>
              {options?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="m-floor">Floor</label>
            <select id="m-floor" className="input" value={floorId} onChange={(e) => { setFloorId(e.target.value); setSectionId(''); setPage(1); }}>
              <option value="">All Floors</option>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="m-section">Section</label>
            <select id="m-section" className="input" value={sectionId} onChange={(e) => { setSectionId(e.target.value); setPage(1); }}>
              <option value="">All Sections</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="m-dept">Department</label>
            <select id="m-dept" className="input" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setPage(1); }}>
              <option value="">All Departments</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="m-search">Search</label>
            <input id="m-search" className="input" placeholder="Name or Employee ID" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn-primary btn-sm flex-1 whitespace-nowrap" title="One line per employee: present, absent, half days, leave, late days and days to pay" disabled={!data || data.total === 0 || Boolean(exporting)} onClick={() => void salarySheet()}>
              {exporting === 'salary' ? '…' : 'Salary sheet'}
            </button>
            <button type="button" className="btn-secondary btn-sm flex-1" disabled={!data || data.total === 0 || Boolean(exporting)} onClick={() => void doExport('xlsx')}>
              <Icon name="download" size={14} />
              <span>{exporting === 'xlsx' ? '…' : 'Excel'}</span>
            </button>
            <button type="button" className="btn-secondary btn-sm flex-1" disabled={!data || data.total === 0 || Boolean(exporting)} onClick={() => void doExport('pdf')}>
              <Icon name="printer" size={14} />
              <span>{exporting === 'pdf' ? '…' : 'PDF'}</span>
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {Object.entries(MONTH_CODES).filter(([c]) => c !== '-').map(([code, meta]) => (
            <span key={code} className={`rounded px-1.5 py-0.5 font-semibold ${meta.cls}`}>{code} = {meta.label}</span>
          ))}
          <span className="rounded px-1.5 py-0.5 text-ink-500">· = Not marked · italic = from calendar · Half day = 0.5 day</span>
        </div>
      </Card>

      <Card className="overflow-hidden">
        {loading && !data ? (
          <div className="p-4"><Skeleton lines={8} /></div>
        ) : !data || data.rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-ink-500">No employees matched the selected filters.</div>
        ) : (
          <div className={`max-h-[70vh] overflow-auto ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-20 bg-brand-900 text-white">
                <tr>
                  <th className="sticky left-0 z-30 border-b border-r border-slate-700 bg-brand-900 px-3 py-2.5 text-left font-semibold whitespace-nowrap">Code</th>
                  <th className="sticky left-[88px] z-30 border-b border-r border-slate-700 bg-brand-900 px-3 py-2.5 text-left font-semibold whitespace-nowrap">Employee</th>
                  <th className="border-b border-r border-slate-700 px-2 py-2.5 text-left font-semibold">Loc</th>
                  {data.dailyTotals.map((dt) => (
                    <th key={dt.day} className="min-w-[30px] border-b border-r border-slate-700 px-1 py-2.5 text-center font-semibold tabular-nums">{dt.day}</th>
                  ))}
                  {['P', 'HP', '½', 'A', 'L', 'OD', 'WO', 'Hol', 'NM', 'Days', '%'].map((h) => (
                    <th key={h} className="border-b border-r border-slate-700 bg-brand-800 px-2 py-2.5 text-center font-semibold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.employeeId} className="hover:bg-ink-50">
                    <td className="sticky left-0 z-10 border-b border-r border-ink-200 bg-surface px-3 py-2 font-mono text-[11px] font-medium whitespace-nowrap">{row.employeeCode}</td>
                    <td className="sticky left-[88px] z-10 border-b border-r border-ink-200 bg-surface px-3 py-2 font-medium text-ink-900 whitespace-nowrap">{row.fullName}</td>
                    <td className="border-b border-r border-ink-200 px-2 py-2 text-ink-600">{row.locationCode}</td>
                    {data.dailyTotals.map((dt) => {
                      const cell = row.days[dt.day] ?? { code: '', auto: false };
                      const meta = MONTH_CODES[cell.code];
                      const editable = data.canEdit && cell.code !== '-' && dt.date <= todayStr;
                      return (
                        <td
                          key={dt.day}
                          onClick={() => {
                            if (!editable) return;
                            setEditValue(cell.code === 'MH' ? 'morning' : cell.code === 'AH' ? 'afternoon' : cell.code === 'A' ? 'absent' : cell.code === 'L' ? 'leave' : cell.code === 'HP' ? 'holiday_present' : cell.code === 'GH' || cell.code === 'CH' ? 'holiday' : 'present');
                            setEditCell({ row, day: dt.day, date: dt.date });
                          }}
                          title={`${row.fullName} · ${dt.date}${meta ? ` · ${meta.label}` : ' · Not marked'}${cell.holiday ? ` (${cell.holiday})` : ''}`}
                          className={`border-b border-r border-ink-200 text-center font-semibold tabular-nums select-none ${meta?.cls ?? 'text-ink-300'} ${cell.auto ? 'italic opacity-80' : ''} ${editable ? 'cursor-pointer hover:ring-2 hover:ring-inset hover:ring-brand-500' : ''}`}
                        >
                          {cell.code || '·'}
                        </td>
                      );
                    })}
                    {[
                      row.totals.present - row.totals.holidayPresent,
                      row.totals.holidayPresent,
                      row.totals.morningHalf + row.totals.afternoonHalf,
                      row.totals.absent,
                      row.totals.leave,
                      row.totals.onDuty,
                      row.totals.weeklyOff,
                      row.totals.holidays,
                      row.totals.notMarked,
                      row.totals.attendedDays,
                    ].map((v, i) => (
                      <td key={i} className="border-b border-r border-ink-200 px-2 py-2 text-center font-semibold tabular-nums">{v}</td>
                    ))}
                    <td className="border-b border-ink-200 px-2 py-2 text-center font-semibold tabular-nums text-brand-800">
                      {row.attendancePct === null ? '—' : `${row.attendancePct}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0 z-20 text-xs font-semibold tabular-nums">
                <tr className="bg-emerald-100 text-emerald-900">
                  <td colSpan={3} className="border-t border-r border-ink-300 px-3 py-2 text-right">Present (page)</td>
                  {data.dailyTotals.map((dt) => <td key={dt.day} className="border-t border-r border-ink-300 px-1 py-2 text-center">{dt.present + dt.onDuty}</td>)}
                  <td colSpan={11} className="border-t border-ink-300" />
                </tr>
                <tr className="bg-sky-100 text-sky-900">
                  <td colSpan={3} className="border-t border-r border-ink-300 px-3 py-2 text-right">Half day (page)</td>
                  {data.dailyTotals.map((dt) => <td key={dt.day} className="border-t border-r border-ink-300 px-1 py-2 text-center">{dt.half}</td>)}
                  <td colSpan={11} className="border-t border-ink-300" />
                </tr>
                <tr className="bg-red-100 text-red-900">
                  <td colSpan={3} className="border-t border-r border-ink-300 px-3 py-2 text-right">Absent (page)</td>
                  {data.dailyTotals.map((dt) => <td key={dt.day} className="border-t border-r border-ink-300 px-1 py-2 text-center">{dt.absent}</td>)}
                  <td colSpan={11} className="border-t border-ink-300" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {data && data.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-200 px-4 py-2.5 text-xs text-ink-600">
            <span>
              Showing <strong className="text-ink-900">{(data.page - 1) * data.pageSize + 1}–{Math.min(data.total, data.page * data.pageSize)}</strong> of{' '}
              <strong className="text-ink-900">{data.total}</strong> employee(s)
            </span>
            <div className="flex items-center gap-2">
              <label htmlFor="m-size" className="text-ink-500">Rows per page</label>
              <select id="m-size" className="input h-7 w-auto py-0 text-xs" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <button type="button" className="btn-secondary btn-sm" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>Previous</button>
              <span>Page {data.page} of {data.totalPages}</span>
              <button type="button" className="btn-secondary btn-sm" disabled={data.page >= data.totalPages} onClick={() => setPage(data.page + 1)}>Next</button>
            </div>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(editCell)}
        onClose={() => setEditCell(null)}
        title="Update attendance"
        description={editCell ? `${editCell.row.fullName} · ${editCell.date}` : undefined}
        size="sm"
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setEditCell(null)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={saving} onClick={() => void saveCell()}>{saving ? 'Saving…' : 'Save'}</button>
          </>
        }
      >
        <label className="label" htmlFor="m-edit">Attendance</label>
        <select id="m-edit" className="input" value={editValue} onChange={(e) => setEditValue(e.target.value)}>
          {BULK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </Modal>
    </div>
  );
}
