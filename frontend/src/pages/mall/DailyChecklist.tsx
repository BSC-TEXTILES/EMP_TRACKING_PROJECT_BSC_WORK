import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton } from '../../components/ui';

type SopShift = 'morning' | 'night';
type TaskStatus = 'compliant' | 'need_action' | 'na' | 'unanswered';

const DEPARTMENTS = [
  'All Departments',
  'Ambience & Utilities',
  'Billing & Packing',
  'General Operations',
  'Stock Management',
] as const;

interface ChecklistTask {
  sl: number;
  sopTaskId: number;
  title: string;
  description: string;
  department: string;
  shift: SopShift;
  sortOrder: number;
  status: TaskStatus;
  notes: string;
  actionStatus: string;
  responsibleName: string | null;
}

interface ChecklistResponse {
  auditDate: string;
  auditDateFormatted: string;
  shift: SopShift;
  locationId: number | null;
  floor: { id: number; name: string; code: string };
  reportId: number | null;
  managerId: number | null;
  managerName: string;
  submittedAt: string | null;
  submittedByName: string | null;
  tasks: ChecklistTask[];
}

interface SavedReportSummary {
  id: number;
  auditDate: string;
  auditDateFormatted: string;
  shift: SopShift;
  floorName: string;
  locationName: string;
  managerName: string | null;
  totalTasks: number;
  compliantCount: number;
  needActionCount: number;
  naCount: number;
  complianceScore: number;
}

interface SavedReportDetail {
  report: SavedReportSummary & { submittedByName: string | null; submittedAt: string };
  items: {
    sl: number;
    id: number;
    title: string;
    description: string;
    department: string;
    status: string;
    notes: string;
    actionStatus: string;
    responsibleName: string | null;
  }[];
}

