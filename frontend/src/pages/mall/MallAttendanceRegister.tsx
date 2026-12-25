import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Badge, Card, EmptyState, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { MonthlyAttendanceMatrix } from '../../components/MonthlyAttendanceMatrix';
import { HolidayCalendar } from '../../components/attendance/HolidayCalendar';
import { GroomingPolicyModal } from '../../components/attendance/GroomingPolicyModal';
import {
  BULK_OPTIONS,
  STATUS_OPTIONS,
  statusText,
  statusTone,
  type EffectiveStatus,
  type FilterOptions,
  type HalfSession,
  type RegisterStatus,
  type SessionTimes,
} from '../../components/attendance/attendanceShared';

interface AttendanceRow {
  sl: number;
  employeeId: number;
  employeeCode: string;
  fullName: string;
  photoUrl?: string | null;
  locationCode: string | null;
  locationName: string | null;
  floorName: string;
  sectionName: string;
  departmentName: string;
  designationTitle: string;
  gender: 'male' | 'female' | 'other' | null;
  shiftCode: string | null;
  arrivalTime: string;
  shiftStartTime: string;
  scheduledClosingTime: string;
  groomingChecklist: Record<string, boolean>;
  groomingItems?: GroomingItem[];
  groomingCompliance?: GroomingCompliance;
  genderMissing?: boolean;
  isQrVerified?: boolean;
  qrCheckInAt?: string | null;
  isLateArrival?: boolean;
  lateMinutes?: number;
  status: EffectiveStatus;
  halfDaySession: HalfSession | null;
  statusLabel: string;
  isMarked: boolean;
  isAutoStatus: boolean;
  dayType: 'working' | 'weekly_off' | 'government_holiday' | 'company_holiday';
  holidayName: string | null;
  notes: string | null;
  markedAt: string | null;
  markedByName: string | null;
}

interface Summary {
  total: number;
  presentCount: number;
  halfDayCount: number;
  morningHalfCount: number;
  afternoonHalfCount: number;
  absentCount: number;
  onLeaveCount: number;
  onDutyCount: number;
  weeklyOffCount: number;
  holidayCount: number;
  notMarkedCount: number;
  lateArrivalsCount?: number;
  groomingCompletedCount?: number;
  groomingPendingCount?: number;
  attendanceUnits: number;
}

interface RegisterResponse {
  date: string;
  dateFormatted: string;
  isFuture: boolean;
  canEdit: boolean;
  canOverride: boolean;
  canManageHolidays: boolean;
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
}

type Draft = {
  status: RegisterStatus;
  session: HalfSession | null;
  shiftCode?: string;
  arrivalTime?: string;
  shiftStartTime?: string;
  scheduledClosingTime?: string;
  groomingChecklist?: Record<string, boolean>;
  groomingItems?: { key: string; label?: string; status: 'completed' | 'pending' | 'not_applicable'; remarks?: string | null }[];
};

const SHIFT_START_OPTIONS = [
  { value: '09:30', label: '09:30 AM' },
  { value: '10:00', label: '10:00 AM' },
  { value: '10:30', label: '10:30 AM' },
  { value: '11:00', label: '11:00 AM' },
  { value: '14:00', label: '02:00 PM' },
];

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

function pageList(page: number, totalPages: number): (number | '…')[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const out: (number | '…')[] = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(totalPages - 1, page + 1);
  if (start > 2) out.push('…');
  for (let p = start; p <= end; p += 1) out.push(p);
  if (end < totalPages - 1) out.push('…');
  out.push(totalPages);
  return out;
}

function SummaryCard({
  label,
  value,
  hint,
  tone,
  icon,
  active,
  onClick,
}: {
  label: string;
  value: number | string;
  hint: string;
  tone: string;
  icon: 'users' | 'user' | 'clock' | 'leave' | 'calendar' | 'activity' | 'check';
  active?: boolean;
  onClick?: () => void;
}) {
  const tones: Record<string, { border: string; text: string; bg: string }> = {
    emerald: { border: 'border-l-emerald-600', text: 'text-emerald-700', bg: 'bg-emerald-50 text-emerald-700' },
    sky: { border: 'border-l-sky-500', text: 'text-sky-700', bg: 'bg-sky-50 text-sky-700' },
    red: { border: 'border-l-red-500', text: 'text-red-600', bg: 'bg-red-50 text-red-600' },
    violet: { border: 'border-l-violet-500', text: 'text-violet-700', bg: 'bg-violet-50 text-violet-700' },
    teal: { border: 'border-l-teal-500', text: 'text-teal-700', bg: 'bg-teal-50 text-teal-700' },
    amber: { border: 'border-l-amber-500', text: 'text-amber-700', bg: 'bg-amber-50 text-amber-700' },
    slate: { border: 'border-l-ink-400', text: 'text-ink-700', bg: 'bg-ink-100 text-ink-600' },
  };
  const t = tones[tone] ?? tones.slate;
  const card = (
    <Card
      className={`border-l-4 p-4 transition ${t.border} ${onClick ? 'cursor-pointer hover:shadow-sm' : ''} ${active ? 'ring-2 ring-brand-500 bg-brand-50/40' : ''}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-ink-500">{label}</p>
          <p className={`mt-1.5 text-2xl font-bold tabular-nums ${t.text}`}>{value}</p>
          <p className="mt-0.5 truncate text-xs text-ink-500">{hint}</p>
        </div>
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${t.bg}`}>
          <Icon name={icon} size={18} />
        </div>
      </div>
    </Card>
  );
  return onClick ? (
    <button type="button" className="text-left w-full" onClick={onClick}>
      {card}
    </button>
  ) : card;
}

