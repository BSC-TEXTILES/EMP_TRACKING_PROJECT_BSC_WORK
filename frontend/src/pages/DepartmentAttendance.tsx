import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Badge, Card, Field, Modal, PageHeader, Skeleton, Tabs } from '../components/ui';

type AttStatus = 'present' | 'absent' | 'half_day' | 'weekly_off' | 'holiday' | 'leave';
type TabKey = 'register' | 'corrections' | 'history' | 'management';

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
  status: AttStatus | 'not_marked';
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
    locations: ScopeOption[];
    floors: ScopeOption[];
    departments: ScopeOption[];
    sections: ScopeOption[];
  };
  summary: {
    total: number;
    present: number;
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

const STATUS_LABELS: Record<AttStatus | 'not_marked', string> = {
  present: 'Present',
  absent: 'Absent',
  half_day: 'Half Day',
  weekly_off: 'Weekly Off',
  holiday: 'Holiday',
  leave: 'Leave',
  not_marked: 'Not Marked',
};

const STATUS_TONE: Record<AttStatus | 'not_marked', 'success' | 'danger' | 'warning' | 'brand' | 'neutral'> = {
  present: 'success',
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

  const [tab, setTab] = useState<TabKey>('register');
  const [date, setDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [search, setSearch] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [register, setRegister] = useState<RegisterResponse | null>(null);
  const [draftStatus, setDraftStatus] = useState<Record<number, AttStatus>>({});
  const [draftNotes, setDraftNotes] = useState<Record<number, string>>({});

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
      setRegister(res);
      setDraftStatus({});
      setDraftNotes({});
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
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

  useSocketEvent('mall:updated', () => {
    if (Object.keys(draftStatus).length === 0) void loadRegister();
  });

  const pendingChangesCount = useMemo(
    () => new Set([...Object.keys(draftStatus), ...Object.keys(draftNotes)]).size,
    [draftStatus, draftNotes],
  );

  const handleSaveDraft = async () => {
    if (!register) return;
    const changedIds = Array.from(new Set([...Object.keys(draftStatus).map(Number), ...Object.keys(draftNotes).map(Number)]));
    if (changedIds.length === 0) return;

    const entries = changedIds
      .map((empId) => {
        const rec = register.records.find((r) => r.employeeId === empId);
        if (!rec) return null;
        const status = draftStatus[empId] ?? (rec.status === 'not_marked' ? 'present' : rec.status);
        const notes = draftNotes[empId] !== undefined ? draftNotes[empId] : rec.notes;
        return { employeeId: empId, status, notes: notes || null };
      })
      .filter((x): x is { employeeId: number; status: AttStatus; notes: string | null } => x !== null);

    setBusy(true);
    try {
      await api.post('/department-attendance/mark', { date, entries });
      toast(`Saved attendance for ${entries.length} employee(s).`, 'success');
      await loadRegister();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkPresent = async () => {
    if (!register) return;
    const unmarked = register.records.filter((r) => r.status === 'not_marked');
    if (unmarked.length === 0) {
      toast('All employees in this scope already have attendance marked.', 'info');
      return;
    }
    setBusy(true);
    try {
      await api.post('/department-attendance/mark', {
        date,
        isBulk: true,
        entries: unmarked.map((r) => ({ employeeId: r.employeeId, status: 'present' as AttStatus, notes: r.notes })),
      });
      toast(`Marked ${unmarked.length} unmarked employee(s) as Present.`, 'success');
      await loadRegister();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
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
    { value: 'corrections', label: 'Corrections', count: corrections.filter((c) => c.status === 'pending').length || undefined },
    { value: 'history', label: 'Date-wise History' },
    ...(scope?.isStoreWide || scope?.isGlobalAdmin ? [{ value: 'management', label: 'Management Summary' }] : []),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Department-Wise Attendance"
        description="Mark daily attendance, review corrections, and monitor department-wise compliance within your authorized store scope."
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
        <Card className="card-pad bg-ink-50">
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

      {/* Summary Cards */}
      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-500">Total</div>
            <div className="text-lg font-bold text-ink-900">{summary.total}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-emerald-700">Present</div>
            <div className="text-lg font-bold text-emerald-700">{summary.present}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-red-700">Absent</div>
            <div className="text-lg font-bold text-red-700">{summary.absent}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-amber-700">Half Day</div>
            <div className="text-lg font-bold text-amber-700">{summary.halfDay}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-brand-700">On Leave</div>
            <div className="text-lg font-bold text-brand-700">{summary.onLeave}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-600">Weekly Off</div>
            <div className="text-lg font-bold text-ink-800">{summary.weeklyOff}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-brand-700">Holiday</div>
            <div className="text-lg font-bold text-brand-700">{summary.holiday}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-500">Not Marked</div>
            <div className="text-lg font-bold text-ink-700">{summary.notMarked}</div>
          </Card>
        </div>
      )}

      <Tabs tabs={tabs} value={tab} onChange={(v) => setTab(v as TabKey)} />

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
                <button type="button" className="btn-secondary" disabled={busy || loading} onClick={() => void handleBulkPresent()}>
                  Bulk Mark Unmarked Present
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || pendingChangesCount === 0}
                  onClick={() => void handleSaveDraft()}
                >
                  Save Changes {pendingChangesCount > 0 ? `(${pendingChangesCount})` : ''}
                </button>
                <button type="button" className="btn-secondary" disabled={busy || loading} onClick={() => void handleSubmitRegister()}>
                  Submit Attendance
                </button>
              </div>
            )}
          </Card>

          {loading ? (
            <Card className="card-pad">
              <Skeleton className="h-32 w-full" />
            </Card>
          ) : (
            <Card className="overflow-x-auto">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Employee</th>
                    <th>Department / Section</th>
                    <th>Status</th>
                    <th>Remarks (Absent / Notes)</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(register?.records ?? []).map((rec) => {
                    const effectiveStatus: AttStatus | 'not_marked' = (draftStatus[rec.employeeId] as AttStatus | undefined) ?? rec.status;
                    const effectiveNotes = draftNotes[rec.employeeId] !== undefined ? draftNotes[rec.employeeId] : (rec.notes ?? '');
                    return (
                      <tr key={rec.employeeId}>
                        <td>{rec.sl}</td>
                        <td className="font-medium">
                          {rec.fullName}
                          <div className="text-xs text-ink-500">
                            {rec.employeeCode} · {rec.designationTitle ?? 'Staff'}
                          </div>
                        </td>
                        <td className="text-xs">
                          <div>{rec.departmentName ?? '—'}</div>
                          <div className="text-ink-500">{rec.sectionName ?? rec.floorName ?? '—'}</div>
                        </td>
                        <td>
                          {scope?.canEdit ? (
                            <select
                              className="input py-1 text-xs"
                              value={effectiveStatus === 'not_marked' ? '' : effectiveStatus}
                              onChange={(e) => {
                                const val = e.target.value as AttStatus;
                                if (!val) return;
                                setDraftStatus((p) => ({ ...p, [rec.employeeId]: val }));
                              }}
                            >
                              <option value="" disabled>
                                Not Marked
                              </option>
                              <option value="present">Present</option>
                              <option value="absent">Absent</option>
                              <option value="half_day">Half Day</option>
                              <option value="weekly_off">Weekly Off</option>
                              <option value="holiday">Holiday</option>
                              <option value="leave">Leave</option>
                            </select>
                          ) : (
                            <Badge tone={STATUS_TONE[rec.status]}>{STATUS_LABELS[rec.status]}</Badge>
                          )}
                        </td>
                        <td>
                          {scope?.canEdit ? (
                            <input
                              type="text"
                              className="input py-1 text-xs"
                              placeholder={effectiveStatus === 'absent' ? 'Absent remark...' : 'Optional remark...'}
                              value={effectiveNotes}
                              onChange={(e) => setDraftNotes((p) => ({ ...p, [rec.employeeId]: e.target.value }))}
                            />
                          ) : (
                            <span className="text-xs text-ink-600">{rec.notes ?? '—'}</span>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="text-xs text-brand-700 hover:underline"
                            onClick={() => {
                              setCorrTarget(rec);
                              setCorrStatus(rec.status === 'not_marked' ? 'present' : rec.status);
                            }}
                          >
                            Request Correction
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {(register?.records.length ?? 0) === 0 && (
                <p className="p-5 text-sm text-ink-500">No employees found in your authorized scope.</p>
              )}
            </Card>
          )}
        </div>
      )}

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
                  <td>{c.requestedStatus ? STATUS_LABELS[c.requestedStatus as AttStatus] ?? c.requestedStatus : '—'}</td>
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
                        {STATUS_LABELS[h.status as AttStatus] ?? h.status}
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

      {/* Request Correction Modal */}
      <Modal
        open={Boolean(corrTarget)}
        onClose={() => setCorrTarget(null)}
        title={corrTarget ? `Request Correction: ${corrTarget.fullName} (${date})` : ''}
      >
        <form onSubmit={handleRequestCorrection} className="space-y-3">
          <Field label="Requested Status" required>
            <select className="input" value={corrStatus} onChange={(e) => setCorrStatus(e.target.value as AttStatus)} required>
              <option value="present">Present</option>
              <option value="absent">Absent</option>
              <option value="half_day">Half Day</option>
              <option value="weekly_off">Weekly Off</option>
              <option value="holiday">Holiday</option>
              <option value="leave">Leave</option>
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
