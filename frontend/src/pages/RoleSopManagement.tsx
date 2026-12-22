import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Skeleton, Tabs } from '../components/ui';

type ExecStatus = 'pending' | 'completed' | 'not_completed' | 'not_applicable';
type TabKey = 'my-sops' | 'monitor' | 'templates';

interface MySopItem {
  templateId: number;
  submissionId: number | null;
  code: string;
  title: string;
  description: string | null;
  category: string;
  shift: string;
  timeSlot: string | null;
  deadlineTime: string | null;
  status: ExecStatus;
  isOverdue: boolean;
  remarks: string | null;
  photoEvidenceUrl: string | null;
  completedAt: string | null;
  correctiveAction: string | null;
  verificationStatus: string;
  verifiedByName: string | null;
  verificationNote: string | null;
}

interface DashboardResponse {
  date: string;
  summary: {
    totalAssigned: number;
    completed: number;
    pending: number;
    notCompleted: number;
    notApplicable: number;
    overdue: number;
    completionPercent: number;
  };
  sops: MySopItem[];
}

interface MonitorSubmission {
  id: number;
  sopDate: string;
  sopTitle: string;
  category: string;
  timeSlot: string | null;
  employeeName: string;
  employeeCode: string;
  locationName: string | null;
  departmentName: string | null;
  status: string;
  remarks: string | null;
  photoEvidenceUrl: string | null;
  correctiveAction: string | null;
  verificationStatus: string;
}

interface TemplateItem {
  id: number;
  code: string;
  title: string;
  category: string;
  locationName: string | null;
  floorName: string | null;
  departmentName: string | null;
  sectionName: string | null;
  roleName: string | null;
  shift: string;
  timeSlot: string | null;
  deadlineTime: string | null;
}

interface OrgOption {
  id: number;
  name: string;
}