export default function DailyChecklist() {
  const { user, has } = useAuth();
  const toast = useToast();

  const [floors, setFloors] = useState<{ id: number; name: string; code: string }[]>([]);
  const [floorId, setFloorId] = useState<string>('');
  const [shift, setShift] = useState<SopShift>('morning');
  const [auditDate, setAuditDate] = useState(() => todayDateString());
  const [departmentFilter, setDepartmentFilter] = useState<string>('All Departments');

  const [checklist, setChecklist] = useState<ChecklistResponse | null>(null);
  const [responses, setResponses] = useState<Record<number, { status: TaskStatus; notes: string }>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Add SOP Task Modal
  const [addOpen, setAddOpen] = useState(false);
  const [declared, setDeclared] = useState(false);
  const [newTask, setNewTask] = useState({
    title: '',
    description: '',
    department: 'General Operations',
    shift: 'morning' as 'morning' | 'night' | 'both',
    floorId: '',
    sortOrder: '1',
  });
  const [addingTask, setAddingTask] = useState(false);

  // Saved Reports Modal
  const [reportsOpen, setReportsOpen] = useState(false);
  const [savedReports, setSavedReports] = useState<SavedReportSummary[]>([]);
  const [reportFilterShift, setReportFilterShift] = useState('');
  const [reportFilterFloor, setReportFilterFloor] = useState('');
  const [reportDetail, setReportDetail] = useState<SavedReportDetail | null>(null);

  const canManageSop = Boolean(
    user && (user.roleSlug === 'super_admin' || (user.roleLevel ?? 0) >= 50 || has('checklist.manage')),
  );

  useEffect(() => {
    api.get<{ floors: { id: number; name: string; code: string }[] }>('/mall/structure')
      .then((res) => {
        setFloors(res.floors);
        if (res.floors.length > 0 && !floorId) {
          setFloorId(String(res.floors[0].id));
        }
      })
      .catch(() => {});
  }, []);

  const loadChecklist = useCallback(async () => {
    if (!floorId && floors.length === 0) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({ date: auditDate, shift });
      if (floorId) params.set('floorId', floorId);
      const res = await api.get<ChecklistResponse>(`/mall/checklist?${params.toString()}`);
      setChecklist(res);
      const nextMap: Record<number, { status: TaskStatus; notes: string }> = {};
      for (const t of res.tasks) {
        nextMap[t.sopTaskId] = { status: t.status, notes: t.notes || '' };
      }
      setResponses(nextMap);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [auditDate, shift, floorId, floors.length]);

  useEffect(() => {
    void loadChecklist();
  }, [loadChecklist]);

  const tasks = checklist?.tasks ?? [];

  const liveStats = useMemo(() => {
    const totalTasks = tasks.length;
    let compliant = 0;
    let needAction = 0;
    let na = 0;
    for (const t of tasks) {
      const st = responses[t.sopTaskId]?.status ?? t.status;
      if (st === 'compliant') compliant++;
      else if (st === 'need_action') needAction++;
      else if (st === 'na') na++;
    }
    const applicable = Math.max(0, totalTasks - na);
    const score = applicable > 0 ? Math.round((compliant / applicable) * 10000) / 100 : 0;
    return { totalTasks, compliant, needAction, na, score };
  }, [tasks, responses]);

  const visibleTasks = useMemo(
    () =>
      departmentFilter === 'All Departments'
        ? tasks
        : tasks.filter((t) => t.department === departmentFilter),
    [tasks, departmentFilter],
  );

  const setTaskStatus = (sopTaskId: number, status: TaskStatus) => {
    setResponses((prev) => ({
      ...prev,
      [sopTaskId]: { status, notes: prev[sopTaskId]?.notes ?? '' },
    }));
  };

  const setTaskNotes = (sopTaskId: number, notes: string) => {
    setResponses((prev) => ({
      ...prev,
      [sopTaskId]: { status: prev[sopTaskId]?.status ?? 'need_action', notes },
    }));
  };

  const fillRestCompliant = () => {
    setResponses((prev) => {
      const next = { ...prev };
      for (const t of tasks) {
        const cur = next[t.sopTaskId]?.status ?? 'unanswered';
        if (cur === 'unanswered') {
          next[t.sopTaskId] = { status: 'compliant', notes: next[t.sopTaskId]?.notes ?? '' };
        }
      }
      return next;
    });
    toast.success('Remaining unanswered tasks marked as Compliant.');
  };

  const resetCurrentAnswers = () => {
    if (!window.confirm('Reset all current answers on this checklist to unanswered?')) return;
    const next: Record<number, { status: TaskStatus; notes: string }> = {};
    for (const t of tasks) {
      next[t.sopTaskId] = { status: 'unanswered', notes: '' };
    }
    setResponses(next);
  };

  const saveAudit = async () => {
    if (!checklist) return;
    if (!declared) {
      toast.error('Please check the official declaration before submitting the floor audit.');
      return;
    }
    const missingNotes = tasks.filter(
      (t) => (responses[t.sopTaskId]?.status ?? 'unanswered') === 'need_action' && !responses[t.sopTaskId]?.notes?.trim(),
    );
    if (missingNotes.length > 0) {
      toast.error(`Please enter mandatory notes for ${missingNotes.length} Need Action task(s).`);
      return;
    }
    setSaving(true);
    try {
      await api.post('/mall/checklist', {
        auditDate,
        floorId: checklist.floor.id,
        shift,
        locationId: checklist.locationId,
        managerId: checklist.managerId,
        items: tasks.map((t) => ({
          sopTaskId: t.sopTaskId,
          status: responses[t.sopTaskId]?.status ?? 'unanswered',
          notes: responses[t.sopTaskId]?.notes || null,
        })),
      });
      toast.success('Official Floor Audit Report saved to MySQL.');
      await loadChecklist();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleAddSopTask = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingTask(true);
    try {
      await api.post('/mall/sop-tasks', {
        title: newTask.title,
        description: newTask.description,
        department: newTask.department,
        shift: newTask.shift,
        floorId: newTask.floorId ? Number(newTask.floorId) : null,
        sortOrder: Number(newTask.sortOrder) || 1,
      });
      toast.success('SOP task added successfully.');
      setAddOpen(false);
      setNewTask({ title: '', description: '', department: 'General Operations', shift, floorId: '', sortOrder: '1' });
      await loadChecklist();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setAddingTask(false);
    }
  };

  const loadSavedReports = async () => {
    try {
      const params = new URLSearchParams();
      if (reportFilterShift) params.set('shift', reportFilterShift);
      if (reportFilterFloor) params.set('floorId', reportFilterFloor);
      const res = await api.get<{ reports: SavedReportSummary[] }>(`/mall/checklist/reports?${params.toString()}`);
      setSavedReports(res.reports);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  useEffect(() => {
    if (reportsOpen) void loadSavedReports();
  }, [reportsOpen, reportFilterShift, reportFilterFloor]);

  const openReportDetail = async (id: number) => {
    try {
      const res = await api.get<SavedReportDetail>(`/mall/checklist/reports/${id}`);
      setReportDetail(res);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      <PageHeader
        title="Daily Floor Audit Checklist"
        description="Morning Opening SOP / Night Closing SOP. Task results and notes are saved in the official report."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={() => { setReportDetail(null); setReportsOpen(true); }}>
              Saved Reports
            </button>
            {canManageSop && (
              <button type="button" className="btn-secondary btn-sm" onClick={() => setAddOpen(true)}>
                + Add SOP Task
              </button>
            )}
            <button type="button" className="btn-primary btn-sm" disabled={saving || tasks.length === 0} onClick={() => void saveAudit()}>
              {saving ? 'Saving…' : 'Save Official Report'}
            </button>
          </div>
        }
      />

      {/* Main Controls */}
      <Card className="card-pad">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="label">Assigned Floor</label>
            <select className="input font-semibold" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              {floors.map((f) => (
                <option key={f.id} value={f.id}>{f.name} ({f.code})</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Shift SOP</label>
            <select className="input font-semibold" value={shift} onChange={(e) => setShift(e.target.value as SopShift)}>
              <option value="morning">Morning Opening SOP</option>
              <option value="night">Night Closing SOP</option>
            </select>
          </div>
          <div>
            <label className="label">Floor Manager</label>
            <input className="input bg-ink-50 font-medium" value={checklist?.managerName ?? user?.fullName ?? '—'} readOnly />
          </div>
          <div>
            <label className="label">Audit Date</label>
            <input type="date" className="input font-semibold" value={auditDate} max={todayDateString()} onChange={(e) => setAuditDate(e.target.value || todayDateString())} />
          </div>
        </div>
      </Card>

      {/* 4 Live Dashboard Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card className="card-pad border-l-4 border-l-brand-700">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total Tasks</p>
          <p className="mt-1 text-2xl font-bold text-brand-900">{liveStats.totalTasks}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-emerald-600">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Compliant</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">{liveStats.compliant}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-red-500">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Need Action</p>
          <p className="mt-1 text-2xl font-bold text-red-600">{liveStats.needAction}</p>
        </Card>
        <Card className="card-pad border-l-4 border-l-slate-400">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">N/A · Pending</p>
          <p className="mt-1 text-2xl font-bold text-ink-700">
            {liveStats.na} <span className="text-sm font-normal text-ink-500">· {Math.max(0, liveStats.totalTasks - liveStats.compliant - liveStats.needAction - liveStats.na)} pending</span>
          </p>
        </Card>
        <Card className="card-pad border-l-4 border-l-[#c9a227]">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">Compliance Score</p>
          <p className="mt-1 text-2xl font-bold text-brand-900">{liveStats.score}%</p>
        </Card>
      </div>

      {/* Official Declaration */}
      <Card className="card-pad bg-amber-50/60 border-amber-200">
        <label className="flex cursor-pointer items-center gap-2.5 text-xs font-semibold text-amber-950">
          <input
            type="checkbox"
            className="h-4 w-4 accent-brand-700"
            checked={declared}
            onChange={(e) => setDeclared(e.target.checked)}
          />
          <span>
            Official Declaration: I confirm that all task results and Need Action notes recorded in this {shift === 'morning' ? 'Morning Opening' : 'Night Closing'} SOP inspection are accurate.
          </span>
        </label>
      </Card>

      {/* Department Tabs & Helper Actions */}
      <Card className="card-pad space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {DEPARTMENTS.map((dept) => (
              <button
                key={dept}
                type="button"
                onClick={() => setDepartmentFilter(dept)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  departmentFilter === dept
                    ? 'bg-brand-700 text-white shadow-xs'
                    : 'bg-ink-100 text-ink-700 hover:bg-ink-200'
                }`}
              >
                {dept}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={fillRestCompliant}>
              Fill Rest Compliant
            </button>
            <button type="button" className="btn-secondary btn-sm text-red-600" onClick={resetCurrentAnswers}>
              Reset Current Answers
            </button>
            {departmentFilter !== 'All Departments' && (
              <button type="button" className="btn-ghost btn-sm" onClick={() => setDepartmentFilter('All Departments')}>
                Show All Departments
              </button>
            )}
          </div>
        </div>
      </Card>

      {/* Individual SOP Tasks */}
      {error ? (
        <Card className="card-pad text-sm text-red-600">{error}</Card>
      ) : loading ? (
        <Card className="card-pad"><Skeleton lines={8} /></Card>
      ) : visibleTasks.length === 0 ? (
        <Card><EmptyState title="No SOP tasks in this view" description="Select All Departments or add a new SOP task." /></Card>
      ) : (
        <div className="space-y-3">
          {visibleTasks.map((task) => {
            const resp = responses[task.sopTaskId] ?? { status: task.status, notes: task.notes };
            return (
              <Card key={task.sopTaskId} className="card-pad">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-brand-700 text-xs font-bold text-white">
                        {task.sl}
                      </span>
                      <Badge tone="neutral">{task.department}</Badge>
                      <h3 className="text-sm font-bold text-brand-900">{task.title}</h3>
                    </div>
                    {task.description && <p className="text-xs text-ink-600 pl-8">{task.description}</p>}
                    {(resp.status === 'need_action' || resp.notes) && (
                      <div className="pl-8 pt-2">
                        <input
                          className="input text-xs"
                          placeholder="Enter explanation / action required notes…"
                          value={resp.notes}
                          onChange={(e) => setTaskNotes(task.sopTaskId, e.target.value)}
                        />
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 pl-8 lg:pl-0">
                    <button
                      type="button"
                      onClick={() => setTaskStatus(task.sopTaskId, 'compliant')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                        resp.status === 'compliant'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'border border-ink-300 bg-white text-ink-700 hover:bg-emerald-50'
                      }`}
                    >
                      Compliant
                    </button>
                    <button
                      type="button"
                      onClick={() => setTaskStatus(task.sopTaskId, 'need_action')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                        resp.status === 'need_action'
                          ? 'bg-red-600 text-white shadow-xs'
                          : 'border border-ink-300 bg-white text-ink-700 hover:bg-red-50'
                      }`}
                    >
                      Need Action
                    </button>
                    <button
                      type="button"
                      onClick={() => setTaskStatus(task.sopTaskId, 'na')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                        resp.status === 'na'
                          ? 'bg-slate-600 text-white shadow-xs'
                          : 'border border-ink-300 bg-white text-ink-700 hover:bg-slate-100'
                      }`}
                    >
                      N/A
                    </button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add SOP Task Modal */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add SOP Task">
        <form onSubmit={handleAddSopTask} className="space-y-3">
          <Field label="Task Title" required>
            <input className="input" value={newTask.title} onChange={(e) => setNewTask((s) => ({ ...s, title: e.target.value }))} required minLength={3} />
          </Field>
          <Field label="Description">
            <textarea className="input min-h-[70px]" value={newTask.description} onChange={(e) => setNewTask((s) => ({ ...s, description: e.target.value }))} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Department" required>
              <select className="input" value={newTask.department} onChange={(e) => setNewTask((s) => ({ ...s, department: e.target.value }))}>
                {DEPARTMENTS.filter((d) => d !== 'All Departments').map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </Field>
            <Field label="Shift SOP" required>
              <select className="input" value={newTask.shift} onChange={(e) => setNewTask((s) => ({ ...s, shift: e.target.value as 'morning' | 'night' | 'both' }))}>
                <option value="morning">Morning Opening SOP</option>
                <option value="night">Night Closing SOP</option>
                <option value="both">Both Shifts</option>
              </select>
            </Field>
            <Field label="Floor Applicability">
              <select className="input" value={newTask.floorId} onChange={(e) => setNewTask((s) => ({ ...s, floorId: e.target.value }))}>
                <option value="">All Floors</option>
                {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </Field>
            <Field label="Order Number" required>
              <input type="number" min={1} className="input" value={newTask.sortOrder} onChange={(e) => setNewTask((s) => ({ ...s, sortOrder: e.target.value }))} required />
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setAddOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={addingTask}>{addingTask ? 'Adding…' : 'Create SOP Task'}</button>
          </div>
        </form>
      </Modal>

      {/* Saved Reports Modal */}
      <Modal open={reportsOpen} onClose={() => setReportsOpen(false)} title="Saved Floor Audit Reports" size="xl">
        {reportDetail ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-brand-900">
                  {reportDetail.report.floorName} · {reportDetail.report.shift === 'morning' ? 'Morning Opening SOP' : 'Night Closing SOP'}
                </h3>
                <p className="text-xs text-ink-500">
                  Date: {reportDetail.report.auditDateFormatted} · Manager: {reportDetail.report.managerName ?? '—'} · Score: {reportDetail.report.complianceScore}%
                </p>
              </div>
              <button type="button" className="btn-secondary btn-sm" onClick={() => setReportDetail(null)}>Back to Reports</button>
            </div>
            <div className="max-h-[420px] overflow-y-auto divide-y divide-ink-100">
              {reportDetail.items.map((item) => (
                <div key={item.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                  <div>
                    <p className="font-semibold text-ink-900">{item.sl}. {item.title}</p>
                    <p className="text-ink-500">{item.department}</p>
                    {item.notes && <p className="mt-1 rounded bg-red-50 px-2 py-1 text-red-800">{item.notes}</p>}
                  </div>
                  <Badge tone={item.status === 'compliant' ? 'success' : item.status === 'need_action' ? 'danger' : 'neutral'}>
                    {item.status.replace('_', ' ')}
                  </Badge>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <select className="input h-8 w-auto py-0 text-xs" value={reportFilterFloor} onChange={(e) => setReportFilterFloor(e.target.value)}>
                <option value="">All Floors</option>
                {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <select className="input h-8 w-auto py-0 text-xs" value={reportFilterShift} onChange={(e) => setReportFilterShift(e.target.value)}>
                <option value="">All Shifts</option>
                <option value="morning">Morning Opening SOP</option>
                <option value="night">Night Closing SOP</option>
              </select>
            </div>
            {savedReports.length === 0 ? (
              <EmptyState compact title="No saved audit reports yet" description="Submit a checklist to store an official audit snapshot." />
            ) : (
              <div className="overflow-x-auto max-h-[420px]">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Floor</th>
                      <th>Shift SOP</th>
                      <th>Manager</th>
                      <th>Compliant</th>
                      <th>Need Action</th>
                      <th>Score</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedReports.map((r) => (
                      <tr key={r.id}>
                        <td>{r.auditDateFormatted}</td>
                        <td>{r.floorName}</td>
                        <td>{r.shift === 'morning' ? 'Morning Opening' : 'Night Closing'}</td>
                        <td>{r.managerName ?? '—'}</td>
                        <td className="text-emerald-700 font-semibold">{r.compliantCount}/{r.totalTasks - r.naCount}</td>
                        <td className="text-red-600 font-semibold">{r.needActionCount}</td>
                        <td className="font-bold text-brand-900">{r.complianceScore}%</td>
                        <td>
                          <button type="button" className="btn-secondary btn-sm" onClick={() => void openReportDetail(r.id)}>View</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
