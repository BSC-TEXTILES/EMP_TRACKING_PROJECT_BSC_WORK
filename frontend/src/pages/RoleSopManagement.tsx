import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton, Tabs } from '../components/ui';
import SopTemplatesTab from './role-sop/SopTemplatesTab';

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

const EXEC_LABEL: Record<ExecStatus, string> = { pending: 'Pending', completed: 'Completed', not_completed: 'Not completed', not_applicable: 'Not applicable' };
const EXEC_TONE: Record<ExecStatus, string> = { pending: 'warning', completed: 'success', not_completed: 'danger', not_applicable: 'neutral' };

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

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (tab === 'monitor' && canMonitor) void loadMonitor();
  }, [tab, canMonitor, loadMonitor]);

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

  const judge = async (id: number, verificationStatus: 'verified' | 'rejected') => {
    setBusy(true);
    try {
      await api.post(`/role-sop/submissions/${id}/verify`, { verificationStatus });
      toast(verificationStatus === 'verified' ? 'Verified.' : 'Rejected.', verificationStatus === 'verified' ? 'success' : 'info');
      await loadMonitor();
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
    ...(canConfigure ? [{ value: 'templates', label: 'SOP Setup' }] : []),
  ];

  return (
    <div className="touch space-y-5">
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

      {/* My assigned SOPs */}
      {tab === 'my-sops' && (
        <Card>
          {loading && <div className="p-4"><Skeleton className="h-28 w-full" /></div>}
          {!loading && (dashboard?.sops.length ?? 0) === 0 && <EmptyState compact title="No SOPs for you on this day" description="Your manager assigns them. Try All shifts if you chose one shift." />}
          {!loading && (
            <ul className="divide-y divide-ink-100">
              {(dashboard?.sops ?? []).map((item) => (
                <li key={item.templateId} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-ink-900">{item.title}</p>
                    {item.description && <p className="break-words text-sm text-ink-600">{item.description}</p>}
                    <p className="text-xs text-ink-600">{[item.category, item.timeSlot, item.deadlineTime && `by ${item.deadlineTime.slice(0, 5)}`].filter(Boolean).join(' · ')}</p>
                    {item.remarks && <p className="break-words text-xs text-ink-700">{item.remarks}</p>}
                    {item.correctiveAction && <p className="break-words text-xs text-amber-700">Action: {item.correctiveAction}</p>}
                  </div>
                  <div className="flex flex-wrap gap-1 sm:max-w-56 sm:justify-end">
                    <Badge tone={EXEC_TONE[item.status]}>{EXEC_LABEL[item.status]}</Badge>
                    {item.isOverdue && <Badge tone="danger">Overdue</Badge>}
                    {item.verificationStatus === 'verified' && <Badge tone="success">Verified</Badge>}
                    {item.verificationStatus === 'rejected' && <Badge tone="danger">Sent back</Badge>}
                  </div>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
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
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* Manager monitoring */}
      {tab === 'monitor' && (
        <Card>
          {monitorRows.length === 0 && <EmptyState compact title="No SOP entries on this day" />}
          <ul className="divide-y divide-ink-100">
            {monitorRows.map((m) => (
              <li key={m.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-ink-900">{m.sopTitle}</p>
                  <p className="text-xs text-ink-700">{m.employeeName} · {m.employeeCode}</p>
                  <p className="text-xs text-ink-500">{[m.category, m.departmentName, m.locationName].filter(Boolean).join(' · ')}</p>
                  {m.remarks && <p className="break-words text-xs text-ink-700">{m.remarks}</p>}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Badge tone={EXEC_TONE[m.status as ExecStatus]}>{EXEC_LABEL[m.status as ExecStatus]}</Badge>
                  {m.verificationStatus !== 'pending' && <Badge tone={m.verificationStatus === 'verified' ? 'success' : 'danger'}>{m.verificationStatus === 'verified' ? 'Verified' : 'Sent back'}</Badge>}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:flex">
                  <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void judge(m.id, 'verified')}>Verify</button>
                  <button type="button" className="btn-secondary btn-sm text-red-700" disabled={busy} onClick={() => void judge(m.id, 'rejected')}>Reject</button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {tab === 'templates' && canConfigure && <SopTemplatesTab />}

      {/* Execute SOP Modal */}
      <Modal className="touch" open={Boolean(execTarget)} onClose={() => setExecTarget(null)} title={execTarget ? `Execute SOP: ${execTarget.title}` : ''}>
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
