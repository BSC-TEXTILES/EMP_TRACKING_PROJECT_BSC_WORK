import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { cx, todayDateString } from '../../lib/format';
import { showList } from '../../lib/motion';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Badge, Card, ConfirmDialog, EmptyState, Modal, Skeleton, PageHeader, Tabs } from '../../components/ui';
import { Icon } from '../../components/icons';
import { MonthlyAttendanceMatrix } from '../../components/MonthlyAttendanceMatrix';
import { HolidayCalendar } from '../../components/attendance/HolidayCalendar';
import { GroomingPolicyModal } from '../../components/attendance/GroomingPolicyModal';
import { CountTiles, type CountTile } from '../../components/attendance/CountTiles';
import { StatusButtons, StatusSelect } from '../../components/attendance/StatusControls';
import { ShiftName, ShiftRequests, useShiftWaiting, type PendingShift, type ShiftMode } from '../../components/attendance/ShiftChange';
import {
  BULK_OPTIONS,
  type AnyStatus,
  type EffectiveStatus,
  type FilterOptions,
  type HalfSession,
  type SessionTimes,
} from '../../components/attendance/attendanceShared';

interface AttendanceRow {
  employeeId: number;
  employeeCode: string;
  fullName: string;
  photoUrl?: string | null;
  locationCode: string | null;
  floorName: string;
  sectionName: string;
  gender: 'male' | 'female' | 'other' | null;
  shiftCode: string | null;
  pendingShift: PendingShift | null;
  /** Null until somebody types it in or the QR code is scanned. */
  arrivalTime: string | null;
  groomingItems?: GroomingItem[];
  groomingCompliance?: GroomingCompliance;
  genderMissing?: boolean;
  isQrVerified?: boolean;
  isLateArrival?: boolean;
  lateMinutes?: number;
  status: EffectiveStatus;
  halfDaySession: HalfSession | null;
  isMarked: boolean;
  isAutoStatus: boolean;
  dayType: 'working' | 'weekly_off' | 'government_holiday' | 'company_holiday';
  holidayName: string | null;
  markedAt: string | null;
}

interface Summary {
  total: number;
  presentCount: number;
  holidayPresentCount: number;
  halfDayCount: number;
  morningHalfCount: number;
  afternoonHalfCount: number;
  absentCount: number;
  onLeaveCount: number;
  weeklyOffCount: number;
  holidayCount: number;
  notMarkedCount: number;
  lateArrivalsCount?: number;
  groomingCompletedCount?: number;
  groomingPendingCount?: number;
}

interface RegisterResponse {
  date: string;
  dateFormatted: string;
  isFuture: boolean;
  canEdit: boolean;
  canOverride: boolean;
  shiftMode: ShiftMode;
  sessionTimes: SessionTimes;
  holidays: { name: string; type: 'government' | 'company'; description: string | null; locations: string[]; allLocations: boolean }[];
  summary: Summary;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  records: AttendanceRow[];
}

interface SaveResponse {
  saved: number;
  unchanged: number;
  conflicts: { employeeId: number; fullName: string; currentStatus: string }[];
  marked: { employeeId: number; markedAt: string }[];
}

interface Change { row: AttendanceRow; status: AnyStatus; session: HalfSession | null; arrivalTime?: string }

type GroomingItem = { key: string; label: string; status: 'completed' | 'pending' | 'not_applicable'; checkedAt: string | null; remarks: string | null };
type GroomingCompliance = { checked: number; applicable: number; pending: number; notApplicable: number; isCompliant: boolean; label: string };
type GroomingUpdate = { employeeId: number; date: string; items: GroomingItem[]; compliance: GroomingCompliance };

/** Same rule as the server: N/A items leave the denominator, unchecked ones are pending. */
function groomingCompliance(items: { status: GroomingItem['status'] }[]): GroomingCompliance {
  const checked = items.filter((i) => i.status === 'completed').length;
  const notApplicable = items.filter((i) => i.status === 'not_applicable').length;
  const applicable = items.length - notApplicable;
  const isCompliant = applicable > 0 && checked === applicable;
  return { checked, applicable, pending: applicable - checked, notApplicable, isCompliant, label: `${checked}/${applicable} ${isCompliant ? 'Compliant' : 'Pending'}` };
}

function useDebounced<T>(value: T, delay: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), delay);
    return () => window.clearTimeout(t);
  }, [value, delay]);
  return v;
}

const EMPTY_FILTERS = { locationId: '', floorId: '', sectionId: '', departmentId: '', designationId: '', shiftCode: '', gender: '', status: '', attendanceType: '', lateOnly: '', groomingStatus: '' };
type Filters = typeof EMPTY_FILTERS;
/** Those kept behind "More filters". */
const MORE: (keyof Filters)[] = ['floorId', 'sectionId', 'departmentId', 'designationId', 'shiftCode', 'gender', 'attendanceType'];
const WORKED = new Set<EffectiveStatus>(['not_marked', 'present', 'holiday_present', 'half_day', 'on_duty']);