export default function MallAttendanceRegister() {
  const toast = useToast();
  const [viewMode, setViewMode] = useState<'daily' | 'monthly' | 'holidays'>('daily');
  const [options, setOptions] = useState<FilterOptions | null>(null);

  const [date, setDate] = useState(() => todayDateString());
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim(), 350);
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [shiftFilter, setShiftFilter] = useState('');
  const [genderFilter, setGenderFilter] = useState('');
  const [lateOnly, setLateOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [data, setData] = useState<RegisterResponse | null>(null);
  const [draft, setDraft] = useState<Record<number, Draft>>({});
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkAction, setBulkAction] = useState('present');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState<{ holidayName: string; message: string } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [historyFor, setHistoryFor] = useState<AttendanceRow | null>(null);
  const [history, setHistory] = useState<{ before: string; after: string; source: string; isOverride: boolean; reason: string | null; changedAt: string; changedBy: string | null }[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [policyModalOpen, setPolicyModalOpen] = useState(false);
  const [sessionForm, setSessionForm] = useState<SessionTimes | null>(null);
  const [groomingRow, setGroomingRow] = useState<AttendanceRow | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    api.get<FilterOptions>('/mall/attendance-register/filters').then(setOptions).catch(() => {});
  }, []);

  const dirtyCount = Object.keys(draft).length;

  const buildParams = useCallback(() => {
    const params = new URLSearchParams({ date, page: String(page), pageSize: String(pageSize) });
    if (search) params.set('search', search);
    if (locationId) params.set('locationId', locationId);
    if (floorId) params.set('floorId', floorId);
    if (sectionId) params.set('sectionId', sectionId);
    if (departmentId) params.set('departmentId', departmentId);
    if (designationId) params.set('designationId', designationId);
    if (shiftFilter) params.set('shiftCode', shiftFilter);
    if (genderFilter) params.set('gender', genderFilter);
    if (lateOnly) params.set('lateOnly', 'true');
    if (statusFilter) params.set('status', statusFilter);
    if (typeFilter) params.set('attendanceType', typeFilter);
    return params;
  }, [date, page, pageSize, search, locationId, floorId, sectionId, departmentId, designationId, shiftFilter, genderFilter, lateOnly, statusFilter, typeFilter]);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const res = await api.get<RegisterResponse>(`/mall/attendance-register?${buildParams().toString()}`);
      if (seq !== requestSeq.current) return; // a newer request superseded this one
      setData(res);
      if (res.page !== page) setPage(res.page);
      setError('');
    } catch (err) {
      if (seq === requestSeq.current) setError(errorMessage(err));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [buildParams, page]);

  /** Recount the summary cards without touching rows or unsaved edits. */
  const refreshSummary = useCallback(async () => {
    try {
      const res = await api.get<RegisterResponse>(`/mall/attendance-register?${buildParams().toString()}`);
      setData((prev) => (prev && prev.date === res.date ? { ...prev, summary: res.summary } : prev));
    } catch {
      /* counts refresh on the next load */
    }
  }, [buildParams]);

  useEffect(() => {
    if (viewMode === 'daily') void load();
  }, [load, viewMode]);

  // Selection only ever covers rows on screen: clear it whenever the visible set changes.
  useEffect(() => {
    setSelected(new Set());
  }, [date, page, pageSize, search, locationId, floorId, sectionId, departmentId, designationId, shiftFilter, genderFilter, lateOnly, statusFilter, typeFilter]);

  useEffect(() => {
    const onRefresh = () => void load();
    window.addEventListener('app:refresh', onRefresh);
    return () => window.removeEventListener('app:refresh', onRefresh);
  }, [load]);

  const refreshIfClean = () => {
    if (viewMode === 'daily' && Object.keys(draft).length === 0 && !saving) void load();
  };
  const applyGrooming = (u: GroomingUpdate) => {
    if (u.date !== date) return;
    setData((prev) => prev && {
      ...prev,
      records: prev.records.map((r) => (r.employeeId === u.employeeId ? { ...r, groomingItems: u.items, groomingCompliance: u.compliance } : r)),
    });
  };
  useSocketEvent('mall:updated', (p) => { if ((p as { module?: string } | undefined)?.module !== 'grooming') refreshIfClean(); });
  // Grooming ticks (e.g. from the shop Daily Checklist) patch the row in place, even with unsaved attendance edits.
  useSocketEvent('grooming:updated', (p) => applyGrooming(p as GroomingUpdate));
  useSocketEvent('attendance:updated', (p) => {
    const reason = (p as { reason?: string } | undefined)?.reason;
    if (reason === 'grooming') { void refreshSummary(); return; }
    refreshIfClean();
  });

  /** Filter/date/page changes discard unsaved edits only after confirmation. */
  const guarded = (apply: () => void) => {
    if (dirtyCount > 0 && !window.confirm(`Discard ${dirtyCount} unsaved attendance change(s)?`)) return;
    setDraft({});
    apply();
  };

  const records = data?.records ?? [];
  const effective = (row: AttendanceRow): Draft & { pending: boolean } => {
    const d = draft[row.employeeId];
    if (d) return { ...d, pending: true };
    return { status: row.status === 'not_marked' ? ('' as RegisterStatus) : (row.status as RegisterStatus), session: row.halfDaySession, pending: false };
  };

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

  const setRowStatus = (row: AttendanceRow, status: RegisterStatus | '', session: HalfSession | null = null) => {
    setDraft((prev) => {
      const next = { ...prev };
      if (!status) {
        delete next[row.employeeId];
        return next;
      }
      const original = row.status === status && (status !== 'half_day' || row.halfDaySession === session) && row.isMarked;
      if (original) delete next[row.employeeId];
      else next[row.employeeId] = { status, session: status === 'half_day' ? session : null };
      return next;
    });
  };

  const applyBulk = (target: 'selected' | 'visible', optionValue: string) => {
    const opt = BULK_OPTIONS.find((o) => o.value === optionValue);
    if (!opt || !data?.canEdit) return;
    const rows = target === 'selected' ? records.filter((r) => selected.has(r.employeeId)) : records;
    if (rows.length === 0) {
      toast.info(target === 'selected' ? 'Select employees using the checkboxes first.' : 'No visible employees.');
      return;
    }
    setDraft((prev) => {
      const next = { ...prev };
      for (const r of rows) next[r.employeeId] = { status: opt.status, session: opt.session };
      return next;
    });
    toast.info(`${opt.label} staged for ${rows.length} employee(s). Review and click Save.`);
  };

  const halfMissing = Object.values(draft).filter((d) => d.status === 'half_day' && !d.session).length;

  const draftSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of Object.values(draft)) {
      const key = statusText(d.status, d.session);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [draft]);

  const openConfirm = () => {
    if (dirtyCount === 0) {
      toast.info('No attendance changes to save.');
      return;
    }
    if (halfMissing > 0) {
      toast.error(`Choose Morning or Afternoon for ${halfMissing} half-day entr${halfMissing === 1 ? 'y' : 'ies'}.`);
      return;
    }
    setConfirmOpen(true);
  };

  const submit = async (override?: { reason: string }) => {
    if (!data?.canEdit || saving) return;
    const rowById = new Map(records.map((r) => [r.employeeId, r]));
    const entries = Object.entries(draft).map(([id, d]) => {
      const row = rowById.get(Number(id));
      return {
        employeeId: Number(id),
        status: d.status,
        halfDaySession: d.session,
        arrivalTime: d.arrivalTime ?? row?.arrivalTime,
        shiftStartTime: d.shiftStartTime ?? row?.shiftStartTime,
        scheduledClosingTime: d.scheduledClosingTime ?? row?.scheduledClosingTime,
        shiftCode: d.shiftCode ?? row?.shiftCode ?? undefined,
        // Optimistic concurrency: the server skips rows changed by someone else since we loaded them.
        ...(row ? { expectedMarkedAt: row.isMarked ? row.markedAt : null } : {}),
      };
    });
    setSaving(true);
    try {
      const res = await api.post<SaveResponse>('/mall/attendance-register', {
        date,
        entries,
        source: entries.length > 1 ? 'bulk' : 'register',
        ...(override ? { override } : {}),
      });
      setConfirmOpen(false);
      setOverrideOpen(null);
      setOverrideReason('');
      setDraft({});
      setSelected(new Set());
      if (res.conflicts.length > 0) {
        toast.error(
          `${res.conflicts.length} employee(s) were changed by someone else and were not overwritten: ${res.conflicts
            .slice(0, 3)
            .map((c) => `${c.fullName} (now ${c.currentStatus})`)
            .join(', ')}${res.conflicts.length > 3 ? '…' : ''}`,
        );
      }
      toast.success(`Saved ${res.saved} change(s)${res.unchanged ? `, ${res.unchanged} already up to date` : ''} for ${data.dateFormatted}.`);
      await load();
    } catch (err) {
      const details = err instanceof ApiError ? (err.details as { holiday?: boolean; holidayName?: string } | undefined) : undefined;
      if (err instanceof ApiError && err.status === 409 && details?.holiday) {
        setConfirmOpen(false);
        if (data.canOverride) setOverrideOpen({ holidayName: details.holidayName ?? 'Holiday', message: err.message });
        else toast.error(`${err.message} Ask HR or a Super Admin to override.`);
      } else {
        toast.error(errorMessage(err));
      }
    } finally {
      setSaving(false);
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

  const clearFilters = () =>
    guarded(() => {
      setSearchInput('');
      setLocationId('');
      setFloorId('');
      setSectionId('');
      setDepartmentId('');
      setDesignationId('');
      setShiftFilter('');
      setGenderFilter('');
      setLateOnly(false);
      setStatusFilter('');
      setTypeFilter('');
      setPage(1);
    });

  // Dependent dropdowns: floors/sections/departments narrow to the chosen location/floor.
  const floors = (options?.floors ?? []).filter((f) => !locationId || f.locationId === null || String(f.locationId) === locationId);
  const sections = (options?.sections ?? []).filter(
    (s) => (!floorId || String(s.floorId) === floorId) && (!locationId || s.locationId === null || String(s.locationId) === locationId),
  );
  const departments = (options?.departments ?? []).filter((d) => !locationId || d.locationId === null || String(d.locationId) === locationId);

  const s = data?.summary;
  const total = data?.total ?? 0;
  const startIdx = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = Math.min(total, page * pageSize);
  const allVisibleSelected = records.length > 0 && records.every((r) => selected.has(r.employeeId));
  const scopeLabel = [
    locationId ? options?.locations.find((l) => String(l.id) === locationId)?.code : 'All permitted locations',
    floorId ? options?.floors.find((f) => String(f.id) === floorId)?.name : null,
    sectionId ? options?.sections.find((x) => String(x.id) === sectionId)?.name : null,
    departmentId ? options?.departments.find((x) => String(x.id) === departmentId)?.name : null,
  ].filter(Boolean).join(' › ');

  return (
    <div className="w-full space-y-4">
      {/* Header */}
      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-700 text-white">
              <Icon name="clock" size={19} />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight text-ink-900">
                {viewMode === 'monthly' ? 'Monthly Attendance Sheet' : viewMode === 'holidays' ? 'Holiday Calendar' : 'Daily Attendance Register'}
              </h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-500">
                <span>
                  {viewMode === 'monthly'
                    ? 'Full day, half day, leave, on duty, holidays and weekly offs for the month.'
                    : viewMode === 'holidays'
                      ? 'Government and company holidays per location (BEL, DAV, SHI).'
                      : 'Mark full-day, half-day, leave and on-duty attendance for your permitted locations.'}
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
              {([
                ['daily', 'check', 'Daily Register'],
                ['monthly', 'calendar', 'Monthly Sheet'],
                ['holidays', 'star', 'Holidays'],
              ] as const).map(([mode, icon, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => (mode === viewMode ? undefined : guarded(() => setViewMode(mode)))}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                    viewMode === mode ? 'bg-brand-700 text-white shadow-xs' : 'text-ink-600 hover:text-ink-900'
                  }`}
                >
                  <Icon name={icon} size={13} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            {viewMode === 'daily' && data?.canEdit && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                title="Manage dynamic grooming checklist items"
                onClick={() => setPolicyModalOpen(true)}
              >
                <Icon name="check" size={14} />
                <span className="hidden sm:inline">Manage Checklist</span>
              </button>
            )}
            {viewMode === 'daily' && data?.canOverride && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                title="Half-day timings"
                onClick={() => { setSessionForm(data.sessionTimes); setSettingsOpen(true); }}
              >
                <Icon name="settings" size={14} />
                <span className="hidden sm:inline">Half-day timings</span>
              </button>
            )}
            {viewMode === 'daily' && data?.canEdit && (
              <button type="button" className="btn-primary btn-sm" disabled={saving || dirtyCount === 0} onClick={openConfirm}>
                <Icon name="save" size={14} />
                <span>{saving ? 'Saving…' : dirtyCount > 0 ? `Save All Attendance (${dirtyCount})` : 'Save All Attendance'}</span>
              </button>
            )}
          </div>
        </div>
      </Card>

      {viewMode === 'monthly' && <MonthlyAttendanceMatrix options={options} />}
      {viewMode === 'holidays' && <HolidayCalendar locations={options?.locations ?? []} />}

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
                  Employees at these locations show as Holiday and are not counted absent. Marking normal attendance requires an authorised override.
                </p>
              </div>
            </div>
          )}

          {/* Summary cards (follow every filter except status/type; click to filter) */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard
              label="Total Scheduled Employees"
              value={s?.total ?? '—'}
              hint={s ? `Holiday ${s.holidayCount} · Weekly off ${s.weeklyOffCount}` : 'Active scheduled'}
              tone="slate"
              icon="users"
              active={!statusFilter && !lateOnly}
              onClick={() => guarded(() => { setStatusFilter(''); setLateOnly(false); setPage(1); })}
            />
            <SummaryCard
              label="Present Employees"
              value={s?.presentCount ?? '—'}
              hint="Full-day present"
              tone="emerald"
              icon="check"
              active={statusFilter === 'present' && !lateOnly}
              onClick={() => guarded(() => { setStatusFilter(statusFilter === 'present' ? '' : 'present'); setLateOnly(false); setPage(1); })}
            />
            <SummaryCard
              label="Absent Employees"
              value={s?.absentCount ?? '—'}
              hint="Marked absent"
              tone="red"
              icon="user"
              active={statusFilter === 'absent'}
              onClick={() => guarded(() => { setStatusFilter(statusFilter === 'absent' ? '' : 'absent'); setLateOnly(false); setPage(1); })}
            />
            <SummaryCard
              label="Half-Day Employees"
              value={s?.halfDayCount ?? '—'}
              hint={s ? `Morning ${s.morningHalfCount} · Afternoon ${s.afternoonHalfCount}` : 'Morning / afternoon'}
              tone="sky"
              icon="clock"
              active={statusFilter === 'half_day'}
              onClick={() => guarded(() => { setStatusFilter(statusFilter === 'half_day' ? '' : 'half_day'); setLateOnly(false); setPage(1); })}
            />
            <SummaryCard
              label="Late Arrivals"
              value={s?.lateArrivalsCount ?? '—'}
              hint="Past shift start + grace"
              tone="amber"
              icon="clock"
              active={lateOnly}
              onClick={() => guarded(() => { setLateOnly(!lateOnly); setStatusFilter(''); setPage(1); })}
            />
            <SummaryCard
              label="Not Marked"
              value={s?.notMarkedCount ?? '—'}
              hint="Pending attendance entry"
              tone="violet"
              icon="activity"
              active={statusFilter === 'not_marked'}
              onClick={() => guarded(() => { setStatusFilter(statusFilter === 'not_marked' ? '' : 'not_marked'); setLateOnly(false); setPage(1); })}
            />
            <SummaryCard
              label="Grooming Completed"
              value={s?.groomingCompletedCount ?? '—'}
              hint="Checklist passed"
              tone="teal"
              icon="check"
            />
            <SummaryCard
              label="Grooming Pending"
              value={s?.groomingPendingCount ?? '—'}
              hint="Checklist incomplete"
              tone="amber"
              icon="calendar"
            />
          </div>

          {/* Filters */}
          <Card className="card-pad space-y-3">
            <div className="relative">
              <Icon name="search" size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
              <input
                className="input h-11 pl-10 text-sm"
                placeholder="Search by employee name, employee ID or mobile number…"
                aria-label="Search employees"
                value={searchInput}
                onChange={(e) => { const v = e.target.value; guarded(() => { setSearchInput(v); setPage(1); }); }}
              />
              {searchInput.trim() !== search && (
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-ink-400">Searching…</span>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-9">
              <div>
                <label className="label">Attendance Date</label>
                <input
                  type="date"
                  className="input font-medium"
                  value={date}
                  onChange={(e) => { const v = e.target.value || todayDateString(); guarded(() => { setDate(v); setPage(1); }); }}
                />
              </div>
              <div>
                <label className="label">Location</label>
                <select className="input" value={locationId} onChange={(e) => { const v = e.target.value; guarded(() => { setLocationId(v); setFloorId(''); setSectionId(''); setDepartmentId(''); setPage(1); }); }}>
                  <option value="">All Permitted Stores</option>
                  {options?.locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Floor</label>
                <select className="input" value={floorId} onChange={(e) => { const v = e.target.value; guarded(() => { setFloorId(v); setSectionId(''); setPage(1); }); }}>
                  <option value="">All Floors</option>
                  {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Section</label>
                <select className="input" value={sectionId} onChange={(e) => { const v = e.target.value; guarded(() => { setSectionId(v); setPage(1); }); }}>
                  <option value="">All Sections</option>
                  {sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Department</label>
                <select className="input" value={departmentId} onChange={(e) => { const v = e.target.value; guarded(() => { setDepartmentId(v); setPage(1); }); }}>
                  <option value="">All Departments</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Designation</label>
                <select className="input" value={designationId} onChange={(e) => { const v = e.target.value; guarded(() => { setDesignationId(v); setPage(1); }); }}>
                  <option value="">All Designations</option>
                  {options?.designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Attendance Status</label>
                <select className="input" value={statusFilter} onChange={(e) => { const v = e.target.value; guarded(() => { setStatusFilter(v); setPage(1); }); }}>
                  <option value="">All Statuses</option>
                  <option value="present">Present</option>
                  <option value="half_day">Half Day</option>
                  <option value="absent">Absent</option>
                  <option value="on_leave">Leave</option>
                  <option value="on_duty">On Duty</option>
                  <option value="weekly_off">Weekly Off</option>
                  <option value="holiday">Holiday</option>
                  <option value="not_marked">Not Marked</option>
                </select>
              </div>
              <div>
                <label className="label">Shift</label>
                <select className="input" value={shiftFilter} onChange={(e) => { const v = e.target.value; guarded(() => { setShiftFilter(v); setPage(1); }); }}>
                  <option value="">All Shifts</option>
                  <option value="FEM2">FEM2</option>
                  <option value="MEN2">MEN2</option>
                  <option value="GEN">GEN</option>
                </select>
              </div>
              <div>
                <label className="label">Gender</label>
                <select className="input" value={genderFilter} onChange={(e) => { const v = e.target.value; guarded(() => { setGenderFilter(v); setPage(1); }); }}>
                  <option value="">All Genders</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                </select>
              </div>
              <div>
                <label className="label">Attendance Type</label>
                <select className="input" value={typeFilter} onChange={(e) => { const v = e.target.value; guarded(() => { setTypeFilter(v); setPage(1); }); }}>
                  <option value="">All Types</option>
                  <option value="full_day">Full Day</option>
                  <option value="half_day">Half Day (any)</option>
                  <option value="morning">Morning Half</option>
                  <option value="afternoon">Afternoon Half</option>
                </select>
              </div>
              <div className="flex items-end gap-1.5">
                <button type="button" className="btn-secondary flex-1" onClick={clearFilters}>
                  <Icon name="filter" size={14} />
                  <span>Clear filters</span>
                </button>
              </div>
              <div className="flex items-end gap-1.5">
                <button
                  type="button"
                  className="btn-secondary flex-1 text-xs"
                  onClick={() => {
                    const p = new URLSearchParams({ date, format: 'xlsx' });
                    if (search) p.set('search', search);
                    if (locationId) p.set('locationId', locationId);
                    if (floorId) p.set('floorId', floorId);
                    if (sectionId) p.set('sectionId', sectionId);
                    if (departmentId) p.set('departmentId', departmentId);
                    if (designationId) p.set('designationId', designationId);
                    if (shiftFilter) p.set('shiftCode', shiftFilter);
                    if (genderFilter) p.set('gender', genderFilter);
                    if (lateOnly) p.set('lateOnly', 'true');
                    if (statusFilter) p.set('status', statusFilter);
                    if (typeFilter) p.set('attendanceType', typeFilter);
                    window.open(`/api/mall/attendance-register/export-daily?${p.toString()}`, '_blank');
                  }}
                >
                  Excel
                </button>
                <button
                  type="button"
                  className="btn-secondary flex-1 text-xs"
                  onClick={() => {
                    const p = new URLSearchParams({ date, format: 'pdf' });
                    if (search) p.set('search', search);
                    if (locationId) p.set('locationId', locationId);
                    if (floorId) p.set('floorId', floorId);
                    if (sectionId) p.set('sectionId', sectionId);
                    if (departmentId) p.set('departmentId', departmentId);
                    if (designationId) p.set('designationId', designationId);
                    if (shiftFilter) p.set('shiftCode', shiftFilter);
                    if (genderFilter) p.set('gender', genderFilter);
                    if (lateOnly) p.set('lateOnly', 'true');
                    if (statusFilter) p.set('status', statusFilter);
                    if (typeFilter) p.set('attendanceType', typeFilter);
                    window.open(`/api/mall/attendance-register/export-daily?${p.toString()}`, '_blank');
                  }}
                >
                  PDF
                </button>
              </div>
            </div>
          </Card>

          {/* Bulk toolbar */}
          {data?.canEdit && (
            <Card className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs">
              <span className="font-semibold text-ink-700">Bulk:</span>
              <span className="rounded bg-ink-100 px-2 py-1 font-semibold text-ink-700">{selected.size} selected</span>
              <select aria-label="Bulk attendance type" className="input h-8 w-auto py-0 text-xs" value={bulkAction} onChange={(e) => setBulkAction(e.target.value)}>
                {BULK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <button type="button" className="btn-secondary btn-sm" disabled={selected.size === 0} onClick={() => applyBulk('selected', bulkAction)}>
                Apply to selected
              </button>
              <span className="mx-1 h-5 w-px bg-ink-200" />
              <button type="button" className="btn-secondary btn-sm" disabled={records.length === 0} onClick={() => applyBulk('visible', 'present')}>
                Mark visible Present ({records.length})
              </button>
              <button type="button" className="btn-secondary btn-sm" disabled={records.length === 0} onClick={() => applyBulk('visible', 'absent')}>
                Mark visible Absent ({records.length})
              </button>
              {dirtyCount > 0 && (
                <button type="button" className="btn-ghost btn-sm ml-auto text-red-600" onClick={() => setDraft({})}>
                  Discard {dirtyCount} change(s)
                </button>
              )}
              {data.isFuture && (
                <span className="text-amber-700">Future date: only Leave, Weekly Off and Holiday can be recorded.</span>
              )}
            </Card>
          )}

          {/* Table */}
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 bg-ink-50/60 px-4 py-2.5 text-xs text-ink-600">
              <span>
                <strong className="text-ink-900">{total}</strong> matching employee(s) · {scopeLabel}
                {dirtyCount > 0 && (
                  <span className="ml-2 rounded bg-brand-100 px-2 py-0.5 font-semibold text-brand-800">{dirtyCount} unsaved change(s)</span>
                )}
              </span>
              {data && (
                <span className="text-ink-500">
                  Half day: morning {data.sessionTimes.morningStart}–{data.sessionTimes.morningEnd}, afternoon {data.sessionTimes.afternoonStart}–{data.sessionTimes.afternoonEnd}
                </span>
              )}
            </div>

            {error ? (
              <p role="alert" className="p-5 text-sm text-red-600">{error}</p>
            ) : loading && !data ? (
              <div className="p-5"><Skeleton lines={8} /></div>
            ) : records.length === 0 ? (
              <EmptyState
                title="No employees found"
                description={search ? `No employee matches “${search}” with the selected filters.` : 'Try another date, location, floor or section.'}
              />
            ) : (
              <div className={`max-h-[65vh] overflow-auto ${loading ? 'opacity-60 transition-opacity' : ''}`}>
                <table className="table-base">
                  <thead className="sticky top-0 z-10 shadow-2xs">
                    <tr>
                      {data?.canEdit && (
                        <th className="w-10">
                          <input
                            type="checkbox"
                            aria-label="Select all visible"
                            checked={allVisibleSelected}
                            onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(records.map((r) => r.employeeId)))}
                          />
                        </th>
                      )}
                      <th className="min-w-[240px]">Employee</th>
                      <th className="w-28">Gender / Shift</th>
                      <th className="w-36">Arrival</th>
                      <th className="w-32">Shift Start</th>
                      <th className="w-40">Scheduled Leave / Closing</th>
                      <th className="min-w-[190px]">Grooming Checklist</th>
                      <th className="w-60">Attendance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((row) => {
                      const eff = effective(row);
                      const effStatus: EffectiveStatus = eff.status || 'not_marked';
                      const rowDraft = draft[row.employeeId];
                      const arrivalVal = rowDraft?.arrivalTime ?? row.arrivalTime ?? '10:00';
                      const shiftStartVal = rowDraft?.shiftStartTime ?? row.shiftStartTime ?? '10:00';
                      const closingVal = rowDraft?.scheduledClosingTime ?? row.scheduledClosingTime ?? (row.gender === 'female' ? '20:00' : '21:00');
                      const groomingList = row.groomingItems ?? [];
                      const updateExtra = (patch: Partial<Draft>) => {
                        setDraft((prev) => {
                          const existing = prev[row.employeeId];
                          const fallbackStatus: RegisterStatus =
                            existing?.status ??
                            (row.status !== 'not_marked' ? (row.status as RegisterStatus) : 'present');
                          const fallbackSession: HalfSession | null =
                            existing?.session ?? (fallbackStatus === 'half_day' ? row.halfDaySession : null);
                          return {
                            ...prev,
                            [row.employeeId]: {
                              ...existing,
                              status: fallbackStatus,
                              session: fallbackSession,
                              ...patch,
                            },
                          };
                        });
                      };
                      const isHolidayRow = row.dayType === 'government_holiday' || row.dayType === 'company_holiday';
                      return (
                        <tr key={row.employeeId} className={eff.pending ? 'bg-brand-50/50' : isHolidayRow ? 'bg-amber-50/40' : undefined}>
                          {data?.canEdit && (
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select ${row.fullName}`}
                                checked={selected.has(row.employeeId)}
                                onChange={() =>
                                  setSelected((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(row.employeeId)) next.delete(row.employeeId);
                                    else next.add(row.employeeId);
                                    return next;
                                  })
                                }
                              />
                            </td>
                          )}
                          <td>
                            <div className="flex items-start gap-2.5">
                              <Avatar name={row.fullName} src={row.photoUrl} size={32} />
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-ink-900">{row.fullName}</p>
                                <p className="text-[11px] text-ink-500">
                                  <span className="font-mono font-semibold text-brand-700">{row.employeeCode}</span>
                                  {row.locationCode ? ` · ${row.locationCode}` : ''}
                                  {' · '}
                                  {row.floorName} / {row.sectionName}
                                </p>
                                <p className="text-[11px] text-ink-400">
                                  Current attendance:{' '}
                                  <span className={eff.pending ? 'font-semibold text-brand-700' : 'text-ink-600'}>
                                    {eff.pending ? `${statusText(effStatus, eff.session)} (unsaved)` : row.statusLabel}
                                  </span>
                                </p>
                                {row.holidayName && <span className="text-[11px] text-amber-700">{row.holidayName}</span>}
                              </div>
                            </div>
                          </td>
                          <td className="text-xs">
                            <p className="font-medium text-ink-800 capitalize">{row.gender ?? '—'}</p>
                            <p className="text-[11px] text-ink-500 uppercase">{rowDraft?.shiftCode ?? row.shiftCode ?? (row.gender === 'female' ? 'FEM2' : 'MEN2')}</p>
                          </td>
                          <td>
                            <div className="space-y-1">
                              <input
                                type="time"
                                aria-label={`Arrival for ${row.fullName}`}
                                className="input h-8 w-28 py-0 text-xs"
                                disabled={!data?.canEdit}
                                value={arrivalVal}
                                onChange={(e) => updateExtra({ arrivalTime: e.target.value })}
                              />
                              <div className="flex flex-wrap gap-1">
                                {row.isQrVerified && <Badge tone="success">QR</Badge>}
                                {row.isLateArrival && <Badge tone="warning">Late +{row.lateMinutes ?? 0}m</Badge>}
                              </div>
                            </div>
                          </td>
                          <td>
                            <select
                              aria-label={`Shift start for ${row.fullName}`}
                              className="input h-8 w-28 py-0 text-xs"
                              disabled={!data?.canEdit}
                              value={shiftStartVal}
                              onChange={(e) => updateExtra({ shiftStartTime: e.target.value })}
                            >
                              {SHIFT_START_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              type="time"
                              aria-label={`Scheduled closing for ${row.fullName}`}
                              className="input h-8 w-28 py-0 text-xs"
                              disabled={!data?.canEdit}
                              value={closingVal}
                              onChange={(e) => updateExtra({ scheduledClosingTime: e.target.value })}
                            />
                          </td>
                          <td>
                            <div className="flex flex-col gap-1 text-xs text-ink-700">
                              {groomingList.map((item) => {
                                const isBusy = togglingKey === `${row.employeeId}:${item.key}`;
                                return (
                                  <div key={item.key} className="flex items-center justify-between gap-2">
                                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        disabled={!data?.canEdit || isBusy}
                                        checked={item.status === 'completed'}
                                        onChange={(e) => {
                                          const nextStatus = e.target.checked ? 'completed' : 'pending';
                                          void autoToggleGrooming(row, item, nextStatus);
                                        }}
                                      />
                                      <span className={item.status === 'not_applicable' ? 'text-ink-400' : 'font-medium text-ink-900'}>
                                        {item.label}
                                        {item.status === 'not_applicable' ? ' (N/A)' : ''}
                                      </span>
                                    </label>
                                    {data?.canEdit && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        className={`text-[10px] px-1 rounded border ${item.status === 'not_applicable' ? 'border-brand-500 text-brand-700 bg-brand-50' : 'border-ink-200 text-ink-400 hover:text-ink-600'}`}
                                        title="Toggle Not Applicable"
                                        onClick={() => {
                                          const nextStatus = item.status === 'not_applicable' ? 'pending' : 'not_applicable';
                                          void autoToggleGrooming(row, item, nextStatus);
                                        }}
                                      >
                                        N/A
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              {row.genderMissing && (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <Badge tone="danger">Gender not recorded</Badge>
                                  {data?.canEdit && (
                                    <select
                                      aria-label={`Set gender for ${row.fullName}`}
                                      className="rounded border border-red-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-ink-800"
                                      defaultValue=""
                                      onChange={async (e) => {
                                        const g = e.target.value as 'female' | 'male';
                                        if (!g) return;
                                        try {
                                          await api.patch(`/employees/${row.employeeId}`, { gender: g });
                                          toast.success(`Updated gender for ${row.fullName} to ${g}.`);
                                          void loadRegister();
                                        } catch (err) {
                                          toast.error(errorMessage(err));
                                        }
                                      }}
                                    >
                                      <option value="" disabled>Set gender…</option>
                                      <option value="female">Female</option>
                                      <option value="male">Male</option>
                                    </select>
                                  )}
                                </div>
                              )}
                              {(() => {
                                const c = groomingCompliance(groomingList);
                                return (
                                  <div className="pt-0.5 flex items-center gap-1.5 text-[10px]">
                                    <Badge tone={c.isCompliant ? 'success' : 'warning'}>{c.label}</Badge>
                                    {c.notApplicable > 0 && <span className="text-ink-400">{c.notApplicable} N/A</span>}
                                  </div>
                                );
                              })()}
                            </div>
                          </td>
                          <td>
                            <div className="flex items-center gap-1.5">
                              <select
                                aria-label={`Attendance for ${row.fullName}`}
                                className="input h-8 w-36 py-0 text-xs"
                                disabled={!data?.canEdit}
                                value={eff.status}
                                onChange={(e) => {
                                  const v = e.target.value as RegisterStatus | '';
                                  setRowStatus(row, v, v === 'half_day' ? (eff.status === 'half_day' ? eff.session : null) : null);
                                }}
                              >
                                <option value="">{row.isMarked ? '— select —' : 'Not Marked'}</option>
                                {STATUS_OPTIONS.map((o) => (
                                  <option key={o.value} value={o.value} disabled={Boolean(data?.isFuture) && ['present', 'half_day', 'absent', 'on_duty'].includes(o.value)}>
                                    {o.label}
                                  </option>
                                ))}
                              </select>
                              {eff.status === 'half_day' && (
                                <select
                                  aria-label={`Half-day session for ${row.fullName}`}
                                  className={`input h-8 w-28 py-0 text-xs ${!eff.session ? 'border-red-400 ring-1 ring-red-300' : ''}`}
                                  disabled={!data?.canEdit}
                                  value={eff.session ?? ''}
                                  onChange={(e) => setRowStatus(row, 'half_day', (e.target.value || null) as HalfSession | null)}
                                >
                                  <option value="">Which half?</option>
                                  <option value="morning">Morning</option>
                                  <option value="afternoon">Afternoon</option>
                                </select>
                              )}
                              <button
                                type="button"
                                className="btn-ghost btn-sm px-1.5"
                                title="Change history"
                                aria-label={`Change history for ${row.fullName}`}
                                onClick={() => void openHistory(row)}
                              >
                                <Icon name="activity" size={14} />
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

            {/* Footer: totals, page size, page numbers */}
            {data && total > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-200 px-4 py-2.5 text-xs text-ink-600">
                <span>
                  Showing <strong className="text-ink-900">{startIdx}–{endIdx}</strong> of <strong className="text-ink-900">{total}</strong> employee(s)
                  {s && total !== s.total && <span className="text-ink-500"> (filtered from {s.total} in this scope)</span>}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-ink-500" htmlFor="att-page-size">Rows per page</label>
                  <select
                    id="att-page-size"
                    className="input h-7 w-auto py-0 text-xs"
                    value={pageSize}
                    onChange={(e) => { const v = Number(e.target.value); guarded(() => { setPageSize(v); setPage(1); }); }}
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                  <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => guarded(() => setPage(page - 1))}>
                    Previous
                  </button>
                  {pageList(page, data.totalPages).map((p, i) =>
                    p === '…' ? (
                      <span key={`gap-${i}`} className="px-1 text-ink-400">…</span>
                    ) : (
                      <button
                        key={p}
                        type="button"
                        aria-current={p === page ? 'page' : undefined}
                        className={`min-w-[28px] rounded-md px-2 py-1 font-semibold tabular-nums ${p === page ? 'bg-brand-700 text-white' : 'border border-ink-200 hover:bg-ink-50'}`}
                        onClick={() => p !== page && guarded(() => setPage(p))}
                      >
                        {p}
                      </button>
                    ),
                  )}
                  <button type="button" className="btn-secondary btn-sm" disabled={page >= data.totalPages} onClick={() => guarded(() => setPage(page + 1))}>
                    Next
                  </button>
                </div>
              </div>
            )}
          </Card>
        </>
      )}

      {/* Save confirmation */}
      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Confirm attendance update"
        description="Only the employees listed below will be changed."
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setConfirmOpen(false)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={saving} onClick={() => void submit()}>
              {saving ? 'Saving…' : `Save ${dirtyCount} change(s)`}
            </button>
          </>
        }
      >
        <dl className="grid grid-cols-[140px_1fr] gap-y-2 text-sm">
          <dt className="text-ink-500">Attendance date</dt>
          <dd className="font-semibold">{data?.dateFormatted}</dd>
          <dt className="text-ink-500">Location</dt>
          <dd>{locationId ? options?.locations.find((l) => String(l.id) === locationId)?.name : 'All permitted locations'}</dd>
          <dt className="text-ink-500">Floor / Section</dt>
          <dd>
            {floorId ? options?.floors.find((f) => String(f.id) === floorId)?.name : 'All floors'} /{' '}
            {sectionId ? options?.sections.find((x) => String(x.id) === sectionId)?.name : 'All sections'}
          </dd>
          <dt className="text-ink-500">Employees affected</dt>
          <dd className="font-semibold">{dirtyCount}</dd>
          <dt className="text-ink-500">Attendance type</dt>
          <dd>
            <ul className="space-y-0.5">
              {draftSummary.map(([label, n]) => <li key={label}>{label}: <strong>{n}</strong></li>)}
            </ul>
          </dd>
        </dl>
      </Modal>

      {/* Holiday override */}
      <Modal
        open={Boolean(overrideOpen)}
        onClose={() => setOverrideOpen(null)}
        title={`Holiday override — ${overrideOpen?.holidayName ?? ''}`}
        description="This date is a holiday for some selected employees. The override is recorded in the audit log."
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setOverrideOpen(null)}>Cancel</button>
            <button
              type="button"
              className="btn-primary"
              disabled={saving || overrideReason.trim().length < 5}
              onClick={() => void submit({ reason: overrideReason.trim() })}
            >
              Override and save
            </button>
          </>
        }
      >
        <p className="mb-3 text-sm text-ink-600">{overrideOpen?.message}</p>
        <label className="label" htmlFor="override-reason">Reason (required)</label>
        <textarea
          id="override-reason"
          className="input min-h-[80px]"
          maxLength={500}
          value={overrideReason}
          onChange={(e) => setOverrideReason(e.target.value)}
          placeholder="e.g. Store opened for festival sale; staff worked on the holiday"
        />
      </Modal>

      {/* Change history */}
      <Modal open={Boolean(historyFor)} onClose={() => setHistoryFor(null)} title={`Attendance history — ${historyFor?.fullName ?? ''}`} description={data?.dateFormatted}>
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
      {/* Shift & Grooming Modal */}
      <Modal
        open={Boolean(groomingRow)}
        onClose={() => setGroomingRow(null)}
        title={groomingRow ? `Shift & Grooming — ${groomingRow.fullName} (${groomingRow.employeeCode})` : 'Shift & Grooming'}
        footer={
          <button type="button" className="btn-primary btn-sm" onClick={() => setGroomingRow(null)}>
            Done
          </button>
        }
      >
        {groomingRow && (() => {
          const rowDraft = draft[groomingRow.employeeId];
          const arrivalVal = rowDraft?.arrivalTime ?? groomingRow.arrivalTime ?? '10:00';
          const shiftStartVal = rowDraft?.shiftStartTime ?? groomingRow.shiftStartTime ?? '10:00';
          const closingVal = rowDraft?.scheduledClosingTime ?? groomingRow.scheduledClosingTime ?? (groomingRow.gender === 'female' ? '20:00' : '21:00');
          const updateExtra = (patch: Partial<Draft>) => {
            setDraft((prev) => {
              const existing = prev[groomingRow.employeeId];
              const fallbackStatus: RegisterStatus =
                existing?.status ??
                (groomingRow.status !== 'not_marked' ? (groomingRow.status as RegisterStatus) : 'present');
              const fallbackSession: HalfSession | null =
                existing?.session ?? (fallbackStatus === 'half_day' ? groomingRow.halfDaySession : null);
              return {
                ...prev,
                [groomingRow.employeeId]: {
                  ...existing,
                  status: fallbackStatus,
                  session: fallbackSession,
                  ...patch,
                },
              };
            });
          };
          return (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-ink-600 mb-1">Arrival</label>
                  <input type="time" className="input h-8 w-full text-xs" disabled={!data?.canEdit} value={arrivalVal} onChange={(e) => updateExtra({ arrivalTime: e.target.value })} />
                </div>
                <div>
                  <label className="block font-medium text-ink-600 mb-1">Shift Start</label>
                  <select className="input h-8 w-full text-xs" disabled={!data?.canEdit} value={shiftStartVal} onChange={(e) => updateExtra({ shiftStartTime: e.target.value })}>
                    {SHIFT_START_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-ink-600 mb-1">Scheduled Closing</label>
                  <input type="time" className="input h-8 w-full text-xs" disabled={!data?.canEdit} value={closingVal} onChange={(e) => updateExtra({ scheduledClosingTime: e.target.value })} />
                </div>
              </div>
              <p className="text-ink-500">
                Grooming items are ticked in the register table or the shop Daily Checklist (Staff Grooming), and save straight away.
              </p>
            </div>
          );
        })()}
      </Modal>
      <GroomingPolicyModal
        open={policyModalOpen}
        onClose={() => setPolicyModalOpen(false)}
        onChanged={() => void loadRegister()}
        locations={options?.locations ?? []}
        departments={options?.departments ?? []}
        sections={options?.sections ?? []}
      />
    </div>
  );
}
