import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, PageHeader, Skeleton, Tabs } from '../components/ui';

type TabKey = 'generate' | 'history';

interface CollectedPayload {
  departmentInfo: {
    storeName: string;
    storeCode: string;
    businessDate: string;
    floorName: string;
    departmentName: string;
    sectionName: string;
    supervisorName: string;
  };
  attendance: {
    totalStaff: number;
    present: number;
    absent: number;
    halfDay: number;
    leave: number;
    weeklyOff: number;
    notMarked: number;
  };
  stock: {
    hasRecord: boolean;
    openingBalance: number | null;
    inwardQty: number | null;
    cartonsReceived: number | null;
    cartonsOpened: number | null;
    outwardQty: number | null;
    damagedQty: number | null;
    closingStock: number | null;
  };
  sop: {
    hasSubmissions: boolean;
    total: number;
    completed: number;
    notCompleted: number;
    notApplicable: number;
    pending: number;
    completionPercent: number;
  };
  tasks: {
    total: number;
    completed: number;
    pending: number;
    overdue: number;
    carriedForward: number;
  };
  issues: {
    total: number;
    newIssues: number;
    resolvedIssues: number;
    openIssues: number;
    criticalIssues: number;
  };
  queries: {
    newQueries: number;
    answeredQueries: number;
    pendingQueries: number;
  };
  validation: {
    isValid: boolean;
    warnings: string[];
  };
}

interface EodHistoryItem {
  id: number;
  eodNo: string;
  businessDate: string;
  locationName: string;
  departmentName: string;
  sectionName: string | null;
  supervisorName: string;
  status: string;
  isLocked: boolean;
  revisionNo: number;
  supervisorRemarks: string | null;
  submittedAt: string | null;
  reviewedByName: string | null;
}

interface OrgOption { id: number; name: string; locationId?: number | null; departmentId?: number | null }

