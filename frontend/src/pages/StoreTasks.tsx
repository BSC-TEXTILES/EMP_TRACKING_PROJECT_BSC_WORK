import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Pagination, Skeleton } from '../components/ui';

interface StoreTaskItem {
  id: number;
  taskNo: string;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  progress: number;
  locationName: string | null;
  departmentName: string | null;
  sectionName: string | null;
  assignedByName: string;
  assignedDate: string | null;
  startDate: string | null;
  dueDate: string | null;
  dueTime: string | null;
  remarks: string | null;
  assigneesText: string;
  isAssignedToMe: boolean;
}

interface EodSummary {
  date: string;
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
  overdueTasks: number;
  carriedForwardTasks: number;
}

interface HistoryPayload {
  history: Array<{
    id: number;
    eventType: string;
    fromStatus: string | null;
    toStatus: string | null;
    previousDueDate: string | null;
    newDueDate: string | null;
    progress: number | null;
    notes: string | null;
    actorName: string;
    createdAt: string;
  }>;
  extensions: Array<{
    id: number;
    requestedByName: string;
    requestedDueDate: string;
    reason: string;
    status: string;
  }>;
}

interface OrgOption {
  id: number;
  name: string;
  locationId?: number | null;
  departmentId?: number | null;
}

interface EmployeeOption {
  id: number;
  fullName: string;
  employeeCode: string;
}

const PAGE_SIZE = 25;