export default function MallAttendanceRegister() {
  const toast = useToast();
  const [viewMode, setViewMode] = useState<'daily' | 'shifts' | 'monthly' | 'holidays'>('daily');
  const [options, setOptions] = useState<FilterOptions | null>(null);
  const waitingShifts = useShiftWaiting();

  const [date, setDate] = useState(() => todayDateString());
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim(), 350);
  // The dashboard opens this page with the store, department or status already chosen.
  const [filters, setFilters] = useState<Filters>(() => {
    const url = new URLSearchParams(window.location.search);
    return Object.fromEntries(Object.keys(EMPTY_FILTERS).map((k) => [k, url.get(k) ?? ''])) as Filters;
  });
  const [moreOpen, setMoreOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [data, setData] = useState<RegisterResponse | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkAction, setBulkAction] = useState('present');
  const [loading, setLoading] = useState(true);
  const [savingIds, setSavingIds] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [allPresentOpen, setAllPresentOpen] = useState(false);
  const [allPresentBusy, setAllPresentBusy] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState<{ holidayName: string; message: string; changes: Change[] } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [historyFor, setHistoryFor] = useState<AttendanceRow | null>(null);
  const [history, setHistory] = useState<{ before: string; after: string; source: string; isOverride: boolean; reason: string | null; changedAt: string; changedBy: string | null }[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [policyModalOpen, setPolicyModalOpen] = useState(false);
  const [sessionForm, setSessionForm] = useState<SessionTimes | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  // The checklist of a person opens with a tap; whoever ticks it all day can keep every list open.
  const [openGrooming, setOpenGrooming] = useState<Set<number>>(new Set());
  const [allGrooming, setAllGrooming] = useState(() => { try { return localStorage.getItem('attendance.showGrooming') === '1'; } catch { return false; } });
  const keepGrooming = (on: boolean) => { setAllGrooming(on); setOpenGrooming(new Set()); try { localStorage.setItem('attendance.showGrooming', on ? '1' : '0'); } catch { /* not remembered */ } };
  const requestSeq = useRef(0);
  const inFlight = useRef(0);
  const reloadTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    api.get<FilterOptions>('/mall/attendance-register/filters').then(setOptions).catch(() => {});
  }, []);

  const filterParams = useCallback((extra: Record<string, string>, skip: (keyof Filters)[] = []) => {
    const params = new URLSearchParams({ date, ...extra });
    if (search) params.set('search', search);
    for (const [key, value] of Object.entries(filters)) if (value && !skip.includes(key as keyof Filters)) params.set(key, value);
    return params.toString();
  }, [date, search, filters]);
  const listUrl = `/mall/attendance-register?${filterParams({ page: String(page), pageSize: String(pageSize) })}`;

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const res = await api.get<RegisterResponse>(listUrl);
      if (seq !== requestSeq.current) return; // a newer request or a save superseded this one
      setData(res);
      setPage(res.page);
      setError('');
    } catch (err) {
      if (seq === requestSeq.current) setError(errorMessage(err));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [listUrl]);

  /** Recount the summary cards without touching rows. */
  const refreshSummary = useCallback(async () => {
    try {
      const res = await api.get<RegisterResponse>(listUrl);
      setData((prev) => (prev && prev.date === res.date ? { ...prev, summary: res.summary } : prev));
    } catch {
      /* counts refresh on the next load */
    }
  }, [listUrl]);

  useEffect(() => {
    if (viewMode === 'daily') void load();
  }, [load, viewMode]);

  /** One reload after a burst of saves or live events, never while a save is running. */
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const scheduleReload = useCallback(() => {
    window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(() => { if (inFlight.current === 0) void latestLoad.current(); }, 500);
  }, []);
  useEffect(() => () => window.clearTimeout(reloadTimer.current), []);

  // Selection only ever covers rows on screen: clear it whenever the visible set changes.
  useEffect(() => { setSelected(new Set()); }, [listUrl]);

  useEffect(() => {
    const onRefresh = () => void load();
    window.addEventListener('app:refresh', onRefresh);
    return () => window.removeEventListener('app:refresh', onRefresh);
  }, [load]);

  const applyGrooming = (u: GroomingUpdate) => {
    if (u.date !== date) return;
    setData((prev) => prev && {
      ...prev,
      records: prev.records.map((r) => (r.employeeId === u.employeeId ? { ...r, groomingItems: u.items, groomingCompliance: u.compliance } : r)),
    });
  };
  useSocketEvent('mall:updated', (p) => { if (viewMode === 'daily' && (p as { module?: string } | undefined)?.module !== 'grooming') scheduleReload(); });
  // Grooming ticks (e.g. from the shop Daily Checklist) patch the row in place.
  useSocketEvent('grooming:updated', (p) => applyGrooming(p as GroomingUpdate));
  useSocketEvent('attendance:updated', (p) => {
    if (viewMode !== 'daily') return;
    if ((p as { reason?: string } | undefined)?.reason === 'grooming') void refreshSummary();
    else scheduleReload();
  });

  // A card filters the list further down, so the list comes into view as soon as it has changed.
  const listRef = useRef<HTMLDivElement>(null);
  const cardTapped = useRef(false);
  useEffect(() => {
    if (!data || !cardTapped.current) return;
    cardTapped.current = false;
    showList(listRef.current);
  }, [data]);
  const setFilter = (patch: Partial<Filters>) => { setFilters((prev) => ({ ...prev, ...patch })); setPage(1); };
  const records = useMemo(() => data?.records ?? [], [data]);

  const autoToggleGrooming = async (
    row: AttendanceRow,
    item: { key: string; label?: string },
    nextStatus: 'completed' | 'pending' | 'not_applicable',
  ) => {
    if (!data?.canEdit) return;
    const lockKey = `${row.employeeId}:${item.key}`;
    if (togglingKey === lockKey) return;
    setTogglingKey(lockKey);
    const before = row.groomingItems ?? [];
    const optimistic = before.map((x) => (x.key === item.key ? { ...x, status: nextStatus } : x));
    applyGrooming({ employeeId: row.employeeId, date, items: optimistic, compliance: groomingCompliance(optimistic) });
    try {
      const res = await api.post<GroomingUpdate>('/mall/attendance-register/grooming-toggle', {
        employeeId: row.employeeId,
        date,
        itemKey: item.key,
        status: nextStatus,
      });
      applyGrooming(res);
      void refreshSummary();
    } catch (err) {
      toast.error(`Not saved: ${errorMessage(err)}`);
      applyGrooming({ employeeId: row.employeeId, date, items: before, compliance: groomingCompliance(before) });
    } finally {
      setTogglingKey(null);
    }
  };

  /** Someone at work on a store holiday is always Holiday Present. */
  const statusFor = (row: AttendanceRow, status: AnyStatus): AnyStatus => (status === 'present' && row.holidayName ? 'holiday_present' : status);

  /** Saves at once and shows the new status straight away; it goes back if the server refuses. */
  const save = async (changes: Change[], opts: { bulk?: boolean; reason?: string } = {}): Promise<boolean> => {
    if (!data?.canEdit || changes.length === 0) return false;
    const list = changes.map((c) => ({ ...c, status: statusFor(c.row, c.status) }));
    const byId = new Map(list.map((c) => [c.row.employeeId, c]));
    const ids = [...byId.keys()];
    const put = (fn: (r: AttendanceRow, c: Change) => AttendanceRow) =>
      setData((prev) => prev && { ...prev, records: prev.records.map((r) => { const c = byId.get(r.employeeId); return c ? fn(r, c) : r; }) });
    requestSeq.current += 1;
    inFlight.current += 1;
    setSavingIds((prev) => [...prev, ...ids]);
    put((r, c) => ({ ...r, status: (c.status === 'leave' ? 'on_leave' : c.status) as EffectiveStatus, halfDaySession: c.session, isAutoStatus: false, ...(c.arrivalTime ? { arrivalTime: c.arrivalTime } : {}) }));
    const undo = () => put((_r, c) => c.row);
    try {
      const res = await api.post<SaveResponse>('/mall/attendance-register', {
        date,
        source: opts.bulk ? 'bulk' : 'register',
        ...(opts.reason ? { override: { reason: opts.reason } } : {}),
        entries: list.map((c) => ({
          employeeId: c.row.employeeId,
          status: c.status,
          halfDaySession: c.session,
          ...(c.arrivalTime ? { arrivalTime: c.arrivalTime } : {}),
          // The server skips rows that somebody else changed since they were loaded.
          expectedMarkedAt: c.row.isMarked ? c.row.markedAt : null,
        })),
      });
      const markedAt = new Map(res.marked.map((m) => [m.employeeId, m.markedAt]));
      put((r) => ({ ...r, isMarked: true, markedAt: markedAt.get(r.employeeId) ?? r.markedAt }));
      if (res.conflicts.length > 0) {
        toast.error(`Not saved, because somebody else changed it first: ${res.conflicts.slice(0, 3).map((c) => `${c.fullName} (now ${c.currentStatus})`).join(', ')}${res.conflicts.length > 3 ? '…' : ''}`);
      }
      return true;
    } catch (err) {
      undo();
      const holiday = err instanceof ApiError && err.status === 409 ? (err.details as { holiday?: boolean; holidayName?: string } | undefined) : undefined;
      if (holiday?.holiday && data.canOverride) setOverrideOpen({ holidayName: holiday.holidayName ?? 'Holiday', message: errorMessage(err), changes });
      else if (holiday?.holiday) toast.error('This is a store holiday. Choose Holiday or Holiday Present, or ask HR.');
      else toast.error(`Not saved. ${errorMessage(err)}`);
      return false;
    } finally {
      inFlight.current -= 1;
      setSavingIds((prev) => prev.filter((id) => !ids.includes(id)));
      scheduleReload();
    }
  };

  const saveArrival = (row: AttendanceRow, value: string) => {
    if (!value || value === row.arrivalTime) return;
    const status = row.status === 'not_marked' ? 'present' : row.status;
    void save([{ row, status, session: row.halfDaySession, arrivalTime: value }]);
  };

  const applyBulk = async () => {
    const opt = BULK_OPTIONS.find((o) => o.value === bulkAction);
    const rows = records.filter((r) => selected.has(r.employeeId));
    if (!opt || rows.length === 0) return;
    if (await save(rows.map((row) => ({ row, status: opt.status, session: opt.session })), { bulk: true })) {
      toast.success(`${rows.length} marked ${opt.label}.`);
      setSelected(new Set());
    }
  };

  /** Everyone still not marked under the chosen store and filters, on every page of the list. */
  const markAllPresent = async () => {
    setAllPresentBusy(true);
    let done = 0;
    try {
      for (;;) {
        const res = await api.get<RegisterResponse>(`/mall/attendance-register?${filterParams({ page: '1', pageSize: '100', status: 'not_marked' }, ['status', 'attendanceType', 'lateOnly', 'groomingStatus'])}`);
        if (res.records.length === 0) break;
        const out = await api.post<SaveResponse>('/mall/attendance-register', {
          date, source: 'bulk', entries: res.records.map((r) => ({ employeeId: r.employeeId, status: 'present', expectedMarkedAt: null })),
        });
        done += out.saved;
        if (out.saved === 0) break;
      }
      toast.success(`${done} marked Present.`);
    } catch (err) {
      toast.error(`${done > 0 ? `${done} marked Present, then it stopped. ` : ''}${errorMessage(err)}`);
    } finally {
      setAllPresentBusy(false);
      setAllPresentOpen(false);
      scheduleReload();
    }
  };

  const setGender = async (row: AttendanceRow, gender: string) => {
    try {
      await api.patch(`/employees/${row.employeeId}`, { gender });
      toast.success(`Saved for ${row.fullName}.`);
      void load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const openHistory = async (row: AttendanceRow) => {
    setHistoryFor(row);
    setHistory(null);
    try {
      const res = await api.get<{ history: NonNullable<typeof history> }>(`/mall/attendance-register/history?employeeId=${row.employeeId}&date=${date}`);
      setHistory(res.history);
    } catch (err) {
      toast.error(errorMessage(err));
      setHistory([]);
    }
  };

  const saveSessionTimes = async () => {
    if (!sessionForm) return;
    try {
      await api.put('/mall/attendance-settings', sessionForm);
      toast.success('Half-day timings updated.');
      setSettingsOpen(false);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const clearFilters = () => { setSearchInput(''); setFilters(EMPTY_FILTERS); setPage(1); };

  // Dependent dropdowns: floors/sections/departments narrow to the chosen location/floor.
  const floors = (options?.floors ?? []).filter((f) => !filters.locationId || f.locationId === null || String(f.locationId) === filters.locationId);
  const sections = (options?.sections ?? []).filter(
    (s) => (!filters.floorId || String(s.floorId) === filters.floorId) && (!filters.locationId || s.locationId === null || String(s.locationId) === filters.locationId),
  );
  const departments = (options?.departments ?? []).filter((d) => !filters.locationId || d.locationId === null || String(d.locationId) === filters.locationId);

  const s = data?.summary;
  const total = data?.total ?? 0;
  const startIdx = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = Math.min(total, page * pageSize);
  const allVisibleSelected = records.length > 0 && records.every((r) => selected.has(r.employeeId));
  const canEdit = Boolean(data?.canEdit);
  const moreCount = MORE.filter((k) => filters[k]).length;
  const anyFilter = Boolean(searchInput) || Object.values(filters).some(Boolean);
  const exportFile = (format: 'xlsx' | 'pdf') => window.open(`/api/mall/attendance-register/export-daily?${filterParams({ format })}`, '_blank');

  const tap = (only: Partial<Filters>) => { cardTapped.current = true; setFilter({ status: '', lateOnly: '', groomingStatus: '', ...only }); };
  const statusTile = (status: string) => ({ key: status, active: filters.status === status, onClick: () => tap(filters.status === status ? {} : { status }) });
  const tiles: CountTile[] = [
    { key: 'all', label: 'Everyone', value: s?.total, hint: s ? `Holiday ${s.holidayCount}, weekly off ${s.weeklyOffCount}` : '', tone: 'neutral', active: !filters.status && !filters.lateOnly && !filters.groomingStatus, onClick: () => tap({}) },
    { ...statusTile('not_marked'), label: 'Not marked', value: s?.notMarkedCount, hint: 'Still to do', tone: 'neutral' },
    { ...statusTile('present'), label: 'Present', value: s?.presentCount, hint: s ? `Holiday Present ${s.holidayPresentCount}` : '', tone: 'success' },
    { ...statusTile('absent'), label: 'Absent', value: s?.absentCount, hint: 'Marked absent', tone: 'danger' },
    { ...statusTile('half_day'), label: 'Half day', value: s?.halfDayCount, hint: s ? `Morning ${s.morningHalfCount}, afternoon ${s.afternoonHalfCount}` : '', tone: 'warning' },
    { ...statusTile('on_leave'), label: 'Leave', value: s?.onLeaveCount, hint: 'On leave', tone: 'brand' },
    { key: 'late', label: 'Late', value: s?.lateArrivalsCount, hint: 'After the shift started', tone: 'violet', active: Boolean(filters.lateOnly), onClick: () => tap(filters.lateOnly ? {} : { lateOnly: 'true' }) },
    { key: 'grooming', label: 'Grooming to do', value: s?.groomingPendingCount, hint: s ? `${s.groomingCompletedCount ?? 0} completed` : '', tone: 'sky', active: Boolean(filters.groomingStatus), onClick: () => tap(filters.groomingStatus ? {} : { groomingStatus: 'pending' }) },
  ];
  const shownTile = tiles.find((t) => t.key !== 'all' && t.active);

  const pick = (label: string, key: keyof Filters, list: { value: string | number; label: string }[], all: string, clears: Partial<Filters> = {}) => (
    <label className="block">
      <span className="label">{label}</span>
      <select className="input" value={filters[key]} onChange={(e) => setFilter({ ...clears, [key]: e.target.value })}>
        <option value="">{all}</option>
        {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );

  const identity = (row: AttendanceRow) => (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={row.fullName} src={row.photoUrl} size={36} />
      <div className="min-w-0">
        <p className="truncate font-semibold text-ink-900">{row.fullName}</p>
        <p className="text-xs text-ink-600">{[row.employeeCode, row.locationCode, row.floorName, row.sectionName].filter(Boolean).join(' · ')}</p>
        {row.holidayName && <p className="text-xs text-violet-800">{row.holidayName}</p>}
      </div>
    </div>
  );
  const shift = (row: AttendanceRow, large = false) => (
    <ShiftName large={large} employeeId={row.employeeId} name={row.fullName} shift={row.shiftCode} pending={row.pendingShift} mode={data?.shiftMode ?? 'none'} onChanged={() => void load()} />
  );
  const arrival = (row: AttendanceRow, cls: string) => (
    <div className="flex flex-wrap items-center gap-1.5">
      <input key={row.arrivalTime ?? ''} type="time" aria-label={`Arrival of ${row.fullName}`} className={cx('input', cls)} defaultValue={row.arrivalTime ?? ''}
        disabled={!canEdit || data?.isFuture || !WORKED.has(row.status) || savingIds.includes(row.employeeId)}
        onBlur={(e) => saveArrival(row, e.target.value)} />
      {row.isQrVerified && <Badge tone="success">QR</Badge>}
      {row.isLateArrival && <Badge tone="warning">{row.lateMinutes ?? 0} min late</Badge>}
    </div>
  );
  const statusProps = (row: AttendanceRow) => ({
    name: row.fullName, status: row.status, session: row.halfDaySession, offDay: row.dayType === 'weekly_off', future: data?.isFuture,
    disabled: !canEdit || savingIds.includes(row.employeeId),
    onChange: (status: AnyStatus, session: HalfSession | null) => void save([{ row, status, session }]),
  });
  const historyButton = (row: AttendanceRow, cls: string) => (
    <button type="button" className={cx('btn-ghost', cls)} title="Change history" aria-label={`Change history of ${row.fullName}`} onClick={() => void openHistory(row)}><Icon name="activity" size={16} /></button>
  );
  /** On phones one below the other with big buttons; in the table side by side. */
  const grooming = (row: AttendanceRow, large = false) => (
    <div className={large ? 'space-y-1 text-sm' : 'grid gap-x-8 gap-y-1.5 text-sm sm:grid-cols-2 xl:grid-cols-3'}>
      {(row.groomingItems ?? []).map((item) => {
        const busy = togglingKey === `${row.employeeId}:${item.key}`;
        const na = item.status === 'not_applicable';
        return (
          <div key={item.key} className="flex items-center justify-between gap-2">
            <label className={cx('flex flex-1 cursor-pointer items-center gap-2', large && 'min-h-11', na ? 'text-ink-500' : 'text-ink-900')}>
              <input type="checkbox" className={large ? 'h-5 w-5' : undefined} disabled={!canEdit || busy} checked={item.status === 'completed'} onChange={(e) => void autoToggleGrooming(row, item, e.target.checked ? 'completed' : 'pending')} />
              {item.label}
            </label>
            {canEdit && (
              <button type="button" disabled={busy} aria-pressed={na} aria-label={`${item.label} does not apply to ${row.fullName}`} onClick={() => void autoToggleGrooming(row, item, na ? 'pending' : 'not_applicable')}
                className={cx('rounded border px-1.5 text-xs', large && 'min-h-11 px-3', na ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600 hover:bg-ink-50')}>N/A</button>
            )}
          </div>
        );
      })}
      {row.genderMissing && canEdit && (
        <select aria-label={`Set gender of ${row.fullName}`} className={cx('input text-sm', large ? 'h-11' : 'h-8 py-0')} defaultValue="" onChange={(e) => void setGender(row, e.target.value)}>
          <option value="" disabled>Set gender for the full checklist</option>
          <option value="female">Female</option>
          <option value="male">Male</option>
        </select>
      )}
    </div>
  );
  const groomingShown = (row: AttendanceRow) => ((row.groomingItems?.length ?? 0) > 0 || Boolean(row.genderMissing && canEdit)) && (allGrooming || openGrooming.has(row.employeeId));
  const groomingBadge = (row: AttendanceRow) => {
    if (!row.groomingItems?.length && !(row.genderMissing && canEdit)) return <span className="text-sm text-ink-500">None</span>;
    const c = groomingCompliance(row.groomingItems ?? []);
    const open = groomingShown(row);
    return (
      <button type="button" disabled={allGrooming} aria-expanded={open} aria-label={`Grooming checklist of ${row.fullName}, ${c.checked} of ${c.applicable} done`}
        onClick={() => setOpenGrooming((prev) => { const next = new Set(prev); if (!next.delete(row.employeeId)) next.add(row.employeeId); return next; })}
        className={cx('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-medium tabular-nums', c.isCompliant ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-ink-300 bg-surface text-ink-800', !allGrooming && 'hover:border-brand-500')}>
        {c.isCompliant && <Icon name="check" size={14} />}{c.checked} of {c.applicable}
        {!allGrooming && <Icon name="chevronDown" size={14} className={cx('transition-transform', open && 'rotate-180')} />}
      </button>
    );
  };
  const columns = canEdit ? 7 : 6;
  const toggleSelected = (id: number) => setSelected((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });

  return (
    <div className="touch w-full space-y-4">
      <PageHeader
        title={{ daily: 'Daily attendance', shifts: 'Shift changes', monthly: 'Monthly attendance sheet', holidays: 'Holiday calendar' }[viewMode]}
        description={{
          daily: 'Choose a status and it is saved at once.',
          shifts: 'Approve the shift changes that heads ask for.',
          monthly: 'Every day of the month for each person.',
          holidays: 'Government and company holidays of each store.',
        }[viewMode]}
        actions={viewMode === 'daily' && data ? (
          <>
            <button type="button" className="btn-secondary btn-sm" onClick={() => exportFile('xlsx')}><Icon name="download" size={14} /> Excel</button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => exportFile('pdf')}><Icon name="download" size={14} /> PDF</button>
            {canEdit && <button type="button" className="btn-secondary btn-sm" onClick={() => setPolicyModalOpen(true)}>Grooming checklist</button>}
            {data.canOverride && <button type="button" className="btn-secondary btn-sm" onClick={() => { setSessionForm(data.sessionTimes); setSettingsOpen(true); }}>Half-day timings</button>}
          </>
        ) : undefined}
      />
      <Tabs ariaLabel="Attendance views" value={viewMode} onChange={(mode) => setViewMode(mode as typeof viewMode)}
        tabs={[{ value: 'daily', label: 'Daily register' }, ...(data && data.shiftMode !== 'none' ? [{ value: 'shifts', label: 'Shift changes', count: waitingShifts || undefined }] : []), { value: 'monthly', label: 'Monthly sheet' }, { value: 'holidays', label: 'Holidays' }]} />

      {viewMode === 'monthly' && <MonthlyAttendanceMatrix options={options} />}
      {viewMode === 'holidays' && <HolidayCalendar locations={options?.locations ?? []} />}
      {viewMode === 'shifts' && <ShiftRequests />}

      {viewMode === 'daily' && (
        <>
          {data && data.holidays.length > 0 && (
            <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <Icon name="star" size={18} className="mt-0.5 shrink-0" />
              <div className="space-y-0.5">
                {data.holidays.map((h) => (
                  <p key={`${h.name}-${h.type}`}>
                    <strong>{h.type === 'company' ? 'Company Holiday' : 'Government Holiday'}: {h.name}</strong>
                    <span className="ml-2 text-amber-800">
                      {h.allLocations ? 'All locations' : h.locations.join(', ')}
                      {h.description ? ` · ${h.description}` : ''}
                    </span>
                  </p>
                ))}
                <p className="text-xs text-amber-800">
                  People at these stores show as Holiday and are not counted absent. Anyone who worked is saved as Holiday Present.
                </p>
              </div>
            </div>
          )}

          {/* Counts follow every filter except the status; a tap shows only those people. */}
          <CountTiles tiles={tiles} marked={s ? s.total - s.notMarkedCount : undefined} total={s?.total} />

          <Card className="card-pad space-y-3">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end">
              <label className="col-span-2 block lg:col-span-1">
                <span className="label">Find a person</span>
                <input type="search" className="input" placeholder="Name, employee ID or mobile" value={searchInput} onChange={(e) => { setSearchInput(e.target.value); setPage(1); }} />
              </label>
              <label className="block">
                <span className="label">Date</span>
                <input type="date" className="input" value={date} onChange={(e) => { setDate(e.target.value || todayDateString()); setPage(1); }} />
              </label>
              {pick('Store', 'locationId', (options?.locations ?? []).map((l) => ({ value: l.id, label: l.name })), 'All stores', { floorId: '', sectionId: '', departmentId: '' })}
              {pick('Status', 'status', [
                { value: 'not_marked', label: 'Not marked' }, { value: 'present', label: 'Present' }, { value: 'absent', label: 'Absent' }, { value: 'half_day', label: 'Half Day' },
                { value: 'on_leave', label: 'Leave' }, { value: 'holiday', label: 'Holiday' }, { value: 'holiday_present', label: 'Holiday Present' }, { value: 'weekly_off', label: 'Weekly Off' },
              ], 'Every status')}
              <button type="button" className="btn-secondary self-end" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
                <Icon name="filter" size={14} /> {moreOpen ? 'Fewer filters' : `More filters${moreCount ? ` (${moreCount})` : ''}`}
              </button>
            </div>
            {moreOpen && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {pick('Floor', 'floorId', floors.map((f) => ({ value: f.id, label: f.name })), 'All floors', { sectionId: '' })}
                {pick('Section', 'sectionId', sections.map((x) => ({ value: x.id, label: x.name })), 'All sections')}
                {pick('Department', 'departmentId', departments.map((d) => ({ value: d.id, label: d.name })), 'All departments')}
                {pick('Designation', 'designationId', (options?.designations ?? []).map((d) => ({ value: d.id, label: d.title })), 'All designations')}
                {pick('Shift', 'shiftCode', (options?.shifts ?? []).map((x) => ({ value: x, label: x })), 'All shifts')}
                {pick('Gender', 'gender', [{ value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }], 'Everyone')}
                {pick('Full or half day', 'attendanceType', [{ value: 'full_day', label: 'Full day' }, { value: 'half_day', label: 'Half day' }, { value: 'morning', label: 'Morning half' }, { value: 'afternoon', label: 'Afternoon half' }], 'Both')}
              </div>
            )}
            {data?.isFuture && <p className="text-sm text-amber-800">This date is in the future. Only Leave and Holiday can be marked.</p>}
          </Card>

          {canEdit && selected.size > 0 && (
            <Card className="sticky top-16 z-20 flex flex-wrap items-center gap-2 px-4 py-3">
              <span className="text-sm font-semibold text-ink-900">{selected.size} selected</span>
              <select aria-label="Status for the selected people" className="input w-auto" value={bulkAction} onChange={(e) => setBulkAction(e.target.value)}>
                {BULK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <button type="button" className="btn-primary" disabled={savingIds.length > 0} onClick={() => void applyBulk()}>Mark selected</button>
              <button type="button" className="btn-ghost" onClick={() => setSelected(new Set())}>Clear selection</button>
            </Card>
          )}

          <div ref={listRef} className="scroll-mt-20">
          <Card className="overflow-hidden">
            {data && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-ink-200 px-4 py-2.5">
                <p role="status" className="mr-auto text-sm text-ink-700">
                  <strong className="font-semibold text-ink-900">{shownTile ? shownTile.label : data.dateFormatted}</strong> · {total} {total === 1 ? 'person' : 'people'}
                  {shownTile && <button type="button" className="btn-ghost btn-sm ml-2" onClick={() => tap({})}>Show everyone</button>}
                  {anyFilter && !shownTile && <button type="button" className="btn-ghost btn-sm ml-2" onClick={clearFilters}>Clear filters</button>}
                </p>
                <label className="hidden items-center gap-2 text-sm text-ink-700 lg:flex">
                  <input type="checkbox" checked={allGrooming} onChange={(e) => keepGrooming(e.target.checked)} /> Show grooming checklists
                </label>
                {canEdit && !data.isFuture && (
                  <button type="button" className="btn-primary w-full sm:w-auto" disabled={!s?.notMarkedCount} onClick={() => setAllPresentOpen(true)}>
                    <Icon name="check" size={16} /> {s?.notMarkedCount ? `Mark the ${s.notMarkedCount} not marked as Present` : 'Everyone is marked'}
                  </button>
                )}
              </div>
            )}
            {error ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm text-red-700">{error}<button type="button" className="btn-secondary" onClick={() => void load()}>Try again</button></div>
            ) : !data ? (
              <div className="p-5"><Skeleton lines={8} /></div>
            ) : records.length === 0 ? (
              filters.status === 'not_marked' && !loading
                ? <EmptyState title="Everyone is marked" description="Nobody in this list is waiting for attendance." />
                : <EmptyState title="No employees found" description={anyFilter ? 'Nobody matches these filters.' : 'Try another date or store.'} />
            ) : (
              <>
                <ul className="divide-y divide-ink-100 lg:hidden">
                  {records.map((row) => (
                    <li key={row.employeeId} className="space-y-2.5 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        {identity(row)}
                        {savingIds.includes(row.employeeId) ? <span className="text-xs text-ink-600">Saving…</span> : historyButton(row, 'h-11 w-11 shrink-0 justify-center px-0')}
                      </div>
                      <StatusButtons {...statusProps(row)} />
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                        {shift(row, true)}
                        <div className="flex items-center gap-2 text-sm text-ink-600">Arrival {arrival(row, 'h-11 w-32')}</div>
                      </div>
                      {(row.groomingItems?.length ?? 0) > 0 && (
                        <details className="rounded-lg border border-ink-200 px-3">
                          <summary className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-medium text-ink-800">
                            Grooming <Badge tone={groomingCompliance(row.groomingItems ?? []).isCompliant ? 'success' : 'warning'}>{groomingCompliance(row.groomingItems ?? []).label}</Badge>
                          </summary>
                          <div className="pb-2">{grooming(row, true)}</div>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
                <table className="table-base hidden lg:table">
                  <thead>
                    <tr>
                      {canEdit && <th className="w-10"><input type="checkbox" aria-label="Select everyone on this page" checked={allVisibleSelected} onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(records.map((r) => r.employeeId)))} /></th>}
                      <th>Employee</th>
                      <th>Attendance</th>
                      <th>Shift</th>
                      <th>Arrival</th>
                      <th>Grooming</th>
                      <th><span className="sr-only">History</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((row) => (
                      <Fragment key={row.employeeId}>
                      <tr className={cx(groomingShown(row) && '[&>td]:border-b-0')}>
                        {canEdit && <td><input type="checkbox" aria-label={`Select ${row.fullName}`} checked={selected.has(row.employeeId)} onChange={() => toggleSelected(row.employeeId)} /></td>}
                        <td>{identity(row)}</td>
                        <td><StatusSelect {...statusProps(row)} /></td>
                        <td>{shift(row)}</td>
                        <td>{arrival(row, 'h-9 w-28')}</td>
                        <td>{groomingBadge(row)}</td>
                        <td>{historyButton(row, 'btn-sm px-1.5')}</td>
                      </tr>
                      {groomingShown(row) && (
                        <tr>
                          <td colSpan={columns} className="pt-0"><div className="ml-2 rounded-lg bg-ink-50 px-4 py-3 lg:ml-12">{grooming(row)}</div></td>
                        </tr>
                      )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {data && total > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-200 px-4 py-2.5 text-sm text-ink-600">
                <span>{startIdx} to {endIdx} of {total}</span>
                <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="People per page" className="input w-auto" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                    {[25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
                  </select>
                  <button type="button" className="btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                  <span className="tabular-nums">Page {page} of {data.totalPages}</span>
                  <button type="button" className="btn-secondary" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>Next</button>
                </div>
              </div>
            )}
          </Card>
          </div>
        </>
      )}

      <ConfirmDialog open={allPresentOpen} tone="brand" busy={allPresentBusy} title={`Mark ${s?.notMarkedCount ?? 0} people as Present?`}
        description={`Everyone who is not marked yet for ${data?.dateFormatted ?? ''} in the store and filters you chose becomes Present. People who are already marked, on holiday or on their weekly off do not change.`}
        confirmLabel={allPresentBusy ? 'Saving…' : 'Mark Present'} onConfirm={() => void markAllPresent()} onClose={() => setAllPresentOpen(false)} />

      <Modal
        open={Boolean(overrideOpen)}
        onClose={() => setOverrideOpen(null)}
        title={`Store holiday: ${overrideOpen?.holidayName ?? ''}`}
        description="Give a reason to save this status on a holiday."
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setOverrideOpen(null)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={overrideReason.trim().length < 5}
              onClick={() => { const o = overrideOpen; const reason = overrideReason.trim(); setOverrideOpen(null); setOverrideReason(''); if (o) void save(o.changes, { reason, bulk: o.changes.length > 1 }); }}>
              Save with this reason
            </button>
          </>
        }
      >
        <label className="label" htmlFor="override-reason">Reason</label>
        <textarea id="override-reason" className="input min-h-[80px]" maxLength={500} value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
      </Modal>

      {/* Change history */}
      <Modal open={Boolean(historyFor)} onClose={() => setHistoryFor(null)} title={`Attendance history of ${historyFor?.fullName ?? ''}`} description={data?.dateFormatted}>
        {history === null ? (
          <Skeleton lines={3} />
        ) : history.length === 0 ? (
          <p className="text-sm text-ink-500">No register changes recorded for this date.</p>
        ) : (
          <ol className="space-y-2 text-sm">
            {history.map((h, i) => (
              <li key={i} className="rounded-lg border border-ink-200 px-3 py-2">
                <p>
                  <span className="text-ink-500">{h.before}</span> → <strong>{h.after}</strong>
                  {h.isOverride && <Badge tone="warning" className="ml-2">Holiday override</Badge>}
                </p>
                <p className="text-xs text-ink-500">
                  {h.changedBy ?? 'System'} · {h.changedAt} · {h.source}
                  {h.reason ? ` · ${h.reason}` : ''}
                </p>
              </li>
            ))}
          </ol>
        )}
      </Modal>

      {/* Half-day timing settings */}
      <Modal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Half-day timings"
        description="Boundaries used for Morning and Afternoon half-day attendance."
        size="sm"
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setSettingsOpen(false)}>Cancel</button>
            <button type="button" className="btn-primary" onClick={() => void saveSessionTimes()}>Save timings</button>
          </>
        }
      >
        {sessionForm && (
          <div className="grid grid-cols-2 gap-3">
            {([
              ['morningStart', 'Morning starts'],
              ['morningEnd', 'Morning ends'],
              ['afternoonStart', 'Afternoon starts'],
              ['afternoonEnd', 'Afternoon ends'],
            ] as const).map(([key, label]) => (
              <div key={key}>
                <label className="label" htmlFor={`st-${key}`}>{label}</label>
                <input
                  id={`st-${key}`}
                  type="time"
                  className="input"
                  value={sessionForm[key]}
                  onChange={(e) => setSessionForm({ ...sessionForm, [key]: e.target.value })}
                />
              </div>
            ))}
          </div>
        )}
      </Modal>
      <GroomingPolicyModal
        open={policyModalOpen}
        onClose={() => setPolicyModalOpen(false)}
        onChanged={() => void load()}
        locations={options?.locations ?? []}
        departments={options?.departments ?? []}
        sections={options?.sections ?? []}
      />
    </div>
  );
}