export default function DepartmentEod() {
  useDocumentTitle('Department EOD Report');
  const { user, has } = useAuth();
  const { toast } = useToast();

  const canReview =
    user?.roleSlug === 'super_admin' ||
    has('reports.review') ||
    ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager'].includes(user?.roleSlug ?? '') ||
    (user?.roleLevel ?? 0) >= 45;

  // My Section links here with the head's own store, department and section already chosen.
  const [params] = useSearchParams();
  const preset = params.get('departmentId') && params.get('locationId') ? params : null;
  const [tab, setTab] = useState<TabKey>('generate');
  const [date, setDate] = useState(() => preset?.get('date') || todayDateString());
  const [locationId, setLocationId] = useState(() => preset?.get('locationId') ?? '');
  const [departmentId, setDepartmentId] = useState(() => preset?.get('departmentId') ?? '');
  const [sectionId, setSectionId] = useState(() => preset?.get('sectionId') ?? '');

  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [sections, setSections] = useState<OrgOption[]>([]);

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [collected, setCollected] = useState<CollectedPayload | null>(null);
  const [draftId, setDraftId] = useState<number | null>(null);
  const [remarks, setRemarks] = useState('');
  const [exceptionReason, setExceptionReason] = useState('');

  const [history, setHistory] = useState<EodHistoryItem[]>([]);
  const [histFrom, setHistFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 14);
    return d.toISOString().slice(0, 10);
  });
  const [histTo, setHistTo] = useState(() => todayDateString());
  const [histStatus, setHistStatus] = useState('');

  useEffect(() => {
    Promise.all([
      api.get<{ locations: OrgOption[] }>('/store-org/locations'),
      api.get<{ departments: OrgOption[] }>('/store-org/departments'),
      api.get<{ sections: OrgOption[] }>('/store-org/sections'),
    ])
      .then(([l, d, s]) => {
        setLocations(l.locations);
        setDepartments(d.departments);
        setSections(s.sections);
        if (l.locations.length > 0) {
          const lid = String(l.locations[0].id);
          if (preset) return;
          setLocationId(lid);
          const firstDept = d.departments.find((x) => !x.locationId || String(x.locationId) === lid);
          if (firstDept) setDepartmentId(String(firstDept.id));
        }
      })
      .catch(() => {});
  }, []);

  const handleCollectAndDraft = useCallback(async () => {
    if (!locationId || !departmentId) return;
    setLoading(true);
    try {
      const res = await api.post<{ id: number; eodNo: string; data: CollectedPayload }>('/department-eod/generate', {
        businessDate: date,
        locationId: Number(locationId),
        departmentId: Number(departmentId),
        sectionId: sectionId ? Number(sectionId) : null,
        supervisorRemarks: remarks || null,
      });
      setDraftId(res.id);
      setCollected(res.data);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setLoading(false);
    }
  }, [date, locationId, departmentId, sectionId, remarks, toast]);

  const loadHistory = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from: histFrom, to: histTo });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      if (histStatus) qs.set('status', histStatus);
      const res = await api.get<{ reports: EodHistoryItem[] }>(`/department-eod/history?${qs.toString()}`);
      setHistory(res.reports);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [histFrom, histTo, locationId, departmentId, histStatus, toast]);

  useEffect(() => {
    if (tab === 'history') void loadHistory();
  }, [tab, loadHistory]);

  const handleDownloadPdf = async (id: number) => {
    try {
      await downloadFile(`/department-eod/${id}/pdf`, `bsc-eod-report-${id}.pdf`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Automated Department EOD Report"
        description="Automatically aggregates Attendance, Stock, SOPs, Tasks, Issues, and Queries from saved records without duplicate entry."
        actions={
          <button type="button" className="btn-secondary print:hidden" onClick={() => window.print()}>
            Print View
          </button>
        }
      />

      <Tabs
        tabs={[
          { value: 'generate', label: 'Generate EOD Report' },
          { value: 'history', label: 'Report History', count: history.length || undefined },
        ]}
        value={tab}
        onChange={(v) => setTab(v as TabKey)}
      />

      {tab === 'generate' && (
        <div className="space-y-4">
          <Card className="card-pad grid items-end gap-3 sm:grid-cols-5">
            <Field label="Business Date" required>
              <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Store Location" required>
              <select className="input" value={locationId} onChange={(e) => { setLocationId(e.target.value); setDepartmentId(''); setSectionId(''); }}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
            <Field label="Department" required>
              <select className="input" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setSectionId(''); }}>
                <option value="" disabled>Select department</option>
                {departments.filter((d) => !locationId || !d.locationId || String(d.locationId) === locationId).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Section (optional)">
              <select className="input" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                <option value="">All sections</option>
                {sections.filter((s) => !departmentId || String(s.departmentId) === departmentId).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </Field>
            <button type="button" className="btn-primary" disabled={loading || !locationId || !departmentId} onClick={() => void handleCollectAndDraft()}>
              {loading ? 'Collecting…' : 'Generate EOD Report'}
            </button>
          </Card>

          {loading && <Card className="card-pad"><Skeleton className="h-32 w-full" /></Card>}

          {collected && (
            <div className="space-y-4">
              {!collected.validation.isValid && (
                <Card className="card-pad border-amber-300 bg-amber-50 text-xs text-amber-800 space-y-1">
                  <div className="font-semibold">EOD Validation Warnings</div>
                  <ul className="list-disc pl-4">
                    {collected.validation.warnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                </Card>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <Card className="card-pad space-y-1 text-xs">
                  <h4 className="text-sm font-semibold text-ink-900">A. Department Information</h4>
                  <div>Store: {collected.departmentInfo.storeName} ({collected.departmentInfo.storeCode})</div>
                  <div>Date: {collected.departmentInfo.businessDate} · Floor: {collected.departmentInfo.floorName}</div>
                  <div>Department: {collected.departmentInfo.departmentName} · Section: {collected.departmentInfo.sectionName}</div>
                  <div>Supervisor: {collected.departmentInfo.supervisorName}</div>
                </Card>

                <Card className="card-pad space-y-1 text-xs">
                  <h4 className="text-sm font-semibold text-ink-900">B. Staff Attendance</h4>
                  <div>Total Assigned: {collected.attendance.totalStaff}</div>
                  <div>Present: {collected.attendance.present} · Absent: {collected.attendance.absent} · Half Day: {collected.attendance.halfDay}</div>
                  <div>Leave: {collected.attendance.leave} · Weekly Off: {collected.attendance.weeklyOff} · Not Marked: {collected.attendance.notMarked}</div>
                </Card>

                <Card className="card-pad space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-ink-900">C. Stock Report</h4>
                    {!collected.stock.hasRecord && <Badge tone="warning">Not Submitted</Badge>}
                  </div>
                  {collected.stock.hasRecord ? (
                    <>
                      <div>Opening Balance: {collected.stock.openingBalance} · Inward: {collected.stock.inwardQty}</div>
                      <div>Cartons Received: {collected.stock.cartonsReceived} · Cartons Opened: {collected.stock.cartonsOpened}</div>
                      <div>Outward: {collected.stock.outwardQty} · Damaged: {collected.stock.damagedQty} · Closing: {collected.stock.closingStock}</div>
                    </>
                  ) : (
                    <p className="text-amber-700">No daily stock entry has been submitted for this date (kept distinct from 0).</p>
                  )}
                </Card>

                <Card className="card-pad space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-ink-900">D. SOP Report</h4>
                    {!collected.sop.hasSubmissions && <Badge tone="warning">No Submissions</Badge>}
                  </div>
                  <div>Total: {collected.sop.total} · Completed: {collected.sop.completed} · Pending: {collected.sop.pending}</div>
                  <div>Not Completed: {collected.sop.notCompleted} · N/A: {collected.sop.notApplicable} · Completion: {collected.sop.completionPercent}%</div>
                </Card>

                <Card className="card-pad space-y-1 text-xs">
                  <h4 className="text-sm font-semibold text-ink-900">E. Task Report</h4>
                  <div>Total: {collected.tasks.total} · Completed: {collected.tasks.completed} · Pending: {collected.tasks.pending}</div>
                  <div>Overdue: {collected.tasks.overdue} · Carried Forward: {collected.tasks.carriedForward}</div>
                </Card>

                <Card className="card-pad space-y-1 text-xs">
                  <h4 className="text-sm font-semibold text-ink-900">F & G. Issues & Queries</h4>
                  <div>Issues — Total: {collected.issues.total} · New: {collected.issues.newIssues} · Resolved: {collected.issues.resolvedIssues} · Open: {collected.issues.openIssues} · Critical: {collected.issues.criticalIssues}</div>
                  <div>Queries — New: {collected.queries.newQueries} · Answered: {collected.queries.answeredQueries} · Pending: {collected.queries.pendingQueries}</div>
                </Card>
              </div>

              <Card className="card-pad space-y-3">
                <Field label="H. Supervisor Remarks" required>
                  <textarea className="input min-h-20" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Enter final end-of-day remarks..." required />
                </Field>
                {!collected.validation.isValid && (
                  <Field label="Exception Reason (required if submitting with warnings)">
                    <input className="input" value={exceptionReason} onChange={(e) => setExceptionReason(e.target.value)} placeholder="Explain why incomplete items are being submitted..." />
                  </Field>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || !draftId || !remarks.trim()}
                    onClick={async () => {
                      if (!draftId) return;
                      setBusy(true);
                      try {
                        await api.post(`/department-eod/${draftId}/submit`, {
                          supervisorRemarks: remarks,
                          exceptionReason: exceptionReason || null,
                        });
                        toast('EOD Report submitted and locked.', 'success');
                        setTab('history');
                      } catch (err) {
                        toast(errorMessage(err), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Submit & Lock EOD Report
                  </button>
                </div>
              </Card>
            </div>
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="space-y-4">
          <Card className="card-pad flex flex-wrap items-end gap-3">
            <Field label="From">
              <input type="date" className="input" value={histFrom} onChange={(e) => setHistFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input type="date" className="input" value={histTo} onChange={(e) => setHistTo(e.target.value)} />
            </Field>
            <Field label="Status">
              <select className="input" value={histStatus} onChange={(e) => setHistStatus(e.target.value)}>
                <option value="">All Statuses</option>
                <option value="draft">Draft</option>
                <option value="submitted">Submitted</option>
                <option value="under_review">Under Review</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="revision_requested">Revision Requested</option>
              </select>
            </Field>
            <button type="button" className="btn-primary" onClick={() => void loadHistory()}>
              Filter
            </button>
          </Card>

          <Card className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Report No</th>
                  <th>Date</th>
                  <th>Store / Dept</th>
                  <th>Supervisor</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="font-mono text-xs">{h.eodNo} (v{h.revisionNo})</td>
                    <td>{h.businessDate}</td>
                    <td>
                      <div className="font-medium">{h.departmentName}</div>
                      <div className="text-xs text-ink-500">{h.locationName}</div>
                    </td>
                    <td>{h.supervisorName}</td>
                    <td>
                      <Badge
                        tone={
                          h.status === 'approved'
                            ? 'success'
                            : h.status === 'rejected'
                              ? 'danger'
                              : h.status === 'submitted' || h.status === 'under_review'
                                ? 'brand'
                                : 'warning'
                        }
                      >
                        {h.status.replace('_', ' ')}
                      </Badge>
                    </td>
                    <td className="text-xs">
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className="text-brand-700 hover:underline" onClick={() => void handleDownloadPdf(h.id)}>
                          PDF
                        </button>
                        {canReview && (h.status === 'submitted' || h.status === 'under_review') && (
                          <>
                            <button
                              type="button"
                              className="text-emerald-700 hover:underline"
                              onClick={async () => {
                                await api.post(`/department-eod/${h.id}/review`, { status: 'approved' });
                                toast('EOD approved.', 'success');
                                await loadHistory();
                              }}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              className="text-amber-700 hover:underline"
                              onClick={async () => {
                                await api.post(`/department-eod/${h.id}/review`, { status: 'revision_requested', note: 'Please update and resubmit' });
                                toast('Revision requested (unlocked).', 'info');
                                await loadHistory();
                              }}
                            >
                              Request Revision
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {history.length === 0 && <p className="p-5 text-sm text-ink-500">No EOD reports found.</p>}
          </Card>
        </div>
      )}
    </div>
  );
}
