import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage, fileUrl } from '../../lib/api';
import { cx, formatDate, formatDateTime, shiftDate, todayDateString } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton, StatCard } from '../../components/ui';

type ActionStatus = 'open' | 'in_progress' | 'pending_verification' | 'resolved' | 'reopened';

interface Issue {
  id: number; reportId: number; auditDate: string; auditDateFormatted: string; shift: string; locationName: string; floorName: string;
  department: string; tag: string | null; title: string; issue: string; priority: string | null;
  responsibleEmployeeId: number | null; responsibleName: string | null; assignedDepartment: string | null;
  correctiveAction: string; dueDate: string | null; actionStatus: ActionStatus; resolutionNotes: string;
  resolvedAt: string | null; verifiedByName: string | null; verifiedAt: string | null; reportedByName: string | null;
  evidenceCount: number; isOverdue: boolean;
}

interface Setup {
  floors: { id: number; name: string }[];
  locations: { id: number; name: string }[];
  departments: string[];
  canVerify: boolean;
}

interface Assignee { id: number; name: string; code: string }

const STATUS_LABEL: Record<ActionStatus, string> = {
  open: 'Open', in_progress: 'In progress', pending_verification: 'Pending verification', resolved: 'Resolved', reopened: 'Reopened',
};
const STATUS_TONE: Record<ActionStatus, string> = {
  open: 'warning', in_progress: 'info', pending_verification: 'brand', resolved: 'success', reopened: 'danger',
};
const PRIORITY_TONE: Record<string, string> = { critical: 'danger', high: 'danger', medium: 'warning', low: 'neutral' };

const PRESETS: { label: string; from: number; to: number }[] = [
  { label: 'Today', from: 0, to: 0 },
  { label: 'Yesterday', from: 1, to: 1 },
  { label: 'Last 3 days', from: 2, to: 0 },
  { label: 'Last 7 days', from: 6, to: 0 },
  { label: 'Last 30 days', from: 29, to: 0 },
];

