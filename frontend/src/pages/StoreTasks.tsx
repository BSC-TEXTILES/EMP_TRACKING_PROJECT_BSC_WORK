import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Pagination, Skeleton, Tabs } from '../components/ui';
import { AssignTaskModal } from './store-tasks/AssignTaskModal';
import { AssignTodayModal } from './store-tasks/AssignTodayModal';
import { CleanupTab } from './store-tasks/CleanupTab';
import { WhoDoesWhatTab } from './store-tasks/WhoDoesWhatTab';
import type { OrgOption } from './store-tasks/types';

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

  const isAdmin = user?.roleSlug === 'super_admin' || has('*') || (user?.roleLevel ?? 0) >= 80;
  const isStoreManager = user?.roleSlug === 'store_manager' || user?.roleSlug === 'location_manager';
  /** The day's tasks of a whole store: not for a head, who looks after one part of it. */
  const canGiveDaily = isAdmin || isStoreManager || (has('tasks.assign') && !user?.isSectionHead);
  const tabs = [
    { value: 'tasks', label: 'Tasks' },
    ...(isAdmin || isStoreManager ? [{ value: 'who', label: 'Who does what' }] : []),
    ...(isAdmin ? [{ value: 'cleanup', label: 'Clean up wrong tasks' }] : []),
  ];
  const [params, setParams] = useSearchParams();
  const tab = tabs.find((t) => t.value === params.get('tab'))?.value ?? 'tasks';
  const [todayOpen, setTodayOpen] = useState(false);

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

  // One store: the chosen one, else the only one. People with several stores and none chosen get all of them.
  const todayStore = locationId ? Number(locationId) : locations.length === 1 ? locations[0].id : null;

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
    <div className="touch space-y-5">
      <PageHeader
        title="Store Tasks & Deadlines"
        description="Assign tasks to employees, supervisors, or entire departments with deadline tracking, extension approvals, and EOD integration."
        actions={
          <div className="touch flex flex-wrap gap-2">
            {canGiveDaily && <button type="button" className="btn-secondary" onClick={() => setTodayOpen(true)}>Assign today's tasks</button>}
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

      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={(value) => setParams(value === 'tasks' ? {} : { tab: value }, { replace: true })} ariaLabel="Store tasks" />}
      {tab === 'who' && (locations.length > 0 ? <WhoDoesWhatTab locations={locations} /> : <Card className="card-pad"><Skeleton lines={6} /></Card>)}
      {tab === 'cleanup' && <CleanupTab />}
      {tab === 'tasks' && <>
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
      </>}

      {todayOpen && <AssignTodayModal locationId={todayStore} onClose={() => setTodayOpen(false)} onDone={() => { setTodayOpen(false); void load(); }} />}

      {assignOpen && (
        <AssignTaskModal locations={locations} departments={departments} sections={sections} employees={employees} designations={designations}
          onClose={() => setAssignOpen(false)} onDone={() => { setAssignOpen(false); void load(); }} />
      )}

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