export default function RoleSopManagement() {
  useDocumentTitle('Role-Wise SOP & Checklists');
  const { user, has } = useAuth();
  const { toast } = useToast();

  const canConfigure = has('sop.manage') || has('org.manage') || has('roles.manage') || user?.roleSlug === 'super_admin';
  const canMonitor =
    has('sop.verify') ||
    user?.roleSlug === 'super_admin' ||
    ['store_manager', 'assistant_store_manager', 'floor_operations_manager', 'general_manager'].includes(user?.roleSlug ?? '') ||
    (user?.roleLevel ?? 0) >= 45;

  const [tab, setTab] = useState<TabKey>('my-sops');
  const [date, setDate] = useState(() => todayDateString());
  const [shift, setShift] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [monitorRows, setMonitorRows] = useState<MonitorSubmission[]>([]);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);

  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [floors, setFloors] = useState<OrgOption[]>([]);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [sections, setSections] = useState<OrgOption[]>([]);
  const [roles, setRoles] = useState<OrgOption[]>([]);

  const [execTarget, setExecTarget] = useState<MySopItem | null>(null);
  const [execStatus, setExecStatus] = useState<ExecStatus>('completed');
  const [execRemarks, setExecRemarks] = useState('');
  const [execPhoto, setExecPhoto] = useState('');
  const [execAction, setExecAction] = useState('');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get<DashboardResponse>(`/role-sop/dashboard?date=${date}&shift=${shift}`);
      setDashboard(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [date, shift]);

  const loadMonitor = useCallback(async () => {
    try {
      const res = await api.get<{ submissions: MonitorSubmission[] }>(`/role-sop/monitor?date=${date}`);
      setMonitorRows(res.submissions);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [date, toast]);

  const loadTemplates = useCallback(async () => {
    try {
      const [tplRes, lRes, fRes, dRes, sRes, rRes] = await Promise.all([
        api.get<{ templates: TemplateItem[] }>('/role-sop/templates'),
        api.get<{ locations: OrgOption[] }>('/store-org/locations'),
        api.get<{ floors: OrgOption[] }>('/store-org/floors'),
        api.get<{ departments: OrgOption[] }>('/store-org/departments'),
        api.get<{ sections: OrgOption[] }>('/store-org/sections'),
        api.get<{ roles: OrgOption[] }>('/store-org/roles'),
      ]);
      setTemplates(tplRes.templates);
      setLocations(lRes.locations);
      setFloors(fRes.floors);
      setDepartments(dRes.departments);
      setSections(sRes.sections);
      setRoles(rRes.roles);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (tab === 'monitor' && canMonitor) void loadMonitor();
    if (tab === 'templates' && canConfigure) void loadTemplates();
  }, [tab, canMonitor, canConfigure, loadMonitor, loadTemplates]);

  const handleExecute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!execTarget) return;
    setBusy(true);
    try {
      await api.post('/role-sop/execute', {
        sopDate: date,
        templateId: execTarget.templateId,
        status: execStatus,
        remarks: execRemarks || null,
        photoEvidenceUrl: execPhoto || null,
        correctiveAction: execAction || null,
      });
      toast('SOP status updated.', 'success');
      setExecTarget(null);
      await loadDashboard();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const s = dashboard?.summary;

  const tabs = [
    { value: 'my-sops', label: 'My Assigned SOPs', count: s?.totalAssigned },
    ...(canMonitor ? [{ value: 'monitor', label: 'Manager Monitoring' }] : []),
    ...(canConfigure ? [{ value: 'templates', label: 'SOP Configuration' }] : []),
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Role-Wise SOP & Daily Checklists"
        description="Execute assigned daily SOP checklists, track deadlines, and monitor department compliance."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} aria-label="SOP Date" />
            <select className="input w-36" value={shift} onChange={(e) => setShift(e.target.value)}>
              <option value="all">All Shifts</option>
              <option value="morning">Morning</option>
              <option value="evening">Evening</option>
              <option value="night">Night</option>
            </select>
          </div>
        }
      />

      {error && (
        <div role="alert">
          <Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>
        </div>
      )}

      {/* SOP Dashboard KPI Cards */}
      {s && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-500">Total Assigned</div>
            <div className="text-xl font-bold text-ink-900">{s.totalAssigned}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-emerald-700">Completed</div>
            <div className="text-xl font-bold text-emerald-700">{s.completed}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-amber-700">Pending</div>
            <div className="text-xl font-bold text-amber-700">{s.pending + s.notCompleted}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-red-700">Overdue</div>
            <div className="text-xl font-bold text-red-700">{s.overdue}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-brand-700">Completion %</div>
            <div className="text-xl font-bold text-brand-700">{s.completionPercent}%</div>
          </Card>
        </div>
      )}

      <Tabs tabs={tabs} value={tab} onChange={(v) => setTab(v as TabKey)} />

      {/* Tab 1: My Assigned SOPs */}
      {tab === 'my-sops' && (
        <Card className="overflow-x-auto">
          {loading ? (
            <div className="p-4">
              <Skeleton className="h-28 w-full" />
            </div>
          ) : (
            <table className="table-base">
              <thead>
                <tr>
                  <th>SOP</th>
                  <th>Category / Shift / Slot</th>
                  <th>Status</th>
                  <th>Verification</th>
                  <th>Remarks / Action</th>
                  <th>Execute</th>
                </tr>
              </thead>
              <tbody>
                {(dashboard?.sops ?? []).map((item) => (
                  <tr key={item.templateId}>
                    <td>
                      <div className="font-medium text-ink-900">{item.title}</div>
                      <div className="text-xs text-ink-500">{item.code}</div>
                    </td>
                    <td className="text-xs">
                      <div>{item.category}</div>
                      <div className="text-ink-500">
                        {item.shift} {item.timeSlot ? `· ${item.timeSlot}` : ''}
                      </div>
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        <Badge
                          tone={
                            item.status === 'completed'
                              ? 'success'
                              : item.status === 'not_completed'
                                ? 'danger'
                                : item.status === 'not_applicable'
                                  ? 'neutral'
                                  : 'warning'
                          }
                        >
                          {item.status.replace('_', ' ')}
                        </Badge>
                        {item.isOverdue && <Badge tone="danger">Overdue</Badge>}
                      </div>
                    </td>
                    <td>
                      <Badge
                        tone={
                          item.verificationStatus === 'verified'
                            ? 'success'
                            : item.verificationStatus === 'rejected'
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        {item.verificationStatus}
                      </Badge>
                    </td>
                    <td className="text-xs text-ink-600">
                      {item.remarks && <div>{item.remarks}</div>}
                      {item.correctiveAction && <div className="text-amber-700">Action: {item.correctiveAction}</div>}
                      {!item.remarks && !item.correctiveAction && '—'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        onClick={() => {
                          setExecTarget(item);
                          setExecStatus(item.status === 'pending' ? 'completed' : item.status);
                          setExecRemarks(item.remarks ?? '');
                          setExecPhoto(item.photoEvidenceUrl ?? '');
                          setExecAction(item.correctiveAction ?? '');
                        }}
                      >
                        Update
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!loading && (dashboard?.sops.length ?? 0) === 0 && (
            <p className="p-5 text-sm text-ink-500">No SOPs are assigned to your role/location/department for this shift.</p>
          )}
        </Card>
      )}

      {/* Tab 2: Manager Monitoring */}
      {tab === 'monitor' && (
        <Card className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Employee</th>
                <th>SOP</th>
                <th>Dept / Store</th>
                <th>Status</th>
                <th>Verification</th>
                <th>Verify</th>
              </tr>
            </thead>
            <tbody>
              {monitorRows.map((m) => (
                <tr key={m.id}>
                  <td>
                    <div className="font-medium">{m.employeeName}</div>
                    <div className="text-xs text-ink-500">{m.employeeCode}</div>
                  </td>
                  <td>
                    <div className="font-medium">{m.sopTitle}</div>
                    <div className="text-xs text-ink-500">{m.category}</div>
                  </td>
                  <td className="text-xs">
                    {m.departmentName ?? '—'} · {m.locationName ?? '—'}
                  </td>
                  <td>
                    <Badge tone={m.status === 'completed' ? 'success' : m.status === 'not_completed' ? 'danger' : 'warning'}>
                      {m.status.replace('_', ' ')}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={m.verificationStatus === 'verified' ? 'success' : m.verificationStatus === 'rejected' ? 'danger' : 'neutral'}>
                      {m.verificationStatus}
                    </Badge>
                  </td>
                  <td>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="text-xs text-emerald-700 hover:underline"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await api.post(`/role-sop/submissions/${m.id}/verify`, { verificationStatus: 'verified' });
                            toast('Verified.', 'success');
                            await loadMonitor();
                          } catch (err) {
                            toast(errorMessage(err), 'error');
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Verify
                      </button>
                      <button
                        type="button"
                        className="text-xs text-red-600 hover:underline"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await api.post(`/role-sop/submissions/${m.id}/verify`, { verificationStatus: 'rejected' });
                            toast('Rejected.', 'info');
                            await loadMonitor();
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
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {monitorRows.length === 0 && <p className="p-5 text-sm text-ink-500">No SOP submissions recorded for {date}.</p>}
        </Card>
      )}

      {/* Tab 3: SOP Template Configuration */}
      {tab === 'templates' && (
        <div className="space-y-4">
          <Card className="card-pad">
            <h3 className="mb-3 text-sm font-semibold text-ink-900">Create Configurable SOP Template</h3>
            <form
              className="grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-4"
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const fd = new FormData(form);
                setBusy(true);
                try {
                  await api.post('/role-sop/templates', {
                    title: String(fd.get('title')),
                    category: String(fd.get('category')),
                    locationId: fd.get('locationId') ? Number(fd.get('locationId')) : null,
                    floorId: fd.get('floorId') ? Number(fd.get('floorId')) : null,
                    departmentId: fd.get('departmentId') ? Number(fd.get('departmentId')) : null,
                    sectionId: fd.get('sectionId') ? Number(fd.get('sectionId')) : null,
                    roleId: fd.get('roleId') ? Number(fd.get('roleId')) : null,
                    shift: String(fd.get('shift') || 'both'),
                    timeSlot: String(fd.get('timeSlot') || '') || null,
                    deadlineTime: String(fd.get('deadlineTime') || '') || null,
                  });
                  form.reset();
                  toast('SOP template created.', 'success');
                  await loadTemplates();
                } catch (err) {
                  toast(errorMessage(err), 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Field label="SOP Title" required>
                <input name="title" className="input" required minLength={2} placeholder="e.g. Evening Cash Audit" />
              </Field>
              <Field label="Category" required>
                <input name="category" className="input" required minLength={2} placeholder="e.g. Billing Supervisor" />
              </Field>
              <Field label="Role">
                <select name="roleId" className="input" defaultValue="">
                  <option value="">Any Role</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Location">
                <select name="locationId" className="input" defaultValue="">
                  <option value="">All Stores</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Floor">
                <select name="floorId" className="input" defaultValue="">
                  <option value="">All Floors</option>
                  {floors.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Department">
                <select name="departmentId" className="input" defaultValue="">
                  <option value="">All Departments</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Section">
                <select name="sectionId" className="input" defaultValue="">
                  <option value="">All Sections</option>
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Shift">
                <select name="shift" className="input" defaultValue="both">
                  <option value="both">Both</option>
                  <option value="morning">Morning</option>
                  <option value="evening">Evening</option>
                  <option value="night">Night</option>
                </select>
              </Field>
              <Field label="Time Slot">
                <input name="timeSlot" className="input" placeholder="09:30 - 10:30" />
              </Field>
              <Field label="Deadline Time">
                <input name="deadlineTime" type="time" className="input" />
              </Field>
              <button type="submit" className="btn-primary" disabled={busy}>
                Add SOP Template
              </button>
            </form>
          </Card>

          <Card className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Title</th>
                  <th>Category</th>
                  <th>Target Role / Scope</th>
                  <th>Shift / Slot</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((t) => (
                  <tr key={t.id}>
                    <td className="font-mono text-xs">{t.code}</td>
                    <td className="font-medium">{t.title}</td>
                    <td>{t.category}</td>
                    <td className="text-xs">
                      {t.roleName ?? 'Any Role'} · {t.locationName ?? 'All Stores'}
                      {t.departmentName ? ` · ${t.departmentName}` : ''}
                    </td>
                    <td className="text-xs">
                      {t.shift} {t.timeSlot ? `· ${t.timeSlot}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {/* Execute SOP Modal */}
      <Modal open={Boolean(execTarget)} onClose={() => setExecTarget(null)} title={execTarget ? `Execute SOP: ${execTarget.title}` : ''}>
        <form onSubmit={handleExecute} className="space-y-3">
          <Field label="Execution Status" required>
            <select className="input" value={execStatus} onChange={(e) => setExecStatus(e.target.value as ExecStatus)} required>
              <option value="completed">Completed</option>
              <option value="pending">Pending</option>
              <option value="not_completed">Not Completed</option>
              <option value="not_applicable">Not Applicable</option>
            </select>
          </Field>
          <Field label="Remarks">
            <textarea className="input min-h-16" value={execRemarks} onChange={(e) => setExecRemarks(e.target.value)} placeholder="Observations or notes..." />
          </Field>
          <Field label="Corrective Action (if any)">
            <input className="input" value={execAction} onChange={(e) => setExecAction(e.target.value)} placeholder="Corrective action taken..." />
          </Field>
          <Field label="Photo Evidence URL">
            <input className="input" value={execPhoto} onChange={(e) => setExecPhoto(e.target.value)} placeholder="https://..." />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setExecTarget(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