export default function AuditIssues() {
  const { user, canAny } = useAuth();
  const canAudit = canAny('*', 'audit.conduct', 'audit.verify');
  const toast = useToast();
  const [params] = useSearchParams();
  const focusItem = params.get('item');
  const [setup, setSetup] = useState<Setup | null>(null);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [from, setFrom] = useState(focusItem ? '' : shiftDate(todayDateString(), -29));
  const [to, setTo] = useState(focusItem ? '' : todayDateString());
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [department, setDepartment] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [priority, setPriority] = useState('');
  const [status, setStatus] = useState(params.get('status') ?? 'unresolved');
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Issue | null>(null);

  useEffect(() => {
    if (!canAudit) return;
    api.get<Setup>('/mall/audit/setup').then(setSetup).catch(() => setSetup({ floors: [], locations: [], departments: [], canVerify: false }));
  }, [canAudit]);
  useEffect(() => {
    if (!setup?.canVerify) return;
    const q = new URLSearchParams();
    if (locationId) q.set('locationId', locationId);
    api.get<{ assignees: Assignee[] }>(`/mall/audit/assignees?${q}`).then((r) => setAssignees(r.assignees)).catch(() => setAssignees([]));
  }, [setup?.canVerify, locationId]);

  const load = useCallback(() => {
    setError('');
    const q = new URLSearchParams();
    if (from) q.set('fromDate', from);
    if (to) q.set('toDate', to);
    if (locationId) q.set('locationId', locationId);
    if (floorId) q.set('floorId', floorId);
    if (department) q.set('department', department);
    if (assigneeId) q.set('assigneeId', assigneeId);
    if (priority) q.set('priority', priority);
    if (status) q.set('status', status);
    if (focusItem) q.set('itemId', focusItem);
    api.get<{ issues: Issue[] }>(`/mall/audit-issues?${q}`)
      .then((r) => {
        setIssues(r.issues);
        if (focusItem && r.issues[0]) setSelected(r.issues[0]);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [from, to, locationId, floorId, department, assigneeId, priority, status, focusItem]);
  useEffect(() => { setIssues(null); load(); }, [load]);

  const counts = useMemo(() => {
    const list = issues ?? [];
    return {
      open: list.filter((i) => i.actionStatus !== 'resolved').length,
      overdue: list.filter((i) => i.isOverdue).length,
      pending: list.filter((i) => i.actionStatus === 'pending_verification').length,
      mine: list.filter((i) => i.responsibleEmployeeId === user?.id && i.actionStatus !== 'resolved').length,
    };
  }, [issues, user?.id]);

  const preset = (p: { from: number; to: number }) => {
    setFrom(shiftDate(todayDateString(), -p.from));
    setTo(shiftDate(todayDateString(), -p.to));
  };

  const clear = () => {
    preset({ from: 29, to: 0 });
    setLocationId(''); setFloorId(''); setDepartment(''); setAssigneeId(''); setPriority(''); setStatus('unresolved');
  };

  return (
    <div className="touch space-y-4">
      <PageHeader
        title="Issues & Corrective Actions"
        description="Every Need Action raised in a submitted store audit, from assignment to verified closure."
        actions={canAudit ? <Link to="/mall/checklist" className="btn-secondary btn-sm">Back to audits</Link> : undefined}
      />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Unresolved" value={counts.open} tone="warning" onClick={() => setStatus('unresolved')} />
        <StatCard label="Overdue" value={counts.overdue} tone="danger" onClick={() => setStatus('overdue')} />
        <StatCard label="Pending verification" value={counts.pending} tone="brand" onClick={() => setStatus('pending_verification')} />
        <StatCard label="Assigned to me" value={counts.mine} tone="neutral" onClick={() => user && setAssigneeId(String(user.id))} />
      </div>

      <Card className="card-pad space-y-3">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => <button key={p.label} type="button" className="btn-secondary btn-sm" onClick={() => preset(p)}>{p.label}</button>)}
          <button type="button" className="btn-secondary btn-sm ml-auto" onClick={clear}>Clear filters</button>
        </div>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-8">
          <Field label="From"><input type="date" className="input" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input type="date" className="input" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Store">
            <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All my stores</option>{setup?.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <Field label="Floor">
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">All floors</option>{setup?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
          <Field label="Department">
            <select className="input" value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="">All</option>{setup?.departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </Field>
          <Field label="Assigned to">
            <select className="input" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
              <option value="">Anyone</option>
              {user && <option value={user.id}>Me</option>}
              {assignees.filter((a) => a.id !== user?.id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          <Field label="Priority">
            <select className="input" value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="">All</option><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
            </select>
          </Field>
          <Field label="Status">
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="unresolved">Unresolved</option><option value="">All</option><option value="overdue">Overdue</option>
              {(Object.keys(STATUS_LABEL) as ActionStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </Field>
        </div>
      </Card>

      {error && <Card className="card-pad text-sm text-red-700">{error}</Card>}
      {!issues && !error && <Card className="card-pad"><Skeleton lines={6} /></Card>}
      {issues && (
        <Card>
          <div className="border-b border-ink-100 px-4 py-2.5 text-xs text-ink-500">{issues.length} issue(s)</div>
          {issues.length === 0 ? <EmptyState compact title="No issues match these filters" description="Need Action answers appear here once their audit is submitted." /> : (
            <>
            <ul className="divide-y divide-ink-100 md:hidden">
              {issues.map((i) => (
                <li key={i.id}>
                  <button type="button" className="block w-full px-4 py-3 text-left" onClick={() => setSelected(i)}>
                    <span className="block break-words text-sm font-medium text-ink-900">{i.title}</span>
                    <span className="line-clamp-2 text-sm text-ink-600">{i.issue}</span>
                    <span className="block text-xs text-ink-500">{i.locationName} · {i.floorName} · {i.responsibleName ?? i.assignedDepartment ?? 'Not assigned'}</span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone={STATUS_TONE[i.actionStatus]}>{STATUS_LABEL[i.actionStatus]}</Badge>
                      {i.priority && <Badge tone={PRIORITY_TONE[i.priority]}>{i.priority.toUpperCase()}</Badge>}
                      {i.dueDate && <span className={cx('text-xs', i.isOverdue ? 'font-semibold text-red-700' : 'text-ink-600')}>{i.isOverdue ? 'Overdue since' : 'Due'} {formatDate(i.dueDate)}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead className="bg-ink-50 text-left text-xs uppercase tracking-wide text-ink-500">
                  <tr>
                    <th className="px-4 py-2">Raised</th><th className="px-4 py-2">Task / issue</th><th className="px-4 py-2">Store · Floor</th>
                    <th className="px-4 py-2">Priority</th><th className="px-4 py-2">Responsible</th><th className="px-4 py-2">Due</th><th className="px-4 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {issues.map((i) => (
                    <tr key={i.id} className="cursor-pointer hover:bg-ink-50" onClick={() => setSelected(i)}>
                      <td className="whitespace-nowrap px-4 py-2 tabular-nums">{i.auditDateFormatted}<span className="block text-xs text-ink-500">{i.shift === 'morning' ? 'Opening' : 'Closing'}</span></td>
                      <td className="max-w-md px-4 py-2"><p className="font-medium text-ink-900">{i.title}</p><p className="line-clamp-2 text-xs text-ink-600">{i.issue}</p><p className="text-xs text-ink-400">{i.department}</p></td>
                      <td className="px-4 py-2 text-xs">{i.locationName} · {i.floorName}</td>
                      <td className="px-4 py-2">{i.priority && <Badge tone={PRIORITY_TONE[i.priority]}>{i.priority.toUpperCase()}</Badge>}</td>
                      <td className="px-4 py-2 text-xs">{i.responsibleName ?? i.assignedDepartment ?? '—'}</td>
                      <td className={cx('whitespace-nowrap px-4 py-2 tabular-nums', i.isOverdue && 'font-semibold text-red-700')}>{i.dueDate ?? '—'}{i.isOverdue && <span className="block text-xs">Overdue</span>}</td>
                      <td className="px-4 py-2"><Badge tone={STATUS_TONE[i.actionStatus]}>{STATUS_LABEL[i.actionStatus]}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </Card>
      )}

      {selected && (
        <IssueModal
          issue={selected}
          canManage={Boolean(setup?.canVerify)}
          isAssignee={selected.responsibleEmployeeId === user?.id}
          assignees={assignees}
          onClose={() => setSelected(null)}
          onChanged={(next) => { setSelected(next); load(); toast.success('Issue updated.'); }}
        />
      )}
    </div>
  );
}

interface HistoryEntry { action: string; fromStatus: string | null; toStatus: string | null; notes: string | null; at: string; actorName: string | null }
interface Evidence { id: number; fileId: number; name: string }

function IssueModal({ issue, canManage, isAssignee, assignees, onClose, onChanged }: {
  issue: Issue; canManage: boolean; isAssignee: boolean; assignees: Assignee[]; onClose: () => void; onChanged: (i: Issue) => void;
}) {
  const toast = useToast();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [resolution, setResolution] = useState('');
  const [rejectNote, setRejectNote] = useState('');
  const [edit, setEdit] = useState({ priority: issue.priority ?? 'medium', dueDate: issue.dueDate ?? '', responsibleEmployeeId: issue.responsibleEmployeeId ? String(issue.responsibleEmployeeId) : '', correctiveAction: issue.correctiveAction });
  const [busy, setBusy] = useState(false);

  const loadDetail = useCallback(() => {
    api.get<{ history: HistoryEntry[]; evidence: Evidence[] }>(`/mall/audit-issues/${issue.id}`)
      .then((r) => { setHistory(r.history); setEvidence(r.evidence); })
      .catch((e) => toast.error(errorMessage(e)));
  }, [issue.id, toast]);
  useEffect(() => { loadDetail(); }, [loadDetail]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const next = await api.patch<Issue>(`/mall/audit-issues/${issue.id}`, body);
      onChanged(next);
      setResolution(''); setRejectNote('');
      loadDetail();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  const attach = async (file: File) => {
    setBusy(true);
    try {
      const uploaded = await api.uploadFile(file);
      const res = await api.post<{ evidence: Evidence[] }>(`/mall/checklist/items/${issue.id}/evidence`, { fileId: uploaded.id });
      setEvidence(res.evidence);
      toast.success('Evidence attached.');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  const canWork = (isAssignee || canManage) && ['open', 'in_progress', 'reopened'].includes(issue.actionStatus);

  return (
    <Modal className="touch" open onClose={onClose} size="lg" title={issue.title}
      description={`${issue.locationName} · ${issue.floorName} · ${issue.department} · raised ${issue.auditDateFormatted} by ${issue.reportedByName ?? '—'}`}>
      <div className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><p className="text-xs font-medium text-ink-500">Issue</p><p>{issue.issue}</p></div>
          <div><p className="text-xs font-medium text-ink-500">Corrective action</p><p>{issue.correctiveAction}</p></div>
          <div><p className="text-xs font-medium text-ink-500">Responsible</p><p>{issue.responsibleName ?? issue.assignedDepartment ?? '—'}</p></div>
          <div><p className="text-xs font-medium text-ink-500">Due / status</p><p className={cx(issue.isOverdue && 'font-semibold text-red-700')}>{issue.dueDate ?? '—'} · {STATUS_LABEL[issue.actionStatus]}</p></div>
          {issue.resolutionNotes && <div className="sm:col-span-2"><p className="text-xs font-medium text-ink-500">Resolution</p><p>{issue.resolutionNotes}</p></div>}
          {issue.verifiedAt && <div className="sm:col-span-2"><p className="text-xs font-medium text-ink-500">Verified</p><p>{issue.verifiedByName} · {formatDateTime(issue.verifiedAt)}</p></div>}
        </div>

        <div>
          <p className="text-xs font-medium text-ink-500">Evidence</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {evidence.length === 0 && <span className="text-xs text-ink-400">None attached</span>}
            {evidence.map((ev) => <a key={ev.id} href={fileUrl(ev.fileId)} target="_blank" rel="noreferrer" className="rounded border border-ink-200 px-2 py-1 text-xs text-brand-700 hover:underline">{ev.name}</a>)}
            {(isAssignee || canManage) && issue.actionStatus !== 'resolved' && (
              <label className="btn-secondary btn-sm cursor-pointer">
                Attach proof of fix
                <input type="file" className="hidden" accept="image/*,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void attach(f); }} />
              </label>
            )}
          </div>
        </div>

        {canWork && (
          <div className="space-y-2 rounded-md bg-ink-50 p-3">
            {issue.actionStatus !== 'in_progress' && <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => void act({ action: 'start' })}>Start work</button>}
            <Field label="What was done to fix it" required>
              <textarea className="input" rows={2} value={resolution} onChange={(e) => setResolution(e.target.value)} />
            </Field>
            <button type="button" className="btn-primary btn-sm" disabled={busy || !resolution.trim()} onClick={() => void act({ action: 'submit_for_verification', resolutionNotes: resolution })}>Submit for verification</button>
          </div>
        )}

        {canManage && issue.actionStatus === 'pending_verification' && (
          <div className="space-y-2 rounded-md bg-emerald-50 p-3">
            <p className="text-xs font-medium text-emerald-900">Check the fix on the floor before verifying.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void act({ action: 'verify' })}>Verify and close</button>
            </div>
            <Field label="Reason to reject (sends it back to the responsible person)">
              <input className="input" value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} />
            </Field>
            <button type="button" className="btn-secondary btn-sm" disabled={busy || !rejectNote.trim()} onClick={() => void act({ action: 'reject', notes: rejectNote })}>Reject fix</button>
          </div>
        )}

        {canManage && issue.actionStatus !== 'resolved' && (
          <details className="rounded-md border border-ink-200 p-3">
            <summary className="cursor-pointer text-xs font-semibold text-ink-700">Reassign or change priority / due date</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <Field label="Priority">
                <select className="input" value={edit.priority} onChange={(e) => setEdit({ ...edit, priority: e.target.value })}>
                  <option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
                </select>
              </Field>
              <Field label="Due date"><input type="date" className="input" value={edit.dueDate} onChange={(e) => setEdit({ ...edit, dueDate: e.target.value })} /></Field>
              <Field label="Responsible">
                <select className="input" value={edit.responsibleEmployeeId} onChange={(e) => setEdit({ ...edit, responsibleEmployeeId: e.target.value })}>
                  <option value="">Team only</option>{assignees.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </Field>
              <div className="sm:col-span-3"><Field label="Corrective action"><input className="input" value={edit.correctiveAction} onChange={(e) => setEdit({ ...edit, correctiveAction: e.target.value })} /></Field></div>
            </div>
            <button type="button" className="btn-primary btn-sm mt-2" disabled={busy || !edit.correctiveAction.trim()}
              onClick={() => void act({ action: 'update', priority: edit.priority, dueDate: edit.dueDate || undefined, responsibleEmployeeId: edit.responsibleEmployeeId ? Number(edit.responsibleEmployeeId) : null, correctiveAction: edit.correctiveAction })}>
              Save changes
            </button>
          </details>
        )}

        <div>
          <p className="text-xs font-medium text-ink-500">Action history</p>
          <ul className="mt-1 space-y-1 text-xs text-ink-600">
            {history.map((h, idx) => (
              <li key={idx}>{formatDateTime(h.at)} · {h.actorName ?? 'System'} · {h.action.replace(/_/g, ' ')}{h.toStatus ? ` → ${h.toStatus.replace(/_/g, ' ')}` : ''}{h.notes ? ` · ${h.notes}` : ''}</li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}
