import { useCallback, useEffect, useState } from 'react';
import { api, downloadFile, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Skeleton } from '../components/ui';

interface DepartmentRow {
  departmentId: number;
  departmentName: string;
  locationId: number;
  locationName: string;
  locationCode: string;
  totalStaff: number;
  present: number;
  absent: number;
  notMarked: number;
  hasStockEntry: boolean;
  inward: number;
  cartonsOpened: number;
  hasSopSubmissions: boolean;
  sopPercent: number;
  tasksPending: number;
  openIssues: number;
  criticalIssues: number;
  pendingQueries: number;
  eodId: number | null;
  eodNo: string | null;
  eodStatus: string;
  supervisorName: string | null;
  submittedAt: string | null;
}

interface DashboardPayload {
  date: string;
  authorizedLocations: Array<{ id: number; name: string; code: string }>;
  storeSummary: {
    totalDepartments: number;
    totalSections: number;
    totalAssignedEmployees: number;
    totalPresent: number;
    totalAbsent: number;
    totalLeave: number;
    totalStockInward: number;
    totalCartonsReceived: number;
    totalCartonsOpened: number;
    totalOutwardStock: number;
    totalDamagedStock: number;
    averageSopCompletion: number;
    totalTasks: number;
    pendingTasks: number;
    overdueTasks: number;
    totalOpenIssues: number;
    totalUnresolvedQueries: number;
  };
  departments: DepartmentRow[];
  missingReports: {
    notSubmitted: DepartmentRow[];
    incompleteAttendance: DepartmentRow[];
    pendingSops: DepartmentRow[];
    missingStock: DepartmentRow[];
    criticalIssues: DepartmentRow[];
  };
  storeComparison: Array<{
    locationId: number;
    locationName: string;
    locationCode: string;
    totalDepartments: number;
    submittedCount: number;
    totalStaff: number;
    present: number;
    inward: number;
    openIssues: number;
  }>;
}

interface DrilldownPayload {
  eod: {
    id: number;
    eodNo: string;
    businessDate: string;
    status: string;
    supervisorName: string;
    supervisorRemarks: string | null;
  } | null;
  revisions: Array<{
    id: number;
    revisionNo: number;
    action: string;
    actorName: string;
    reason: string | null;
    createdAt: string;
  }>;
}

