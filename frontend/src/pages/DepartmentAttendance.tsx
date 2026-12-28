import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { showList } from '../lib/motion';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, Badge, Card, ConfirmDialog, EmptyState, Field, Modal, PageHeader, Skeleton, Tabs, StatCard } from '../components/ui';
import { StatusButtons, StatusSelect } from '../components/attendance/StatusControls';
import { ShiftName, ShiftRequests, useShiftWaiting, type PendingShift, type ShiftMode } from '../components/attendance/ShiftChange';
import { CHOICES, choiceLabel, type AnyStatus, type HalfSession } from '../components/attendance/attendanceShared';

type AttStatus = 'present' | 'holiday_present' | 'absent' | 'half_day' | 'weekly_off' | 'holiday' | 'leave';
type TabKey = 'register' | 'shifts' | 'corrections' | 'history' | 'management';

interface ScopeOption {
  id: number;
  name: string;
  code: string;
  locationId?: number | null;
  floorId?: number | null;
  departmentId?: number | null;
}

interface RegisterRecord {
  sl: number;
  employeeId: number;
  employeeCode: string;
  fullName: string;
  locationName: string | null;
  floorName: string | null;
  departmentName: string | null;
  sectionName: string | null;
  designationTitle: string | null;
  photoUrl: string | null;
  status: AttStatus | 'not_marked';
  halfDaySession: HalfSession | null;
  holidayName: string | null;
  isOffDay: boolean;
  shiftCode: string | null;
  pendingShift: PendingShift | null;
  notes: string | null;
  markedByName: string | null;
}

interface RegisterResponse {
  date: string;
  scope: {
    isGlobalAdmin: boolean;
    isStoreWide: boolean;
    canEdit: boolean;
    canApproveCorrections: boolean;
    shiftMode: ShiftMode;
    locations: ScopeOption[];
    floors: ScopeOption[];
    departments: ScopeOption[];
    sections: ScopeOption[];
  };
  summary: {
    total: number;
    present: number;
    holidayPresent: number;
    absent: number;
    halfDay: number;
    onLeave: number;
    weeklyOff: number;
    holiday: number;
    notMarked: number;
  };
  submission: {
    id: number;
    submittedAt: string;
    submittedByName: string;
    notes: string | null;
  } | null;
  records: RegisterRecord[];
}

interface CorrectionItem {
  id: number;
  employeeId: number;
  employeeName: string;
  employeeCode: string;
  departmentName: string | null;
  sectionName: string | null;
  requestedByName: string | null;
  workDate: string;
  requestedStatus: string | null;
  reason: string;
  status: string;
  reviewedByName: string | null;
  reviewNote: string | null;
}

interface HistoryItem {
  id: number;
  workDate: string;
  employeeId: number;
  employeeCode: string;
  fullName: string;
  departmentName: string | null;
  sectionName: string | null;
  status: string;
  notes: string | null;
  source: string;
  markedByName: string | null;
}

interface ManagementSummaryResponse {
  date: string;
  overall: {
    total: number;
    present: number;
    absent: number;
    halfDay: number;
    onLeave: number;
    weeklyOff: number;
    holiday: number;
    notMarked: number;
    attendancePercent: number;
  };
  departments: Array<{
    departmentId: number;
    departmentName: string;
    locationName: string | null;
    total: number;
    present: number;
    absent: number;
    halfDay: number;
    onLeave: number;
    weeklyOff: number;
    holiday: number;
    notMarked: number;
    attendancePercent: number;
  }>;
}

const STATUS_TONE: Record<AttStatus | 'not_marked', 'success' | 'danger' | 'warning' | 'brand' | 'neutral'> = {
  present: 'success',
  holiday_present: 'success',
  absent: 'danger',
  half_day: 'warning',
  weekly_off: 'neutral',
  holiday: 'brand',
  leave: 'brand',
  not_marked: 'neutral',
};