export default function StoreTasks() {
  useDocumentTitle('Store Tasks & Deadlines');
  const { user, has } = useAuth();
  const { toast } = useToast();

  const canAssign =
    user?.roleSlug === 'super_admin' ||
    has('tasks.assign') ||
    has('tasks.create') ||
    (user?.roleLevel ?? 0) >= 30;

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [designation, setDesignation] = useState('');
  const [personInput, setPersonInput] = useState('');
  const [person, setPerson] = useState('');
  const [date, setDate] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [designations, setDesignations] = useState<string[]>([]);

  const [tasks, setTasks] = useState<StoreTaskItem[]>([]);
  const [eod, setEod] = useState<EodSummary | null>(null);
  const [locations, setLocations] = useState<OrgOption[]>([]);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [sections, setSections] = useState<OrgOption[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);

  const [assignOpen, setAssignOpen] = useState(false);
  const [targetType, setTargetType] = useState<'employee' | 'department' | 'section_supervisors' | 'department_heads' | 'floor_supervisors' | 'operational_managers'>('employee');
  const [formLocId, setFormLocId] = useState('');
  const [formDeptId, setFormDeptId] = useState('');

  const [updateTarget, setUpdateTarget] = useState<StoreTaskItem | null>(null);
  const [updStatus, setUpdStatus] = useState<'acknowledged' | 'in_progress' | 'pending' | 'completed'>('in_progress');
  const [updProgress, setUpdProgress] = useState(50);
  const [updRemarks, setUpdRemarks] = useState('');
  const [updPhoto, setUpdPhoto] = useState('');

  const [extTarget, setExtTarget] = useState<StoreTaskItem | null>(null);
  const [extDate, setExtDate] = useState(() => todayDateString());
  const [extReason, setExtReason] = useState('');

  const [historyTarget, setHistoryTarget] = useState<StoreTaskItem | null>(null);
  const [historyData, setHistoryData] = useState<HistoryPayload | null>(null);

  useEffect(() => {
    Promise.all([
      api.get<{ locations: OrgOption[] }>('/store-org/locations'),
      api.get<{ departments: OrgOption[] }>('/store-org/departments'),
      api.get<{ sections: OrgOption[] }>('/store-org/sections'),
      api.get<{ employees: EmployeeOption[] }>('/store-org/employees?status=active'),
    ])
      .then(([l, d, s, e]) => {
        setLocations(l.locations);
        setDepartments(d.departments);
        setSections(s.sections);
        setEmployees(e.employees);
        if (l.locations.length > 0) setFormLocId(String(l.locations[0].id));
      })
      .catch(() => {});
    api.get<{ designations: string[] }>('/store-tasks/designations').then((res) => setDesignations(res.designations)).catch(() => {});
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPerson(personInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [personInput]);

  /** A changed filter starts again at the first page. */
  const filterBy = (set: (value: string) => void) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    set(e.target.value);
    setPage(1);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (locationId) qs.set('locationId', locationId);
      if (departmentId) qs.set('departmentId', departmentId);
      const listQs = new URLSearchParams(qs);
      for (const [key, value] of Object.entries({ status: statusFilter, designation, person, date })) if (value) listQs.set(key, value);
      listQs.set('page', String(page));
      listQs.set('pageSize', String(PAGE_SIZE));

      const [listRes, eodRes] = await Promise.all([
        api.get<{ tasks: StoreTaskItem[]; total: number }>(`/store-tasks/list?${listQs.toString()}`),
        api.get<EodSummary>(`/store-tasks/eod-summary?${qs.toString()}`),
      ]);
      setTasks(listRes.tasks);
      setTotal(listRes.total);
      setEod(eodRes);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [locationId, departmentId, statusFilter, designation, person, date, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAssign = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const empIds = fd.get('assigneeId') ? [Number(fd.get('assigneeId'))] : [];
    setBusy(true);
    try {
      await api.post('/store-tasks/assign', {
        targetType,
        assigneeIds: targetType === 'employee' ? empIds : undefined,
        title: String(fd.get('title')),
        description: String(fd.get('description') || '') || null,
        locationId: Number(formLocId),
        departmentId: formDeptId ? Number(formDeptId) : null,
        sectionId: fd.get('sectionId') ? Number(fd.get('sectionId')) : null,
        priority: String(fd.get('priority') || 'medium'),
        startDate: String(fd.get('startDate') || todayDateString()),
        dueDate: String(fd.get('dueDate')),
        dueTime: String(fd.get('dueTime') || '') || null,
        remarks: String(fd.get('remarks') || '') || null,
        photoEvidenceUrl: String(fd.get('photoEvidenceUrl') || '') || null,
      });
      toast('Task assigned and notifications sent.', 'success');
      setAssignOpen(false);
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openHistory = async (t: StoreTaskItem) => {
    setHistoryTarget(t);
    setHistoryData(null);
    try {
      const res = await api.get<HistoryPayload>(`/store-tasks/${t.id}/history`);
      setHistoryData(res);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Store Tasks & Deadlines"
        description="Assign tasks to employees, supervisors, or entire departments with deadline tracking, extension approvals, and EOD integration."
        actions={
          <div className="flex flex-wrap gap-2">
            {canAssign && (
              <>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const res = await api.post<{ overdueMarked: number; approachingNotified: number }>('/store-tasks/check-deadlines', {});
                      toast(`Checked deadlines: ${res.overdueMarked} overdue, ${res.approachingNotified} due today.`, 'info');
                      await load();
                    } catch (err) {
                      toast(errorMessage(err), 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Check Deadlines
                </button>
                <button type="button" className="btn-primary" onClick={() => setAssignOpen(true)}>
                  + Assign Task
                </button>
              </>
            )}
          </div>
        }
      />

      {error && (
        <div role="alert">
          <Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>
        </div>
      )}

      {/* EOD Task Summary */}
      {eod && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Card className="card-pad text-center">
            <div className="text-xs text-ink-500">Total Tasks</div>
            <div className="text-xl font-bold text-ink-900">{eod.totalTasks}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-emerald-700">Completed</div>
            <div className="text-xl font-bold text-emerald-700">{eod.completedTasks}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-amber-700">Pending</div>
            <div className="text-xl font-bold text-amber-700">{eod.pendingTasks}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-red-700">Overdue</div>
            <div className="text-xl font-bold text-red-700">{eod.overdueTasks}</div>
          </Card>
          <Card className="card-pad text-center">
            <div className="text-xs text-brand-700">Carried Forward</div>
            <div className="text-xl font-bold text-brand-700">{eod.carriedForwardTasks}</div>
          </Card>
        </div>
      )}

      {/* Filters */}
      <Card className="card-pad grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <select aria-label="Store" className="input touch" value={locationId} onChange={(e) => { setLocationId(e.target.value); setDepartmentId(''); setPage(1); }}>
          <option value="">All Authorized Stores</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </select>
        <select aria-label="Department" className="input touch" value={departmentId} onChange={filterBy(setDepartmentId)}>
          <option value="">All Departments</option>
          {departments.filter((d) => !locationId || !d.locationId || String(d.locationId) === locationId).map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
        <select aria-label="Designation" className="input touch" value={designation} onChange={filterBy(setDesignation)}>
          <option value="">All Designations</option>
          {designations.map((title) => <option key={title} value={title}>{title}</option>)}
        </select>
        <input aria-label="Person" type="search" className="input touch" placeholder="Name or employee code" value={personInput} onChange={(e) => setPersonInput(e.target.value)} />
        <input aria-label="Date" type="date" className="input touch" value={date} onChange={filterBy(setDate)} />
        <select aria-label="Status" className="input touch" value={statusFilter} onChange={filterBy(setStatusFilter)}>
          <option value="">All Statuses</option>
          <option value="assigned">Assigned</option>
          <option value="accepted">Accepted</option>
          <option value="pending_approval">Waiting for approval</option>
          <option value="on_hold">On hold</option>
          <option value="rejected">Rejected</option>
          <option value="acknowledged">Acknowledged</option>
          <option value="in_progress">In Progress</option>
          <option value="pending">Pending</option>
          <option value="completed">Completed</option>
          <option value="overdue">Overdue</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </Card>

      {/* Task Table */}
      <Card className="overflow-x-auto">
        {loading ? (
          <div className="p-4">
            <Skeleton className="h-28 w-full" />
          </div>
        ) : (
          <table className="table-base">
            <thead>
              <tr>
                <th>Task</th>
                <th>Scope / Assignees</th>
                <th>Priority</th>
                <th>Deadline</th>
                <th>Status / Progress</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id}>
                  <td>
                    <div className="font-medium text-ink-900">{t.title}</div>
                    <div className="text-xs text-ink-500">{t.taskNo} · By {t.assignedByName}</div>
                  </td>
                  <td className="text-xs">
                    <div>{t.locationName ?? '—'} {t.departmentName ? `· ${t.departmentName}` : ''}</div>
                    <div className="text-ink-500 truncate max-w-xs">{t.assigneesText}</div>
                  </td>
                  <td>
                    <Badge tone={t.priority === 'critical' || t.priority === 'high' ? 'danger' : 'neutral'}>
                      {t.priority}
                    </Badge>
                  </td>
                  <td className="text-xs">
                    <div>{t.dueDate ?? '—'}</div>
                    <div className="text-ink-500">{t.dueTime ?? ''}</div>
                  </td>
                  <td>
                    <Badge
                      tone={
                        t.status === 'completed'
                          ? 'success'
                          : t.status === 'overdue'
                            ? 'danger'
                            : t.status === 'cancelled'
                              ? 'neutral'
                              : 'warning'
                      }
                    >
                      {t.status.replace(/_/g, ' ')} ({t.progress}%)
                    </Badge>
                  </td>
                  <td className="text-xs">
                    <div className="flex flex-wrap gap-2">
                      {t.isAssignedToMe && t.status !== 'completed' && t.status !== 'cancelled' && (
                        <>
                          <button
                            type="button"
                            className="text-brand-700 hover:underline"
                            onClick={() => {
                              setUpdateTarget(t);
                              setUpdStatus(t.status === 'assigned' ? 'acknowledged' : 'in_progress');
                              setUpdProgress(t.progress);
                              setUpdRemarks(t.remarks ?? '');
                              setUpdPhoto('');
                            }}
                          >
                            Update
                          </button>
                          <button
                            type="button"
                            className="text-amber-700 hover:underline"
                            onClick={() => {
                              setExtTarget(t);
                              setExtDate(t.dueDate ?? todayDateString());
                              setExtReason('');
                            }}
                          >
                            Extend
                          </button>
                        </>
                      )}
                      {canAssign && t.status === 'completed' && (
                        <button
                          type="button"
                          className="text-emerald-700 hover:underline"
                          disabled={busy}
                          onClick={async () => {
                            await api.post(`/store-tasks/${t.id}/verify`, { action: 'verify' });
                            toast('Task verified.', 'success');
                            await load();
                          }}
                        >
                          Verify
                        </button>
                      )}
                      <button type="button" className="text-ink-600 hover:underline" onClick={() => void openHistory(t)}>
                        History
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!loading && tasks.length === 0 && <p className="p-5 text-sm text-ink-500">No tasks found.</p>}
        {!loading && <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />}
      </Card>

      {/* Assign Modal */}
      <Modal open={assignOpen} onClose={() => setAssignOpen(false)} title="Assign Store Task">
        <form onSubmit={handleAssign} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Assign To" required>
              <select className="input" value={targetType} onChange={(e) => setTargetType(e.target.value as typeof targetType)}>
                <option value="employee">Individual Employee</option>
                <option value="department">Entire Department</option>
                <option value="section_supervisors">Section Supervisors</option>
                <option value="department_heads">Department Heads</option>
                <option value="floor_supervisors">Floor Supervisors</option>
                <option value="operational_managers">Operational Managers</option>
              </select>
            </Field>
            <Field label="Store Location" required>
              <select className="input" value={formLocId} onChange={(e) => { setFormLocId(e.target.value); setFormDeptId(''); }} required>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Department">
              <select className="input" value={formDeptId} onChange={(e) => setFormDeptId(e.target.value)} required={targetType === 'department'}>
                <option value="">Optional</option>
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
            {targetType === 'employee' && (
              <Field label="Employee" required>
                <select name="assigneeId" className="input" required defaultValue="">
                  <option value="" disabled>Select employee</option>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>{e.fullName} ({e.employeeCode})</option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Priority" required>
              <select name="priority" className="input" defaultValue="medium">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </Field>
            <Field label="Start Date" required>
              <input name="startDate" type="date" className="input" defaultValue={todayDateString()} required />
            </Field>
            <Field label="Deadline Date" required>
              <input name="dueDate" type="date" className="input" defaultValue={todayDateString()} required />
            </Field>
            <Field label="Deadline Time">
              <input name="dueTime" type="time" className="input" />
            </Field>
          </div>
          <Field label="Task Title" required>
            <input name="title" className="input" required minLength={2} placeholder="e.g. Festival Saree Display Setup" />
          </Field>
          <Field label="Detailed Description">
            <textarea name="description" className="input min-h-16" />
          </Field>
          <Field label="Supporting Attachment URL">
            <input name="photoEvidenceUrl" className="input" placeholder="https://..." />
          </Field>
          <Field label="Remarks">
            <input name="remarks" className="input" />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setAssignOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>Assign Task</button>
          </div>
        </form>
      </Modal>

      {/* Update Modal */}
      <Modal open={Boolean(updateTarget)} onClose={() => setUpdateTarget(null)} title={updateTarget ? `Update: ${updateTarget.title}` : ''}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!updateTarget) return;
            setBusy(true);
            try {
              await api.post(`/store-tasks/${updateTarget.id}/update`, {
                status: updStatus,
                progress: updProgress,
                remarks: updRemarks || null,
                photoEvidenceUrl: updPhoto || null,
              });
              toast('Task updated.', 'success');
              setUpdateTarget(null);
              await load();
            } catch (err) {
              toast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Status" required>
            <select className="input" value={updStatus} onChange={(e) => setUpdStatus(e.target.value as typeof updStatus)}>
              <option value="acknowledged">Acknowledged</option>
              <option value="in_progress">In Progress</option>
              <option value="pending">Pending</option>
              <option value="completed">Completed</option>
            </select>
          </Field>
          <Field label="Progress (%)">
            <input type="number" min={0} max={100} className="input" value={updProgress} onChange={(e) => setUpdProgress(Number(e.target.value))} />
          </Field>
          <Field label="Remarks">
            <textarea className="input min-h-16" value={updRemarks} onChange={(e) => setUpdRemarks(e.target.value)} />
          </Field>
          <Field label="Photo Evidence URL">
            <input className="input" value={updPhoto} onChange={(e) => setUpdPhoto(e.target.value)} placeholder="https://..." />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setUpdateTarget(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>Save Update</button>
          </div>
        </form>
      </Modal>

      {/* Extension Modal */}
      <Modal open={Boolean(extTarget)} onClose={() => setExtTarget(null)} title="Request Deadline Extension">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!extTarget) return;
            setBusy(true);
            try {
              await api.post(`/store-tasks/${extTarget.id}/extension`, {
                requestedDueDate: extDate,
                reason: extReason,
              });
              toast('Extension request submitted.', 'success');
              setExtTarget(null);
            } catch (err) {
              toast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Requested New Deadline" required>
            <input type="date" className="input" value={extDate} onChange={(e) => setExtDate(e.target.value)} required />
          </Field>
          <Field label="Reason" required>
            <textarea className="input min-h-16" value={extReason} onChange={(e) => setExtReason(e.target.value)} required minLength={3} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => setExtTarget(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>Submit Request</button>
          </div>
        </form>
      </Modal>

      {/* History Modal */}
      <Modal open={Boolean(historyTarget)} onClose={() => setHistoryTarget(null)} title={historyTarget ? `History: ${historyTarget.title}` : ''}>
        {!historyData ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="space-y-4 text-xs">
            {historyData.extensions.length > 0 && (
              <div className="space-y-2">
                <h4 className="font-semibold text-ink-900">Deadline Extension Requests</h4>
                {historyData.extensions.map((ex) => (
                  <div key={ex.id} className="rounded border border-ink-200 p-2 flex items-center justify-between">
                    <div>
                      <div>{ex.requestedByName} → {ex.requestedDueDate} ({ex.status})</div>
                      <div className="text-ink-500">{ex.reason}</div>
                    </div>
                    {canAssign && ex.status === 'pending' && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="text-emerald-700 font-medium hover:underline"
                          onClick={async () => {
                            await api.post(`/store-tasks/extensions/${ex.id}/review`, { approve: true });
                            toast('Extension approved.', 'success');
                            if (historyTarget) await openHistory(historyTarget);
                            await load();
                          }}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          className="text-red-600 font-medium hover:underline"
                          onClick={async () => {
                            await api.post(`/store-tasks/extensions/${ex.id}/review`, { approve: false });
                            toast('Extension rejected.', 'info');
                            if (historyTarget) await openHistory(historyTarget);
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-1.5">
              <h4 className="font-semibold text-ink-900">Activity Timeline</h4>
              {historyData.history.map((h) => (
                <div key={h.id} className="rounded bg-ink-50 p-2">
                  <div className="font-medium">{h.actorName} · {h.eventType}</div>
                  {h.notes && <div className="text-ink-600">{h.notes}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
