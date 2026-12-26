import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Skeleton, Tabs, StatCard } from '../components/ui';

type TabKey = 'issues' | 'queries' | 'eod';

interface IssueItem {
  id: number;
  issueNo: string;
  title: string;
  description: string;
  category: string;
  priority: string;
  status: string;
  locationName: string | null;
  departmentName: string | null;
  sectionName: string | null;
  reporterName: string;
  assignedToName: string | null;
  expectedResolutionDate: string | null;
  resolution: string | null;
  isCritical: boolean;
  isOverdue: boolean;
  isUnassigned: boolean;
  isReopened: boolean;
}

interface QueryItem {
  id: number;
  queryNo: string;
  locationName: string;
  departmentName: string | null;
  targetRole: string;
  subject: string;
  question: string;
  status: string;
  raisedByName: string;
  assignedToName: string | null;
  replyCount: number;
}

interface DashboardPayload {
  date: string;
  escalations: { critical: number; overdue: number; unassigned: number; reopened: number; openQueries: number };
  departmentSummary: Array<{ departmentName: string; openIssues: number; pendingQueries: number; criticalIssues: number }>;
  eod: {
    issuesUpdatedToday: IssueItem[];
    queriesUpdatedToday: QueryItem[];
    unresolvedIssues: IssueItem[];
    unresolvedQueries: QueryItem[];
  };
}

interface QueryDetailPayload {
  query: { id: number; queryNo: string; subject: string; question: string; status: string; targetRole: string; raisedByName: string };
  replies: Array<{ id: number; authorName: string; message: string; attachmentUrl: string | null; createdAt: string }>;
}

interface OrgOption { id: number; name: string; locationId?: number | null; departmentId?: number | null }
interface EmpOption { id: number; fullName: string; employeeCode: string }