export default function DepartmentAttendance() {
  useDocumentTitle('Department Attendance');
  const { toast } = useToast();

  // Notifications about shift changes open that tab directly.
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') ?? 'register') as TabKey;
  const setTab = (next: TabKey) => setParams(next === 'register' ? {} : { tab: next }, { replace: true });
  const waitingShifts = useShiftWaiting();
  const [date, setDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [register, setRegister] = useState<RegisterResponse | null>(null);
  const [savingIds, setSavingIds] = useState<number[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const inFlight = useRef(0);
  const seq = useRef(0);

  const [corrections, setCorrections] = useState<CorrectionItem[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyFrom, setHistoryFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [historyTo, setHistoryTo] = useState(() => todayDateString());
  const [mgmtSummary, setMgmtSummary] = useState<ManagementSummaryResponse | null>(null);

  const [corrTarget, setCorrTarget] = useState<RegisterRecord | null>(null);
  const [corrStatus, setCorrStatus] = useState<AttStatus>('present');
  const [corrReason, setCorrReason] = useState('');

  const loadRegister = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ date });
      if (locationId) qs.set('locationId', locationId);
      if (floorId) qs.set('floorId', floorId);
      if (departmentId) qs.set('departmentId', departmentId);
      if (sectionId) qs.set('sectionId', sectionId);
      if (search.trim()) qs.set('search', search.trim());

      const res = await api.get<RegisterResponse>(`/department-attendance/register?${qs.toString()}`);
      // A newer request or a save that started meanwhile wins over this answer.
      if (mine === seq.current) setRegister(res);
    } catch (err) {
      if (mine === seq.current) setError(errorMessage(err));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [date, locationId, floorId, departmentId, sectionId, search]);

  const loadCorrections = useCallback(async () => {
    try {
      const res = await api.get<{ corrections: CorrectionItem[] }>('/department-attendance/corrections');
      setCorrections(res.corrections);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [toast]);

  const loadHistory = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from: historyFrom, to: historyTo });
      if (departmentId) qs.set('departmentId', departmentId);
      if (sectionId) qs.set('sectionId', sectionId);
      const res = await api.get<{ records: HistoryItem[] }>(`/department-attendance/history?${qs.toString()}`);
      setHistory(res.records);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [historyFrom, historyTo, departmentId, sectionId, toast]);

  const loadManagement = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ date });
      if (locationId) qs.set('locationId', locationId);
      const res = await api.get<ManagementSummaryResponse>(`/department-attendance/management-summary?${qs.toString()}`);
      setMgmtSummary(res);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [date, locationId, toast]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadRegister(), 150);
    return () => window.clearTimeout(t);
  }, [loadRegister]);

  useEffect(() => {
    if (tab === 'corrections') void loadCorrections();
    if (tab === 'history') void loadHistory();
    if (tab === 'management') void loadManagement();
  }, [tab, loadCorrections, loadHistory, loadManagement]);

  useSocketEvent('mall:updated', () => { if (inFlight.current === 0) void loadRegister(); });

  /** Saves at once; the row goes back to what it was if the server refuses. */
  const mark = async (rows: { rec: RegisterRecord; status: AttStatus; session: HalfSession | null; notes: string | null }[], isBulk = false) => {
    const ids = rows.map((r) => r.rec.employeeId);
    const next = new Map(rows.map((r) => [r.rec.employeeId, r]));
    const put = (fn: (rec: RegisterRecord) => RegisterRecord) => setRegister((r) => r && { ...r, records: r.records.map((rec) => (next.has(rec.employeeId) ? fn(rec) : rec)) });
    seq.current += 1;
    inFlight.current += 1;
    setSavingIds((p) => [...p, ...ids]);
    put((rec) => { const n = next.get(rec.employeeId)!; return { ...rec, status: n.status, halfDaySession: n.session, notes: n.notes }; });
    try {
      await api.post('/department-attendance/mark', { date, isBulk, entries: rows.map((r) => ({ employeeId: r.rec.employeeId, status: r.status, halfDaySession: r.session, notes: r.notes })) });
      if (isBulk) toast(`${rows.length} marked Present.`, 'success');
    } catch (err) {
      put((rec) => next.get(rec.employeeId)!.rec);
      toast(`Not saved. ${errorMessage(err)}`, 'error');
    } finally {
      inFlight.current -= 1;
      setSavingIds((p) => p.filter((id) => !ids.includes(id)));
      if (inFlight.current === 0) void loadRegister();
    }
  };

  const handleSubmitRegister = async () => {
    setBusy(true);
    try {
      await api.post('/department-attendance/submit', {
        date,
        locationId: locationId ? Number(locationId) : null,
        floorId: floorId ? Number(floorId) : null,
        departmentId: departmentId ? Number(departmentId) : null,
        sectionId: sectionId ? Number(sectionId) : null,
      });
      toast('Daily attendance register submitted.', 'success');
      await loadRegister();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!corrTarget) return;
    setBusy(true);
    try {
      await api.post('/department-attendance/corrections', {
        employeeId: corrTarget.employeeId,
        workDate: date,
        requestedStatus: corrStatus,
        reason: corrReason,
      });
      toast('Correction request submitted.', 'success');
      setCorrTarget(null);
      setCorrReason('');
      if (tab === 'corrections') await loadCorrections();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const scope = register?.scope;
  const summary = register?.summary;

  const tabs = [
    { value: 'register', label: 'Daily Register', count: summary?.total },
    ...(scope && scope.shiftMode !== 'none' ? [{ value: 'shifts', label: 'Shift changes', count: waitingShifts || undefined }] : []),
    { value: 'corrections', label: 'Corrections', count: corrections.filter((c) => c.status === 'pending').length || undefined },
    { value: 'history', label: 'Date-wise History' },
    ...(scope?.isStoreWide || scope?.isGlobalAdmin ? [{ value: 'management', label: 'Management Summary' }] : []),
  ];

  // A card shows only those people. The list is further down, so it comes into view.
  const shown = (register?.records ?? []).filter((r) => !only || r.status === only);
  const tap = (status: string) => { setOnly((o) => (o === status ? '' : status)); window.requestAnimationFrame(() => showList(listRef.current)); };
  const unmarked = (register?.records ?? []).filter((r) => r.status === 'not_marked');
  const isFuture = date > todayDateString();
  const statusProps = (rec: RegisterRecord) => ({
    name: rec.fullName, status: rec.status, session: rec.halfDaySession, offDay: rec.isOffDay, future: isFuture, disabled: savingIds.includes(rec.employeeId),
    onChange: (status: AnyStatus, session: HalfSession | null) => void mark([{ rec, status: status as AttStatus, session, notes: rec.notes }]),
  });
  const remark = (rec: RegisterRecord, cls: string) => (
    <input key={rec.notes ?? ''} type="text" className={`input ${cls}`} placeholder="Reason (optional)" aria-label={`Reason for ${rec.fullName}`} maxLength={255} defaultValue={rec.notes ?? ''}
      disabled={rec.status === 'not_marked' || savingIds.includes(rec.employeeId)}
      onBlur={(e) => { const notes = e.target.value.trim() || null; if (notes !== rec.notes && rec.status !== 'not_marked') void mark([{ rec, status: rec.status, session: rec.halfDaySession, notes }]); }} />
  );
  const shift = (rec: RegisterRecord, large = false) => (
    <ShiftName large={large} employeeId={rec.employeeId} name={rec.fullName} shift={rec.shiftCode} pending={rec.pendingShift} mode={scope?.shiftMode ?? 'none'} onChanged={() => void loadRegister()} />
  );
  const correctionButton = (rec: RegisterRecord, cls: string) => (
    <button type="button" className={cls} onClick={() => { setCorrTarget(rec); setCorrStatus(rec.status === 'not_marked' ? 'present' : rec.status); }}>Ask for a correction</button>
  );

  return (
    <div className="touch space-y-5">
      <PageHeader
        title="Department attendance"
        description="Choose a status and it is saved at once."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Attendance date" />
            <button type="button" className="btn-secondary" onClick={() => void loadRegister()} disabled={loading}>
              Refresh
            </button>
          </div>
        }
      />

      {/* Auto-detected Scope Banner */}
      {scope && (
        <Card className="card-pad hidden bg-ink-50 sm:block">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-ink-800">Authorized Scope:</span>
              <Badge tone="brand">
                Stores: {scope.locations.map((l) => l.name).join(', ') || 'None'}
              </Badge>
              {!scope.isStoreWide && !scope.isGlobalAdmin && (
                <>
                  {scope.floors.length > 0 && <Badge tone="neutral">Floors: {scope.floors.map((f) => f.name).join(', ')}</Badge>}
                  {scope.departments.length > 0 && <Badge tone="neutral">Depts: {scope.departments.map((d) => d.name).join(', ')}</Badge>}
                  {scope.sections.length > 0 && <Badge tone="neutral">Sections: {scope.sections.map((s) => s.name).join(', ')}</Badge>}
                </>
              )}
              {(scope.isStoreWide || scope.isGlobalAdmin) && <Badge tone="success">Store-wide Access</Badge>}
            </div>
            {register?.submission && (
              <span className="text-emerald-700 font-medium">
                Submitted by {register.submission.submittedByName}
              </span>
            )}
          </div>
        </Card>
      )}

      {error && (
        <div role="alert">
          <Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>
        </div>
      )}

      <Tabs tabs={tabs} value={tab} onChange={(v) => setTab(v as TabKey)} />

      {/* Summary Cards */}
      {summary && tab === 'register' && (
        <>
        <p className="text-sm text-ink-700 sm:hidden">
          <strong className="font-semibold text-ink-900">{summary.present + summary.holidayPresent} present</strong>, {summary.absent} absent, {summary.halfDay} half day, {summary.onLeave + summary.weeklyOff + summary.holiday} off or on leave.{' '}
          <strong className={summary.notMarked ? 'font-semibold text-amber-800' : 'font-semibold text-emerald-700'}>{summary.notMarked ? `${summary.notMarked} of ${summary.total} left to mark.` : 'Everyone is marked.'}</strong>
        </p>
        <div className="hidden gap-3 sm:grid sm:grid-cols-3 lg:grid-cols-9">
          <StatCard label="Total" value={summary.total} active={!only} onClick={() => tap('')} />
          <StatCard label="Present" value={summary.present} tone="success" active={only === 'present'} onClick={() => tap('present')} />
          <StatCard label="Holiday Present" value={summary.holidayPresent} tone="success" active={only === 'holiday_present'} onClick={() => tap('holiday_present')} />
          <StatCard label="Absent" value={summary.absent} tone="danger" active={only === 'absent'} onClick={() => tap('absent')} />
          <StatCard label="Half Day" value={summary.halfDay} tone="warning" active={only === 'half_day'} onClick={() => tap('half_day')} />
          <StatCard label="On Leave" value={summary.onLeave} active={only === 'leave'} onClick={() => tap('leave')} />
          <StatCard label="Weekly Off" value={summary.weeklyOff} active={only === 'weekly_off'} onClick={() => tap('weekly_off')} />
          <StatCard label="Holiday" value={summary.holiday} active={only === 'holiday'} onClick={() => tap('holiday')} />
          <StatCard label="Not Marked" value={summary.notMarked} active={only === 'not_marked'} onClick={() => tap('not_marked')} />
        </div>
        </>
      )}

      {/* Tab 1: Daily Register */}
      {tab === 'register' && (
        <div className="space-y-4">
          <Card className="card-pad">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <input
                type="search"
                className="input"
                placeholder="Search employee..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {scope && scope.locations.length > 1 && (
                <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                  <option value="">All Authorized Stores</option>
                  {scope.locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              )}
              {scope && scope.floors.length > 1 && (
                <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
                  <option value="">All Floors</option>
                  {scope.floors.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              )}
              {scope && scope.departments.length > 1 && (
                <select className="input" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                  <option value="">All Departments</option>
                  {scope.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}
              {scope && scope.sections.length > 1 && (
                <select className="input" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                  <option value="">All Sections</option>
                  {scope.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {scope?.canEdit && (
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-3">
                {!isFuture && (
                  <button type="button" className="btn-primary w-full sm:w-auto" disabled={unmarked.length === 0 || savingIds.length > 0} onClick={() => setBulkOpen(true)}>
                    {unmarked.length ? `Mark the ${unmarked.length} not marked as Present` : 'Everyone is marked'}
                  </button>
                )}
                <button type="button" className="btn-secondary" disabled={busy || loading} onClick={() => void handleSubmitRegister()}>
                  Submit attendance
                </button>
              </div>
            )}
          </Card>

          {loading && !register ? (
            <Card className="card-pad">
              <Skeleton className="h-32 w-full" />
            </Card>
          ) : (
            <div ref={listRef} className="scroll-mt-20">
            <Card className="overflow-hidden">
              {only && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 border-b border-ink-100 px-4 py-2 text-sm text-ink-800">
                  <span>Showing only: <strong className="font-semibold text-ink-900">{choiceLabel(only as AnyStatus)}</strong> ({shown.length})</span>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => tap('')}>Show everyone</button>
                </div>
              )}
              <ul className="divide-y divide-ink-100 lg:hidden">
                {shown.map((rec) => (
                  <li key={rec.employeeId} className="space-y-2 p-3.5">
                    <div className="flex items-center gap-3">
                      <Avatar name={rec.fullName} src={rec.photoUrl} size={38} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-base font-medium text-ink-900">{rec.fullName}</p>
                        <p className="text-xs text-ink-600">{[rec.employeeCode, rec.departmentName, rec.sectionName].filter(Boolean).join(' · ')}</p>
                        {rec.holidayName && <p className="text-xs text-violet-800">{rec.holidayName}</p>}
                      </div>
                      {savingIds.includes(rec.employeeId) && <span className="text-xs text-ink-600">Saving…</span>}
                    </div>
                    {scope?.canEdit ? <StatusButtons {...statusProps(rec)} /> : <Badge tone={STATUS_TONE[rec.status]}>{choiceLabel(rec.status)}</Badge>}
                    {scope?.canEdit && (rec.status === 'absent' || rec.status === 'half_day' || rec.notes) && remark(rec, 'h-11')}
                    <div className="flex flex-wrap items-center justify-between gap-x-3">
                      {shift(rec, true)}
                      {!scope?.canEdit && correctionButton(rec, 'min-h-11 text-sm font-medium text-brand-700')}
                    </div>
                  </li>
                ))}
              </ul>
              <table className="table-base hidden lg:table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Department / section</th>
                    <th>Attendance</th>
                    <th>Shift</th>
                    <th>Reason</th>
                    <th><span className="sr-only">Correction</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((rec) => (
                    <tr key={rec.employeeId}>
                      <td className="font-medium">
                        {rec.fullName}
                        <div className="text-xs font-normal text-ink-600">{rec.employeeCode} · {rec.designationTitle ?? 'Staff'}</div>
                        {rec.holidayName && <div className="text-xs font-normal text-violet-800">{rec.holidayName}</div>}
                      </td>
                      <td>
                        {rec.departmentName ?? '—'}
                        <div className="text-xs text-ink-600">{rec.sectionName ?? rec.floorName ?? '—'}</div>
                      </td>
                      <td>{scope?.canEdit ? <StatusSelect {...statusProps(rec)} /> : <Badge tone={STATUS_TONE[rec.status]}>{choiceLabel(rec.status)}</Badge>}</td>
                      <td>{shift(rec)}</td>
                      <td>{scope?.canEdit ? remark(rec, 'h-9 min-w-40') : rec.notes ?? '—'}</td>
                      <td>{correctionButton(rec, 'whitespace-nowrap text-xs font-medium text-brand-700 hover:underline')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shown.length === 0 && <EmptyState title="No employees found" description={only ? 'Nobody has this status on this day.' : 'Nobody in the places you look after matches.'} />}
            </Card>
            </div>
          )}
        </div>
      )}

      {tab === 'shifts' && <ShiftRequests />}

      {/* Tab 2: Corrections */}
      {tab === 'corrections' && (
        <Card className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Date</th>
                <th>Employee</th>
                <th>Requested Status</th>
                <th>Reason</th>
                <th>Status</th>
                {scope?.canApproveCorrections && <th>Review</th>}
              </tr>
            </thead>
            <tbody>
              {corrections.map((c) => (
                <tr key={c.id}>
                  <td>{c.workDate}</td>
                  <td>
                    <div className="font-medium">{c.employeeName}</div>
                    <div className="text-xs text-ink-500">
                      {c.employeeCode} · {c.departmentName ?? '—'}
                    </div>
                  </td>
                  <td>{c.requestedStatus ? choiceLabel(c.requestedStatus as AnyStatus) : '—'}</td>
                  <td className="text-xs">{c.reason}</td>
                  <td>
                    <Badge tone={c.status === 'approved' ? 'success' : c.status === 'rejected' ? 'danger' : 'warning'}>
                      {c.status}
                    </Badge>
                  </td>
                  {scope?.canApproveCorrections && (
                    <td>
                      {c.status === 'pending' ? (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            className="text-xs font-medium text-emerald-700 hover:underline"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await api.post(`/department-attendance/corrections/${c.id}/review`, { approve: true });
                                toast('Correction approved.', 'success');
                                await loadCorrections();
                              } catch (err) {
                                toast(errorMessage(err), 'error');
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="text-xs font-medium text-red-600 hover:underline"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await api.post(`/department-attendance/corrections/${c.id}/review`, { approve: false });
                                toast('Correction rejected.', 'info');
                                await loadCorrections();
                              } catch (err) {
                                toast(errorMessage(err), 'error');
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-500">{c.reviewedByName ?? 'Reviewed'}</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {corrections.length === 0 && <p className="p-5 text-sm text-ink-500">No attendance correction requests.</p>}
        </Card>
      )}

      {/* Tab 3: Date-wise History */}
      {tab === 'history' && (
        <div className="space-y-4">
          <Card className="card-pad flex flex-wrap items-end gap-3">
            <Field label="From">
              <input type="date" className="input" value={historyFrom} onChange={(e) => setHistoryFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input type="date" className="input" value={historyTo} onChange={(e) => setHistoryTo(e.target.value)} />
            </Field>
            <button type="button" className="btn-primary" onClick={() => void loadHistory()}>
              Load History
            </button>
          </Card>

          <Card className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Employee</th>
                  <th>Department / Section</th>
                  <th>Status</th>
                  <th>Remarks</th>
                  <th>Marked By</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td>{h.workDate}</td>
                    <td className="font-medium">
                      {h.fullName} <span className="text-xs text-ink-500">({h.employeeCode})</span>
                    </td>
                    <td className="text-xs">
                      {h.departmentName ?? '—'} / {h.sectionName ?? '—'}
                    </td>
                    <td>
                      <Badge tone={STATUS_TONE[h.status as AttStatus] ?? 'neutral'}>
                        {choiceLabel(h.status as AnyStatus)}
                      </Badge>
                    </td>
                    <td className="text-xs text-ink-600">{h.notes ?? '—'}</td>
                    <td className="text-xs text-ink-500">{h.markedByName ?? h.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {history.length === 0 && <p className="p-5 text-sm text-ink-500">No attendance history in this date range.</p>}
          </Card>
        </div>
      )}

      {/* Tab 4: Management Consolidated Summary */}
      {tab === 'management' && mgmtSummary && (
        <div className="space-y-4">
          <Card className="card-pad flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-ink-900">Consolidated Store & Department Attendance</h3>
              <p className="text-xs text-ink-500">Date: {mgmtSummary.date}</p>
            </div>
            <Badge tone="brand">Overall Attendance: {mgmtSummary.overall.attendancePercent}%</Badge>
          </Card>

          <Card className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Department</th>
                  <th>Total</th>
                  <th>Present</th>
                  <th>Absent</th>
                  <th>Half Day</th>
                  <th>Leave</th>
                  <th>Weekly Off</th>
                  <th>Not Marked</th>
                  <th>Attendance %</th>
                </tr>
              </thead>
              <tbody>
                {mgmtSummary.departments.map((d) => (
                  <tr key={`${d.locationName}-${d.departmentId}`}>
                    <td>{d.locationName ?? '—'}</td>
                    <td className="font-medium">{d.departmentName}</td>
                    <td>{d.total}</td>
                    <td className="text-emerald-700 font-medium">{d.present}</td>
                    <td className="text-red-700 font-medium">{d.absent}</td>
                    <td>{d.halfDay}</td>
                    <td>{d.onLeave}</td>
                    <td>{d.weeklyOff}</td>
                    <td>{d.notMarked}</td>
                    <td>
                      <Badge tone={d.attendancePercent >= 85 ? 'success' : d.attendancePercent >= 60 ? 'warning' : 'danger'}>
                        {d.attendancePercent}%
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      <ConfirmDialog open={bulkOpen} tone="brand" title={`Mark ${unmarked.length} people as Present?`} description="People who are already marked, on holiday or on their weekly off do not change." confirmLabel="Mark Present"
        onConfirm={() => { setBulkOpen(false); void mark(unmarked.map((rec) => ({ rec, status: 'present' as const, session: null, notes: rec.notes })), true); }} onClose={() => setBulkOpen(false)} />

      {/* Request Correction Modal */}
      <Modal
        open={Boolean(corrTarget)}
        onClose={() => setCorrTarget(null)}
        title={corrTarget ? `Request Correction: ${corrTarget.fullName} (${date})` : ''}
      >
        <form onSubmit={handleRequestCorrection} className="space-y-3">
          <Field label="Requested Status" required>
            <select className="input" value={corrStatus} onChange={(e) => setCorrStatus(e.target.value as AttStatus)} required>
              {CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              <option value="weekly_off">Weekly Off</option>
            </select>
          </Field>
          <Field label="Reason" required>
            <textarea
              className="input min-h-20"
              value={corrReason}
              onChange={(e) => setCorrReason(e.target.value)}
              placeholder="Explain why attendance needs correction..."
              minLength={3}
              required
            />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setCorrTarget(null)}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={busy}>
              Submit Request
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