export default function ConsolidatedEodDashboard() {
  useDocumentTitle('Consolidated Store EOD');
  const { toast } = useToast();

  const [date, setDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<DashboardPayload | null>(null);

  const [drillTarget, setDrillTarget] = useState<DepartmentRow | null>(null);
  const [drillData, setDrillData] = useState<DrilldownPayload | null>(null);
  const [reviewNote, setReviewNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ date });
      if (locationId) qs.set('locationId', locationId);
      const res = await api.get<DashboardPayload>(`/consolidated-eod/dashboard?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [date, locationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDrilldown = async (row: DepartmentRow) => {
    setDrillTarget(row);
    setDrillData(null);
    setReviewNote('');
    try {
      const res = await api.get<DrilldownPayload>(`/consolidated-eod/department/${row.departmentId}?date=${date}`);
      setDrillData(res);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const downloadPdf = async (url: string, filename: string) => {
    try {
      await downloadFile(url.replace(/^\/api/, ''), filename);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const handleReview = async (eodId: number, status: 'approved' | 'rejected' | 'revision_requested') => {
    setBusy(true);
    try {
      await api.post(`/department-eod/${eodId}/review`, {
        status,
        note: reviewNote || null,
      });
      toast(`EOD ${status.replace('_', ' ')}.`, 'success');
      setDrillTarget(null);
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const s = data?.storeSummary;
  const m = data?.missingReports;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Consolidated Store EOD Dashboard"
        description="Executive & Store Manager view consolidating actual Attendance, Stock, SOP, Task, Issue, Query, and EOD submissions."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Business Date" />
            <select className="input w-44" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All Authorized Stores</option>
              {(data?.authorizedLocations ?? []).map((l) => (
                <option key={l.id} value={l.id}>{l.name} ({l.code})</option>
              ))}
            </select>
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                void downloadPdf(
                  `/api/consolidated-eod/pdf?date=${date}${locationId ? `&locationId=${locationId}` : ''}`,
                  `bsc-consolidated-eod-${date}.pdf`,
                )
              }
            >
              Consolidated PDF
            </button>
          </div>
        }
      />

      {error && (
        <div role="alert">
          <Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>
        </div>
      )}

      {loading ? (
        <Card className="card-pad"><Skeleton className="h-36 w-full" /></Card>
      ) : data && s && m ? (
        <>
          {/* Store Summary KPIs */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            <Card className="card-pad text-center"><div className="text-xs text-ink-500">Depts / Sections</div><div className="text-lg font-bold">{s.totalDepartments} / {s.totalSections}</div></Card>
            <Card className="card-pad text-center"><div className="text-xs text-ink-500">Assigned Staff</div><div className="text-lg font-bold">{s.totalAssignedEmployees}</div></Card>
            <Card className="card-pad text-center"><div className="text-xs text-emerald-700">Present / Absent / Leave</div><div className="text-lg font-bold">{s.totalPresent} / {s.totalAbsent} / {s.totalLeave}</div></Card>
            <Card className="card-pad text-center"><div className="text-xs text-ink-600">Inward (Ctns Recv/Open)</div><div className="text-lg font-bold">{s.totalStockInward} ({s.totalCartonsReceived}/{s.totalCartonsOpened})</div></Card>
            <Card className="card-pad text-center"><div className="text-xs text-amber-700">Outward / Damaged</div><div className="text-lg font-bold">{s.totalOutwardStock} / {s.totalDamagedStock}</div></Card>
            <Card className="card-pad text-center"><div className="text-xs text-brand-700">Avg SOP %</div><div className="text-lg font-bold text-brand-700">{s.averageSopCompletion}%</div></Card>
            <Card className="card-pad text-center"><div className="text-xs text-ink-600">Tasks (Pend/Overdue)</div><div className="text-lg font-bold">{s.totalTasks} ({s.pendingTasks}/{s.overdueTasks})</div></Card>
            <Card className="card-pad text-center"><div className="text-xs text-red-700">Open Issues / Queries</div><div className="text-lg font-bold text-red-700">{s.totalOpenIssues} / {s.totalUnresolvedQueries}</div></Card>
          </div>

          {/* Missing Reports & Attention Highlights */}
          <Card className="card-pad space-y-2 border-amber-200 bg-amber-50/40">
            <h3 className="text-sm font-semibold text-ink-900">Missing Reports & Exceptions</h3>
            <div className="grid gap-2 text-xs sm:grid-cols-5">
              <div><span className="font-semibold">Not Submitted:</span> {m.notSubmitted.length} dept(s)</div>
              <div><span className="font-semibold">Incomplete Attendance:</span> {m.incompleteAttendance.length} dept(s)</div>
              <div><span className="font-semibold">Pending SOPs:</span> {m.pendingSops.length} dept(s)</div>
              <div><span className="font-semibold">Missing Stock:</span> {m.missingStock.length} dept(s)</div>
              <div className="text-red-700"><span className="font-semibold">Critical Issues:</span> {m.criticalIssues.length} dept(s)</div>
            </div>
          </Card>

          {/* Store Comparison */}
          {data.storeComparison.length > 1 && (
            <Card className="overflow-x-auto">
              <div className="border-b border-ink-100 p-3 text-sm font-semibold text-ink-900">Store Comparison</div>
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Store</th>
                    <th>EODs Submitted</th>
                    <th>Staff (Present)</th>
                    <th>Stock Inward</th>
                    <th>Open Issues</th>
                  </tr>
                </thead>
                <tbody>
                  {data.storeComparison.map((st) => (
                    <tr key={st.locationId}>
                      <td className="font-medium">{st.locationName} ({st.locationCode})</td>
                      <td>{st.submittedCount} / {st.totalDepartments}</td>
                      <td>{st.totalStaff} ({st.present})</td>
                      <td>{st.inward}</td>
                      <td>{st.openIssues}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {/* Consolidated Department-Wise Table */}
          <Card className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Department</th>
                  <th>Total Staff</th>
                  <th>Present</th>
                  <th>Absent</th>
                  <th>Inward</th>
                  <th>Cartons Opened</th>
                  <th>SOP %</th>
                  <th>Tasks Pending</th>
                  <th>Issues</th>
                  <th>EOD Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.departments.map((d) => (
                  <tr key={d.departmentId}>
                    <td>
                      <div className="font-medium">{d.departmentName}</div>
                      <div className="text-xs text-ink-500">{d.locationName}</div>
                    </td>
                    <td>{d.totalStaff}</td>
                    <td className="text-emerald-700">{d.present}</td>
                    <td className="text-red-700">{d.absent}</td>
                    <td>{d.hasStockEntry ? d.inward : <Badge tone="warning">Missing</Badge>}</td>
                    <td>{d.hasStockEntry ? d.cartonsOpened : '—'}</td>
                    <td>{d.hasSopSubmissions ? `${d.sopPercent}%` : <Badge tone="warning">None</Badge>}</td>
                    <td>{d.tasksPending}</td>
                    <td>
                      {d.openIssues}
                      {d.criticalIssues > 0 && <Badge tone="danger"> {d.criticalIssues} crit</Badge>}
                    </td>
                    <td>
                      <Badge
                        tone={
                          d.eodStatus === 'approved'
                            ? 'success'
                            : d.eodStatus === 'not_submitted' || d.eodStatus === 'rejected'
                              ? 'danger'
                              : d.eodStatus === 'submitted'
                                ? 'brand'
                                : 'warning'
                        }
                      >
                        {d.eodStatus.replace('_', ' ')}
                      </Badge>
                    </td>
                    <td className="text-xs">
                      <div className="flex gap-2">
                        <button type="button" className="text-brand-700 hover:underline" onClick={() => void openDrilldown(d)}>
                          Inspect
                        </button>
                        {d.eodId && (
                          <button
                            type="button"
                            className="text-ink-700 hover:underline"
                            onClick={() => void downloadPdf(`/api/department-eod/${d.eodId}/pdf`, `bsc-eod-${d.eodNo}.pdf`)}
                          >
                            PDF
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      ) : null}

      {/* Drilldown & Manager Action Modal */}
      <Modal open={Boolean(drillTarget)} onClose={() => setDrillTarget(null)} title={drillTarget ? `${drillTarget.locationName} — ${drillTarget.departmentName}` : ''}>
        {!drillData ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="space-y-4 text-xs">
            {drillData.eod ? (
              <>
                <div className="rounded bg-ink-50 p-3 space-y-1">
                  <div className="font-semibold text-ink-900">Report: {drillData.eod.eodNo} ({drillData.eod.status})</div>
                  <div>Supervisor: {drillData.eod.supervisorName}</div>
                  <div>Remarks: {drillData.eod.supervisorRemarks ?? '—'}</div>
                </div>
                <Field label="Manager Review Note / Remarks">
                  <textarea className="input min-h-16" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder="Optional approval note or mandatory rejection/correction reason..." />
                </Field>
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" className="btn-secondary" disabled={busy} onClick={() => void handleReview(drillData.eod!.id, 'revision_requested')}>
                    Request Corrections
                  </button>
                  <button type="button" className="btn-secondary text-red-700" disabled={busy} onClick={() => void handleReview(drillData.eod!.id, 'rejected')}>
                    Reject
                  </button>
                  <button type="button" className="btn-primary" disabled={busy} onClick={() => void handleReview(drillData.eod!.id, 'approved')}>
                    Approve
                  </button>
                </div>
              </>
            ) : (
              <p className="text-amber-700">No EOD report has been generated or submitted by this department for {date}.</p>
            )}
            {drillData.revisions.length > 0 && (
              <div className="space-y-1">
                <div className="font-semibold text-ink-900">Revision & Audit History</div>
                {drillData.revisions.map((r) => (
                  <div key={r.id} className="rounded border border-ink-200 p-2">
                    v{r.revisionNo} · {r.action} by {r.actorName} {r.reason ? `— ${r.reason}` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