export default function DepartmentIssues() {
  useDocumentTitle('Department Issues & Queries');
  const { toast } = useToast();

  const { user } = useAuth();
  const [params] = useSearchParams();
  // Heads raise for their own unit when they do not choose a department; the server fills it in.
  const isHead = Boolean(user?.isSectionHead) && (user?.roleLevel ?? 0) < 40;
  const noDepartment = isHead ? 'My department' : 'Whole store';

  // A notification or My Section can open a tab directly. Otherwise queries waiting for an answer open first.
  const wanted = params.get('tab') ?? (params.get('raise') === 'query' ? 'queries' : null);
  const [chosenTab, setTab] = useState<TabKey | null>(wanted === 'queries' || wanted === 'issues' || wanted === 'eod' ? wanted : null);
  const [date, setDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [issues, setIssues] = useState<IssueItem[]>([]);
  const [queries, setQueries] = useState<QueryItem[]>([]);
  const [dash, setDash] = useState<DashboardPayload | null>(null);

  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [sections, setSections] = useState<OrgOption[]>([]);
  const [employees, setEmployees] = useState<EmpOption[]>([]);

  const tab: TabKey = chosenTab ?? 'issues';

  const [raiseIssueOpen, setRaiseIssueOpen] = useState(() => params.get('raise') === 'issue');
  const [raiseQueryOpen, setRaiseQueryOpen] = useState(() => params.get('raise') === 'query');
  const [formLocId, setFormLocId] = useState('');
  const [formDeptId, setFormDeptId] = useState('');

  const [statusTarget, setStatusTarget] = useState<IssueItem | null>(null);
  const [nextStatus, setNextStatus] = useState('in_progress');
  const [resolutionText, setResolutionText] = useState('');

  const [queryModalId, setQueryModalId] = useState<number | null>(null);
  const [queryDetail, setQueryDetail] = useState<QueryDetailPayload | null>(null);
  const [replyText, setReplyText] = useState('');

  useEffect(() => {
    Promise.all([
      api.get<{ locations: OrgOption[] }>('/store-org/locations'),
      api.get<{ departments: OrgOption[] }>('/store-org/departments'),
      api.get<{ sections: OrgOption[] }>('/store-org/sections'),
      api.get<{ employees: EmpOption[] }>('/store-org/employees?status=active'),
    ])
      .then(([l, d, s, e]) => {
        setLocations(l.locations);
        setDepartments(d.departments);
        setSections(s.sections);
        setEmployees(e.employees);
        if (l.locations.length > 0) setFormLocId(String(l.locations[0].id));
      })
      .catch(() => {});
  }, []);

  const loadAll = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ date });
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);

      const [issRes, qRes, dashRes] = await Promise.all([
        api.get<{ issues: IssueItem[] }>(`/department-issues/issues?${qs.toString()}`),
        api.get<{ queries: QueryItem[] }>(`/department-issues/queries?${qs.toString()}`),
        api.get<DashboardPayload>(`/department-issues/dashboard?${qs.toString()}`),
      ]);
      setIssues(issRes.issues);
      setQueries(qRes.queries);
      setDash(dashRes);
      setTab((now) => now ?? (qRes.queries.some((q) => q.status === 'open') ? 'queries' : 'issues'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [date, locationId, departmentId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);
  // Something another person raised, answered or updated appears without a refresh.
  useSocketEvent('department-issues:updated', () => { void loadAll(true); if (queryModalId !== null) void openQueryThread(queryModalId, true); });

  const openQueryThread = async (id: number, quiet = false) => {
    setQueryModalId(id);
    if (!quiet) setQueryDetail(null);
    try {
      const res = await api.get<QueryDetailPayload>(`/department-issues/queries/${id}`);
      setQueryDetail(res);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const esc = dash?.escalations;

  return (
    <div className="touch space-y-5">
      <PageHeader
        title="Department Issues & Queries"
        description="Issues and queries raised by the departments of your stores, who must answer them, and what is still open at the end of the day."
        actions={
          <>
            <button type="button" className="btn-secondary" onClick={() => setRaiseQueryOpen(true)}>
              + Raise Query
            </button>
            <button type="button" className="btn-primary" onClick={() => setRaiseIssueOpen(true)}>
              + Raise Issue
            </button>
          </>
        }
      />

      {error && (
        <div role="alert">
          <Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>
        </div>
      )}

      {/* Escalation Highlights */}
      {esc && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <StatCard label="Open Queries" value={esc.openQueries} hint="Waiting for an answer" tone="brand" active={tab === 'queries'} onClick={() => setTab('queries')} />
          <StatCard label="Critical Issues" value={esc.critical} tone="danger" />
          <StatCard label="Overdue Issues" value={esc.overdue} tone="warning" />
          <StatCard label="Unassigned" value={esc.unassigned} />
          <StatCard label="Reopened" value={esc.reopened} />
        </div>
      )}

      {/* Filters */}
      <Card className="card-pad flex flex-wrap items-end gap-3">
        {tab === 'eod' && <input type="date" className="input" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Business Date" />}
        <select aria-label="Store" className="input" value={locationId} onChange={(e) => { setLocationId(e.target.value); setDepartmentId(''); }}>
          <option value="">All Stores</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </select>
        <select aria-label="Department" className="input" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
          <option value="">All Departments</option>
          {departments.filter((d) => !locationId || !d.locationId || String(d.locationId) === locationId).map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </Card>

      <Tabs
        tabs={[
          { value: 'issues', label: 'Department Issues', count: issues.length },
          { value: 'queries', label: 'Queries & Q&A', count: queries.length },
          { value: 'eod', label: 'Management & EOD View' },
        ]}
        value={tab}
        onChange={(v) => setTab(v as TabKey)}
      />

      {loading ? (
        <Card className="card-pad"><Skeleton className="h-28 w-full" /></Card>
      ) : (
        <>
          {tab === 'issues' && (
            <Card className="overflow-x-auto">
              <ul className="divide-y divide-ink-100 sm:hidden">
                {issues.map((iss) => (
                  <li key={iss.id} className="space-y-2 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 break-words text-sm font-medium text-ink-900">{iss.title}</p>
                      <Badge tone={iss.status === 'resolved' || iss.status === 'closed' ? 'success' : 'warning'}>{iss.status.replace('_', ' ')}</Badge>
                    </div>
                    <p className="text-xs text-ink-600">{iss.departmentName ?? 'Whole store'}, {iss.locationName ?? '—'} · by {iss.reporterName}</p>
                    <p className="text-xs text-ink-600">{iss.category} · {iss.priority} · {iss.assignedToName ?? 'Unassigned'}{iss.isOverdue ? ' · overdue' : ''}</p>
                    <button type="button" className="btn-secondary w-full" onClick={() => { setStatusTarget(iss); setNextStatus(iss.status); setResolutionText(iss.resolution ?? ''); }}>Update</button>
                  </li>
                ))}
              </ul>
              <table className="table-base hidden sm:table">
                <thead>
                  <tr>
                    <th>Issue</th>
                    <th>Category / Scope</th>
                    <th>Priority & Escalations</th>
                    <th>Assigned To</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {issues.map((iss) => (
                    <tr key={iss.id}>
                      <td>
                        <div className="font-medium text-ink-900">{iss.title}</div>
                        <div className="text-xs text-ink-500">{iss.issueNo} · By {iss.reporterName}</div>
                      </td>
                      <td className="text-xs">
                        <div>{iss.category}</div>
                        <div className="text-ink-500">{iss.locationName ?? '—'} · {iss.departmentName ?? 'Whole store'}{iss.sectionName ? ` · ${iss.sectionName}` : ''}</div>
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          <Badge tone={iss.priority === 'critical' || iss.priority === 'high' ? 'danger' : 'neutral'}>{iss.priority}</Badge>
                          {iss.isOverdue && <Badge tone="danger">Overdue</Badge>}
                          {iss.isUnassigned && <Badge tone="warning">Unassigned</Badge>}
                          {iss.isReopened && <Badge tone="brand">Reopened</Badge>}
                        </div>
                      </td>
                      <td className="text-xs">{iss.assignedToName ?? 'Unassigned'}</td>
                      <td>
                        <Badge tone={iss.status === 'resolved' || iss.status === 'closed' ? 'success' : 'warning'}>
                          {iss.status.replace('_', ' ')}
                        </Badge>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn-secondary text-xs"
                          onClick={() => {
                            setStatusTarget(iss);
                            setNextStatus(iss.status);
                            setResolutionText(iss.resolution ?? '');
                          }}
                        >
                          Update
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {issues.length === 0 && <p className="p-5 text-sm text-ink-500">No issues found.</p>}
            </Card>
          )}

          {tab === 'queries' && (
            <Card className="overflow-x-auto">
              <ul className="divide-y divide-ink-100 sm:hidden">
                {queries.map((q) => (
                  <li key={q.id} className="space-y-2 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 break-words text-sm font-medium text-ink-900">{q.subject}</p>
                      <Badge tone={q.status === 'closed' ? 'neutral' : q.status === 'answered' ? 'success' : 'warning'}>{q.status}</Badge>
                    </div>
                    <p className="text-xs text-ink-600">{q.departmentName ?? 'Whole store'}, {q.locationName} · by {q.raisedByName}</p>
                    <p className="text-xs text-ink-600">Asked: {q.assignedToName ?? q.targetRole.replace(/_/g, ' ')}</p>
                    <button type="button" className="btn-secondary w-full" onClick={() => void openQueryThread(q.id)}>View & reply{q.replyCount > 0 ? ` (${q.replyCount})` : ''}</button>
                  </li>
                ))}
              </ul>
              <table className="table-base hidden sm:table">
                <thead>
                  <tr>
                    <th>Query</th>
                    <th>Asked to</th>
                    <th>Store / Dept</th>
                    <th>Replies</th>
                    <th>Status</th>
                    <th>Open</th>
                  </tr>
                </thead>
                <tbody>
                  {queries.map((q) => (
                    <tr key={q.id}>
                      <td>
                        <div className="font-medium text-ink-900">{q.subject}</div>
                        <div className="text-xs text-ink-500">{q.queryNo} · By {q.raisedByName}</div>
                      </td>
                      <td className="text-xs"><div>{q.assignedToName ?? 'Nobody yet'}</div><div className="text-ink-500">{q.targetRole.replace(/_/g, ' ')}</div></td>
                      <td className="text-xs"><div className="font-medium text-ink-900">{q.departmentName ?? 'Whole store'}</div><div className="text-ink-500">{q.locationName}</div></td>
                      <td>{q.replyCount}</td>
                      <td>
                        <Badge tone={q.status === 'closed' ? 'neutral' : q.status === 'answered' ? 'success' : 'warning'}>{q.status}</Badge>
                      </td>
                      <td>
                        <button type="button" className="btn-secondary text-xs" onClick={() => void openQueryThread(q.id)}>
                          View & Reply
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {queries.length === 0 && <p className="p-5 text-sm text-ink-500">No queries found.</p>}
            </Card>
          )}

          {tab === 'eod' && dash && (
            <div className="space-y-4">
              <Card className="overflow-x-auto">
                <div className="border-b border-ink-100 p-4 font-semibold text-sm text-ink-900">Department-Wise Open Issues & Pending Queries</div>
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Department</th>
                      <th>Open Issues</th>
                      <th>Critical Issues</th>
                      <th>Pending Queries</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dash.departmentSummary.map((d, i) => (
                      <tr key={i}>
                        <td className="font-medium">{d.departmentName}</td>
                        <td>{d.openIssues}</td>
                        <td className="text-red-700 font-medium">{d.criticalIssues}</td>
                        <td>{d.pendingQueries}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>

              <div className="grid gap-4 md:grid-cols-2">
                <Card className="card-pad space-y-2">
                  <h4 className="text-sm font-semibold text-ink-900">EOD Updates ({dash.date})</h4>
                  <p className="text-xs text-ink-600">Issues raised/updated today: {dash.eod.issuesUpdatedToday.length}</p>
                  <p className="text-xs text-ink-600">Queries raised/updated today: {dash.eod.queriesUpdatedToday.length}</p>
                </Card>
                <Card className="card-pad space-y-2 border-amber-200">
                  <h4 className="text-sm font-semibold text-amber-800">Unresolved Items (Carry-Over)</h4>
                  <p className="text-xs text-ink-700">Unresolved Issues: {dash.eod.unresolvedIssues.length}</p>
                  <p className="text-xs text-ink-700">Unresolved Queries: {dash.eod.unresolvedQueries.length}</p>
                </Card>
              </div>
            </div>
          )}
        </>
      )}

      {/* Raise Issue Modal */}
      <Modal open={raiseIssueOpen} onClose={() => setRaiseIssueOpen(false)} title="Raise Department Issue">
        <form
          className="touch space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            setBusy(true);
            try {
              await api.post('/department-issues/issues', {
                title: String(fd.get('title')),
                description: String(fd.get('description')),
                category: String(fd.get('category')),
                locationId: Number(formLocId),
                departmentId: formDeptId ? Number(formDeptId) : null,
                sectionId: fd.get('sectionId') ? Number(fd.get('sectionId')) : null,
                priority: String(fd.get('priority')),
                assignedTo: fd.get('assignedTo') ? Number(fd.get('assignedTo')) : null,
                expectedResolutionDate: String(fd.get('expectedResolutionDate') || '') || null,
                attachmentUrl: String(fd.get('attachmentUrl') || '') || null,
              });
              toast('Issue raised.', 'success');
              setRaiseIssueOpen(false);
              setTab('issues');
              await loadAll();
            } catch (err) {
              toast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Category" required>
              <select name="category" className="input" defaultValue="Operations">
                {['Stock', 'Employee', 'Maintenance', 'Customer', 'Billing', 'Infrastructure', 'Operations', 'Safety', 'Other'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field label="Priority" required>
              <select name="priority" className="input" defaultValue="medium">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </Field>
            <Field label="Store Location" required>
              <select className="input" value={formLocId} onChange={(e) => { setFormLocId(e.target.value); setFormDeptId(''); }} required>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
            <Field label="Department">
              <select className="input" value={formDeptId} onChange={(e) => setFormDeptId(e.target.value)}>
                <option value="">{noDepartment}</option>
                {departments.filter((d) => !formLocId || !d.locationId || String(d.locationId) === formLocId).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Section">
              <select name="sectionId" className="input" defaultValue="">
                <option value="">Optional</option>
                {sections.filter((s) => !formDeptId || String(s.departmentId) === formDeptId).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Assign To">
              <select name="assignedTo" className="input" defaultValue="">
                <option value="">Unassigned</option>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.fullName}</option>)}
              </select>
            </Field>
            <Field label="Expected Resolution Date">
              <input name="expectedResolutionDate" type="date" className="input" defaultValue={todayDateString()} />
            </Field>
            <Field label="Photo / Document URL">
              <input name="attachmentUrl" className="input" placeholder="https://..." />
            </Field>
          </div>
          <Field label="Issue Title" required>
            <input name="title" className="input" required minLength={2} />
          </Field>
          <Field label="Description" required>
            <textarea name="description" className="input min-h-16" required minLength={2} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setRaiseIssueOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>Submit Issue</button>
          </div>
        </form>
      </Modal>

      {/* Raise Query Modal */}
      <Modal open={raiseQueryOpen} onClose={() => setRaiseQueryOpen(false)} title="Raise Query to Supervisor / Manager">
        <form
          className="touch space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            setBusy(true);
            try {
              await api.post('/department-issues/queries', {
                locationId: Number(formLocId),
                departmentId: formDeptId ? Number(formDeptId) : null,
                sectionId: fd.get('sectionId') ? Number(fd.get('sectionId')) : null,
                targetRole: String(fd.get('targetRole')),
                subject: String(fd.get('subject')),
                question: String(fd.get('question')),
                attachmentUrl: String(fd.get('attachmentUrl') || '') || null,
              });
              toast('Query submitted.', 'success');
              setRaiseQueryOpen(false);
              setTab('queries');
              await loadAll();
            } catch (err) {
              toast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Store Location" required>
              <select className="input" value={formLocId} onChange={(e) => { setFormLocId(e.target.value); setFormDeptId(''); }} required>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
            <Field label="Department">
              <select className="input" value={formDeptId} onChange={(e) => setFormDeptId(e.target.value)}>
                <option value="">{noDepartment}</option>
                {departments.filter((d) => !formLocId || !d.locationId || String(d.locationId) === formLocId).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            {formDeptId && sections.some((s) => String(s.departmentId) === formDeptId) && (
              <Field label="Section">
                <select name="sectionId" className="input" defaultValue="">
                  <option value="">Whole department</option>
                  {sections.filter((s) => String(s.departmentId) === formDeptId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
            )}
            <Field label="Ask Role" required>
              <select name="targetRole" className="input" defaultValue={isHead ? 'store_manager' : 'department_head'}>
                <option value="section_supervisor">Section Supervisor</option>
                <option value="department_head">Department Head</option>
                <option value="floor_operations_manager">Floor Operations Manager</option>
                <option value="assistant_store_manager">Assistant Store Manager</option>
                <option value="store_manager">Store Manager</option>
              </select>
            </Field>
          </div>
          <Field label="Subject" required>
            <input name="subject" className="input" required minLength={2} />
          </Field>
          <Field label="Question" required>
            <textarea name="question" className="input min-h-20" required minLength={2} />
          </Field>
          <Field label="Attachment URL (optional)">
            <input name="attachmentUrl" className="input" placeholder="https://..." />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setRaiseQueryOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>Send Query</button>
          </div>
        </form>
      </Modal>

      {/* Update Issue Status Modal */}
      <Modal open={Boolean(statusTarget)} onClose={() => setStatusTarget(null)} title={statusTarget ? `Update ${statusTarget.issueNo}` : ''}>
        <form
          className="touch space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!statusTarget) return;
            setBusy(true);
            try {
              await api.patch(`/department-issues/issues/${statusTarget.id}/status`, {
                status: nextStatus,
                resolution: resolutionText || null,
              });
              toast('Issue updated.', 'success');
              setStatusTarget(null);
              await loadAll();
            } catch (err) {
              toast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Status" required>
            <select className="input" value={nextStatus} onChange={(e) => setNextStatus(e.target.value)}>
              <option value="open">Open</option>
              <option value="acknowledged">Acknowledged</option>
              <option value="in_progress">In Progress</option>
              <option value="resolved">Resolved</option>
              <option value="closed">Closed</option>
              <option value="reopened">Reopened</option>
            </select>
          </Field>
          <Field label="Resolution / Notes">
            <textarea className="input min-h-16" value={resolutionText} onChange={(e) => setResolutionText(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setStatusTarget(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>Save</button>
          </div>
        </form>
      </Modal>

      {/* Query Conversation Modal */}
      <Modal open={queryModalId !== null} onClose={() => setQueryModalId(null)} title={queryDetail?.query.subject ?? 'Query Conversation'}>
        {!queryDetail ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="touch space-y-3 text-sm">
            <div className="rounded bg-ink-50 p-3">
              <div className="font-semibold text-ink-900">{queryDetail.query.raisedByName}</div>
              <p className="mt-1 text-ink-700">{queryDetail.query.question}</p>
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {queryDetail.replies.map((r) => (
                <div key={r.id} className="rounded border border-ink-200 p-2">
                  <div className="font-medium text-ink-900">{r.authorName}</div>
                  <p className="text-ink-700">{r.message}</p>
                </div>
              ))}
            </div>
            <form
              className="space-y-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!replyText.trim()) return;
                setBusy(true);
                try {
                  await api.post(`/department-issues/queries/${queryDetail.query.id}/reply`, { message: replyText });
                  setReplyText('');
                  await openQueryThread(queryDetail.query.id);
                  await loadAll();
                } catch (err) {
                  toast(errorMessage(err), 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              <textarea className="input min-h-16" value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder="Write a reply..." required />
              <div className="flex justify-end gap-2">
                <button type="submit" className="btn-primary" disabled={busy}>Send Reply</button>
              </div>
            </form>
          </div>
        )}
      </Modal>
    </div>
  );
}
