import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, downloadFile, errorMessage, fileUrl, openFileInNewTab, printFile } from '../../lib/api';
import { cx, formatDateTime, shiftDate, todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton, StatCard, Tabs } from '../../components/ui';
import StaffGroomingChecklist from './StaffGroomingChecklist';

// ------------------------------------------------------------------ Types

type Shift = 'morning' | 'night';
type ItemStatus = 'compliant' | 'need_action' | 'na' | 'unanswered';
type Priority = 'low' | 'medium' | 'high' | 'critical';

interface Evidence { id: number; fileId: number; name: string; mimeType: string; url: string }

interface Answer {
  status: ItemStatus;
  notes: string;
  naReason: string;
  priority: Priority | null;
  assignedDepartment: string | null;
  correctiveAction: string;
  dueDate: string | null;
  responsibleEmployeeId: number | null;
}

interface AuditTask extends Answer {
  sl: number;
  sopTaskId: number | null;
  department: string;
  tag: string | null;
  title: string;
  description: string;
  itemId: number | null;
  responsibleName: string | null;
  actionStatus: string;
  resolutionNotes: string;
  verifiedByName: string | null;
  evidenceCount: number;
  evidence: Evidence[];
}

interface SectionSummary { department: string; totalTasks: number; compliant: number; needAction: number; na: number; unanswered: number; scorable: number; score: number | null; scoreLabel: string }
interface Summary { totalTasks: number; compliant: number; needAction: number; na: number; unanswered: number; answered: number; scorable: number; score: number | null; scoreLabel: string; completionPercent: number; sections: SectionSummary[] }

interface AuditResponse {
  auditDate: string;
  auditDateFormatted: string;
  shift: Shift;
  shiftLabel: { short: string; title: string };
  locationId: number | null;
  locationName: string;
  floor: { id: number; name: string; code: string };
  reportId: number | null;
  status: 'none' | 'draft' | 'submitted';
  managerId: number | null;
  managerName: string | null;
  conductedByName: string;
  submittedAt: string | null;
  lastSavedAt: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  canEdit: boolean;
  canManage: boolean;
  summary: Summary;
  tasks: AuditTask[];
}

interface Setup {
  floors: { id: number; name: string; code: string; locationId: number | null }[];
  locations: { id: number; name: string; code: string }[];
  departments: string[];
  defaultLocationId: number | null;
  canManage: boolean;
  employeeOnly: boolean;
  isAuthorisedManager?: boolean;
  managerAllowlistConfigured?: boolean;
  canConfigureManagers?: boolean;
}

interface Assignee { id: number; name: string; code: string; designation: string | null; floorName: string | null }

interface AuditListRow {
  id: number; auditDate: string; auditDateFormatted: string; shift: Shift; status: 'draft' | 'submitted';
  floorName: string; locationName: string; managerName: string | null; conductedByName: string | null;
  totalTasks: number; compliantCount: number; needActionCount: number; naCount: number; score: number | null; scoreLabel: string;
  openIssues: number; submittedAt: string | null; verifiedAt: string | null;
}

const PRIORITIES: Priority[] = ['low', 'medium', 'high', 'critical'];
const STATUS_META: Record<ItemStatus, { label: string; active: string }> = {
  compliant: { label: 'Compliant', active: 'bg-emerald-600 text-white border-emerald-600' },
  need_action: { label: 'Need Action', active: 'bg-orange-600 text-white border-orange-600' },
  na: { label: 'N/A', active: 'bg-slate-600 text-white border-slate-600' },
  unanswered: { label: 'Not answered', active: '' },
};

/** Same rule as the server: Score = Compliant ÷ (answered − N/A); nothing scorable → N/A. */
function summarize(rows: { department: string; status: ItemStatus }[]): Summary {
  const map = new Map<string, SectionSummary>();
  let compliant = 0, needAction = 0, na = 0, unanswered = 0;
  for (const r of rows) {
    const s = map.get(r.department) ?? { department: r.department, totalTasks: 0, compliant: 0, needAction: 0, na: 0, unanswered: 0, scorable: 0, score: null, scoreLabel: 'Not Scored' };
    s.totalTasks++;
    if (r.status === 'compliant') { s.compliant++; compliant++; }
    else if (r.status === 'need_action') { s.needAction++; needAction++; }
    else if (r.status === 'na') { s.na++; na++; }
    else { s.unanswered++; unanswered++; }
    map.set(r.department, s);
  }
  const score = (c: number, d: number) => (d > 0 ? Math.round((c / d) * 10000) / 100 : null);
  const label = (v: number | null) => (v === null ? 'Not Scored' : `${Number(v.toFixed(1))}%`);
  const sections = [...map.values()].map((s) => {
    const scorable = s.totalTasks - s.na - s.unanswered;
    const v = score(s.compliant, scorable);
    return { ...s, scorable, score: v, scoreLabel: label(v) };
  });
  const scorable = rows.length - na - unanswered;
  const v = score(compliant, scorable);
  return {
    totalTasks: rows.length, compliant, needAction, na, unanswered, answered: rows.length - unanswered, scorable,
    score: v, scoreLabel: label(v), completionPercent: rows.length ? Math.round(((rows.length - unanswered) / rows.length) * 1000) / 10 : 0, sections,
  };
}

function answerOf(t: AuditTask): Answer {
  return {
    status: t.status, notes: t.notes, naReason: t.naReason, priority: t.priority, assignedDepartment: t.assignedDepartment,
    correctiveAction: t.correctiveAction, dueDate: t.dueDate, responsibleEmployeeId: t.responsibleEmployeeId,
  };
}

function scoreTone(score: number | null): string {
  if (score === null) return 'text-ink-500';
  if (score >= 90) return 'text-emerald-700';
  if (score >= 75) return 'text-amber-700';
  return 'text-red-700';
}

async function runExport(kind: 'preview' | 'pdf' | 'print' | 'excel' | 'csv', reportId: number) {
  const base = `/mall/checklist/reports/${reportId}/export`;
  if (kind === 'preview') return openFileInNewTab(`${base}?format=pdf&disposition=inline`, `audit-${reportId}.pdf`);
  if (kind === 'print') return printFile(`${base}?format=pdf&disposition=inline`, `audit-${reportId}.pdf`);
  if (kind === 'pdf') return downloadFile(`${base}?format=pdf`, `audit-${reportId}.pdf`);
  if (kind === 'excel') return downloadFile(`${base}?format=excel`, `audit-${reportId}.xlsx`);
  return downloadFile(`${base}?format=csv`, `audit-${reportId}.csv`);
}

function ExportButtons({ reportId }: { reportId: number }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const go = async (kind: 'preview' | 'pdf' | 'print' | 'excel' | 'csv') => {
    setBusy(kind);
    try {
      await runExport(kind, reportId);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const btn = (kind: 'preview' | 'pdf' | 'print' | 'excel' | 'csv', label: string) => (
    <button type="button" className="btn-secondary btn-sm" disabled={busy !== null} onClick={() => void go(kind)}>
      {busy === kind ? 'Working…' : label}
    </button>
  );
  return (
    <div className="flex flex-wrap gap-2">
      {btn('preview', 'Preview Report')}
      {btn('pdf', 'Download PDF')}
      {btn('print', 'Print')}
      {btn('excel', 'Excel')}
      {btn('csv', 'CSV')}
    </div>
  );
}

// ------------------------------------------------------------------- Page

export default function DailyChecklist() {
  const [params, setParams] = useSearchParams();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [setupError, setSetupError] = useState('');
  const tab = params.get('tab') ?? 'checklist';

  useEffect(() => {
    api.get<Setup>('/mall/audit/setup').then(setSetup).catch((e) => setSetupError(errorMessage(e)));
  }, []);

  const setTab = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', value);
    setParams(next, { replace: true });
  };

  const tabs = [
    ...(setup?.isAuthorisedManager ? [{ value: 'dashboard', label: 'Audit Dashboard' }] : []),
    { value: 'checklist', label: 'Opening / Closing Checklist' },
    ...(setup && !setup.employeeOnly ? [{ value: 'grooming', label: 'Staff Grooming' }] : []),
    { value: 'history', label: 'History & Reports' },
    ...(setup?.canManage ? [{ value: 'sop', label: 'SOP Master' }] : []),
    ...(setup?.canConfigureManagers ? [{ value: 'managers', label: 'Authorised Managers (3)' }] : []),
  ];

  const effectiveTab = tabs.some((t) => t.value === tab) ? tab : 'checklist';

  return (
    <div className="space-y-4">
      <PageHeader
        title="Store Operations Audit"
        description="Morning opening and night closing SOP checklists, scored per section, with issue tracking and the official BSC audit report."
        actions={<Link to="/mall/audit-issues" className="btn-secondary btn-sm">Issues &amp; Corrective Actions</Link>}
      />
      <Tabs tabs={tabs} value={effectiveTab} onChange={setTab} />
      {setupError && <Card className="card-pad text-sm text-red-700">{setupError}</Card>}
      {!setup && !setupError && <Card className="card-pad"><Skeleton lines={6} /></Card>}
      {setup && effectiveTab === 'dashboard' && setup.isAuthorisedManager && (
        <AuditDashboard setup={setup} onOpen={(p) => { const n = new URLSearchParams(p); n.set('tab', 'checklist'); setParams(n); }} />
      )}
      {setup && effectiveTab === 'checklist' && <ChecklistWorkspace setup={setup} />}
      {setup && effectiveTab === 'grooming' && !setup.employeeOnly && <StaffGroomingChecklist setup={setup} />}
      {setup && effectiveTab === 'history' && <AuditHistory setup={setup} />}
      {setup && effectiveTab === 'sop' && setup.canManage && <SopMaster setup={setup} />}
      {setup && effectiveTab === 'managers' && setup.canConfigureManagers && <AuthorisedManagersPanel />}
    </div>
  );
}

// -------------------------------------------------------------- Dashboard

interface DashboardData {
  date: string;
  locationId: number | null;
  coverage: { floorId: number; floorName: string; morning: AuditListRow | null; night: AuditListRow | null }[];
  audits: { submitted: number; drafts: number; expected: number };
  averageScore: number | null;
  issues: { open: number; overdue: number; pendingVerification: number; critical: number; resolvedToday: number };
}

function AuditDashboard({ setup, onOpen }: { setup: Setup; onOpen: (p: Record<string, string>) => void }) {
  const [date, setDate] = useState(todayDateString());
  const [locationId, setLocationId] = useState<string>(setup.defaultLocationId ? String(setup.defaultLocationId) : '');
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setData(null);
    setError('');
    const q = new URLSearchParams({ date });
    if (locationId) q.set('locationId', locationId);
    api.get<DashboardData>(`/mall/audit/dashboard?${q}`).then(setData).catch((e) => setError(errorMessage(e)));
  }, [date, locationId]);

  const cell = (floorId: number, shift: Shift, row: AuditListRow | null) => (
    <button
      type="button"
      className="w-full rounded-md border border-ink-200 px-3 py-2 text-left hover:border-brand-400"
      onClick={() => onOpen({ date, floorId: String(floorId), shift, ...(locationId ? { locationId } : {}) })}
    >
      {row ? (
        <span className="flex items-center justify-between gap-2">
          <Badge tone={row.status === 'submitted' ? 'success' : 'warning'}>{row.status === 'submitted' ? 'Submitted' : 'Draft'}</Badge>
          <span className={cx('text-sm font-semibold tabular-nums', scoreTone(row.score))}>{row.scoreLabel}</span>
        </span>
      ) : (
        <span className="text-xs text-ink-500">Not started — open checklist</span>
      )}
      {row && row.openIssues > 0 && <span className="mt-1 block text-xs text-orange-700">{row.openIssues} open issue(s)</span>}
    </button>
  );

  return (
    <div className="space-y-4">
      <Card className="card-pad flex flex-wrap items-end gap-3">
        <Field label="Date"><input type="date" className="input" value={date} max={todayDateString()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Store">
          <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            {setup.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
      </Card>
      {error && <Card className="card-pad text-sm text-red-700">{error}</Card>}
      {!data && !error && <Card className="card-pad"><Skeleton lines={5} /></Card>}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard label="Audits submitted" value={`${data.audits.submitted} / ${data.audits.expected}`} hint={`${data.audits.drafts} in progress`} />
            <StatCard label="Average score" value={data.averageScore === null ? 'N/A' : `${Number(data.averageScore.toFixed(1))}%`} tone="success" />
            <StatCard label="Open issues" value={data.issues.open} hint={`${data.issues.critical} high / critical`} tone="warning" />
            <StatCard label="Overdue actions" value={data.issues.overdue} tone="danger" />
            <StatCard label="Pending verification" value={data.issues.pendingVerification} tone="neutral" />
          </div>
          <Card>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-ink-50 text-left text-xs uppercase tracking-wide text-ink-500">
                  <tr><th className="px-4 py-2.5">Floor</th><th className="px-4 py-2.5">Morning Opening SOP</th><th className="px-4 py-2.5">Night Closing SOP</th></tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {data.coverage.map((c) => (
                    <tr key={c.floorId}>
                      <td className="px-4 py-2.5 font-medium text-ink-800">{c.floorName}</td>
                      <td className="px-4 py-2.5">{cell(c.floorId, 'morning', c.morning)}</td>
                      <td className="px-4 py-2.5">{cell(c.floorId, 'night', c.night)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.coverage.length === 0 && <EmptyState compact title="No floors available" description="Ask an administrator to assign floors to your account." />}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

// -------------------------------------------------------------- Checklist

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; at: Date } | { kind: 'error'; message: string };

function ChecklistWorkspace({ setup }: { setup: Setup }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const auditDate = params.get('date') ?? todayDateString();
  const shift: Shift = params.get('shift') === 'night' ? 'night' : 'morning';
  const locationId = params.get('locationId') ?? (setup.defaultLocationId ? String(setup.defaultLocationId) : '');
  const floorId = params.get('floorId') ?? (setup.floors[0] ? String(setup.floors[0].id) : '');

  const [audit, setAudit] = useState<AuditResponse | null>(null);
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [managerId, setManagerId] = useState<string>('');
  const [dept, setDept] = useState('all');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [submitOpen, setSubmitOpen] = useState(false);
  const [declared, setDeclared] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');

  const dirty = useRef<Set<number>>(new Set());
  const managerDirty = useRef(false);
  const timer = useRef<number | null>(null);
  const inflight = useRef<Promise<AuditResponse | null> | null>(null);
  const ctxRef = useRef({ auditDate, shift, locationId, floorId });
  ctxRef.current = { auditDate, shift, locationId, floorId };
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const managerRef = useRef(managerId);
  managerRef.current = managerId;

  const setCtx = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    next.set('tab', 'checklist');
    for (const [k, v] of Object.entries(patch)) next.set(k, v);
    setParams(next, { replace: true });
  };

  const applyServer = useCallback((res: AuditResponse, keepLocal: boolean) => {
    setAudit(res);
    setAnswers((prev) => {
      const next: Record<number, Answer> = {};
      res.tasks.forEach((t, i) => {
        const key = t.sopTaskId ?? -(i + 1);
        next[key] = keepLocal && dirty.current.has(key) && prev[key] ? prev[key] : answerOf(t);
      });
      return next;
    });
    if (!managerDirty.current) setManagerId(res.managerId ? String(res.managerId) : '');
  }, []);

  /** Sends every pending change as a draft. Safe to call repeatedly. */
  const flush = useCallback(async (): Promise<AuditResponse | null> => {
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null; }
    if (inflight.current) await inflight.current.catch(() => null);
    if (dirty.current.size === 0 && !managerDirty.current) return null;
    const ctx = ctxRef.current;
    const keys = [...dirty.current];
    const sentAnswers = keys.map((k) => ({ k, a: answersRef.current[k] })).filter((x) => x.a && x.k > 0);
    dirty.current = new Set();
    const sentManager = managerDirty.current;
    managerDirty.current = false;
    setSave({ kind: 'saving' });
    const p = api.put<AuditResponse>('/mall/checklist/draft', {
      auditDate: ctx.auditDate,
      shift: ctx.shift,
      floorId: Number(ctx.floorId),
      locationId: ctx.locationId ? Number(ctx.locationId) : null,
      managerId: managerRef.current ? Number(managerRef.current) : null,
      items: sentAnswers.map(({ k, a }) => ({ sopTaskId: k, ...a })),
    });
    inflight.current = p;
    try {
      const res = await p;
      setSave({ kind: 'saved', at: new Date() });
      applyServer(res, true);
      return res;
    } catch (e) {
      keys.forEach((k) => dirty.current.add(k));
      if (sentManager) managerDirty.current = true;
      setSave({ kind: 'error', message: errorMessage(e) });
      return null;
    } finally {
      inflight.current = null;
    }
  }, [applyServer]);

  const schedule = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 1200);
  }, [flush]);

  // Load whenever the audit context changes (pending edits are saved first).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError('');
      if (!floorId) { setLoading(false); setLoadError('No floor is available for your account. Ask an administrator to assign a floor.'); return; }
      const q = new URLSearchParams({ date: auditDate, shift, floorId });
      if (locationId) q.set('locationId', locationId);
      try {
        const res = await api.get<AuditResponse>(`/mall/checklist?${q}`);
        if (cancelled) return;
        dirty.current = new Set();
        managerDirty.current = false;
        applyServer(res, false);
        setSave({ kind: 'idle' });
        setDeclared(false);
      } catch (e) {
        if (!cancelled) setLoadError(errorMessage(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [auditDate, shift, floorId, locationId, applyServer]);

  useEffect(() => {
    const q = new URLSearchParams();
    if (locationId) q.set('locationId', locationId);
    if (floorId) q.set('floorId', floorId);
    api.get<{ assignees: Assignee[] }>(`/mall/audit/assignees?${q}`).then((r) => setAssignees(r.assignees)).catch(() => setAssignees([]));
  }, [locationId, floorId]);

  // Never lose answers: save on tab hide and warn before closing with unsaved changes.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') void flush(); };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current.size > 0 || managerDirty.current || inflight.current) { e.preventDefault(); e.returnValue = ''; }
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      void flush();
    };
  }, [flush]);

  const changeContext = async (patch: Record<string, string>) => {
    await flush();
    // A failed save keeps its changes pending; never drop them silently by switching audits.
    if ((dirty.current.size > 0 || managerDirty.current)
      && !window.confirm('Some answers could not be saved (check your connection). Switch anyway and lose them?')) return;
    setCtx(patch);
  };

  const editable = Boolean(audit?.canEdit);
  const update = (key: number, patch: Partial<Answer>) => {
    if (!editable) return;
    setAnswers((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
    dirty.current.add(key);
    schedule();
  };

  const tasks = audit?.tasks ?? [];
  const keyOf = (t: AuditTask, i: number) => t.sopTaskId ?? -(i + 1);
  const summary = useMemo(
    () => summarize(tasks.map((t, i) => ({ department: t.department, status: answers[keyOf(t, i)]?.status ?? t.status }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, answers],
  );
  const departments = useMemo(() => [...new Set(tasks.map((t) => t.department))], [tasks]);
  const visible = tasks
    .map((t, i) => ({ t, i, key: keyOf(t, i) }))
    .filter(({ t, key }) => (dept === 'all' || t.department === dept)
      && (!onlyOpen || (answers[key]?.status ?? 'unanswered') === 'unanswered' || answers[key]?.status === 'need_action')
      && (!search.trim() || `${t.tag ?? ''} ${t.title} ${t.description}`.toLowerCase().includes(search.trim().toLowerCase())));

  const problems = useMemo(() => {
    const out: string[] = [];
    tasks.forEach((t, i) => {
      const a = answers[keyOf(t, i)];
      if (!a) return;
      const n = `#${t.sl} ${t.title}`;
      if (a.status === 'unanswered') out.push(`${n}: not answered`);
      if (a.status === 'need_action') {
        if (!a.notes.trim()) out.push(`${n}: issue description missing`);
        if (!a.priority) out.push(`${n}: priority missing`);
        if (!a.correctiveAction.trim()) out.push(`${n}: corrective action missing`);
        if (!a.dueDate) out.push(`${n}: due date missing`);
        if (!a.responsibleEmployeeId && !a.assignedDepartment?.trim()) out.push(`${n}: responsible employee or team missing`);
      }
      if (a.status === 'na' && !a.naReason.trim()) out.push(`${n}: N/A reason missing`);
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, answers]);

  const fillRest = () => {
    tasks.forEach((t, i) => {
      const k = keyOf(t, i);
      if ((answers[k]?.status ?? 'unanswered') === 'unanswered' && (dept === 'all' || t.department === dept)) update(k, { status: 'compliant' });
    });
    toast.success(dept === 'all' ? 'Unanswered tasks marked Compliant.' : `Unanswered ${dept} tasks marked Compliant.`);
  };

  const resetAnswers = () => {
    if (!window.confirm('Clear every answer on this checklist? Saved remarks and issue details will also be cleared.')) return;
    tasks.forEach((t, i) => update(keyOf(t, i), { status: 'unanswered', notes: '', naReason: '', priority: null, assignedDepartment: null, correctiveAction: '', dueDate: null, responsibleEmployeeId: null }));
  };

  const submit = async () => {
    if (!audit) return;
    setSubmitting(true);
    try {
      await flush();
      const res = await api.post<AuditResponse>('/mall/checklist', {
        auditDate, shift, floorId: Number(floorId), locationId: locationId ? Number(locationId) : null,
        managerId: managerId ? Number(managerId) : null, declaration: true,
        items: tasks.map((t, i) => ({ sopTaskId: t.sopTaskId, ...answers[keyOf(t, i)] })).filter((x) => x.sopTaskId),
      });
      dirty.current = new Set();
      applyServer(res, false);
      setSubmitOpen(false);
      toast.success(`Audit submitted. Score ${res.summary.scoreLabel}.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  const verify = async () => {
    if (!audit?.reportId) return;
    try {
      await api.post(`/mall/checklist/reports/${audit.reportId}/verify`);
      toast.success('Audit verified.');
      const q = new URLSearchParams({ date: auditDate, shift, floorId, ...(locationId ? { locationId } : {}) });
      applyServer(await api.get<AuditResponse>(`/mall/checklist?${q}`), false);
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const reopen = async () => {
    if (!audit?.reportId) return;
    try {
      await api.post(`/mall/checklist/reports/${audit.reportId}/reopen`, { reason: reopenReason });
      setReopenOpen(false);
      setReopenReason('');
      const q = new URLSearchParams({ date: auditDate, shift, floorId, ...(locationId ? { locationId } : {}) });
      applyServer(await api.get<AuditResponse>(`/mall/checklist?${q}`), false);
      toast.success('Audit reopened as a draft.');
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const uploadEvidence = async (key: number, file: File) => {
    try {
      let itemId = audit?.tasks.find((t, i) => keyOf(t, i) === key)?.itemId ?? null;
      if (!itemId) {
        dirty.current.add(key);
        const res = await flush();
        itemId = res?.tasks.find((t, i) => keyOf(t, i) === key)?.itemId ?? null;
      }
      if (!itemId) throw new Error('Save the answer for this task before attaching evidence.');
      const uploaded = await api.uploadFile(file);
      const res = await api.post<{ evidence: Evidence[] }>(`/mall/checklist/items/${itemId}/evidence`, { fileId: uploaded.id });
      setAudit((prev) => prev && ({ ...prev, tasks: prev.tasks.map((t) => (t.itemId === itemId ? { ...t, evidence: res.evidence, evidenceCount: res.evidence.length } : t)) }));
      toast.success('Evidence attached.');
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const removeEvidence = async (itemId: number, evidenceId: number) => {
    if (!window.confirm('Remove this evidence file?')) return;
    try {
      const res = await api.del<{ evidence: Evidence[] }>(`/mall/checklist/items/${itemId}/evidence/${evidenceId}`);
      setAudit((prev) => prev && ({ ...prev, tasks: prev.tasks.map((t) => (t.itemId === itemId ? { ...t, evidence: res.evidence, evidenceCount: res.evidence.length } : t)) }));
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const saveBadge = (() => {
    if (!editable) return null;
    if (save.kind === 'saving') return <span className="text-xs text-ink-500">Saving…</span>;
    if (save.kind === 'saved') return <span className="text-xs text-emerald-700">All changes saved {save.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>;
    if (save.kind === 'error') return (
      <span className="flex items-center gap-2 text-xs text-red-700">
        Not saved: {save.message}
        <button type="button" className="btn-secondary btn-sm" onClick={() => void flush()}>Retry</button>
      </span>
    );
    return audit?.lastSavedAt ? <span className="text-xs text-ink-500">Draft saved {formatDateTime(audit.lastSavedAt)}</span> : <span className="text-xs text-ink-500">Answers save automatically</span>;
  })();

  return (
    <div className="space-y-4">
      {/* Audit selection */}
      <Card className="card-pad">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <Field label="Audit type">
            <div className="inline-flex w-full rounded-md border border-ink-300 p-0.5">
              {(['morning', 'night'] as Shift[]).map((s) => (
                <button key={s} type="button" onClick={() => void changeContext({ shift: s })}
                  className={cx('flex-1 rounded px-2 py-1.5 text-xs font-semibold', shift === s ? 'bg-brand-700 text-white' : 'text-ink-600 hover:bg-ink-50')}>
                  {s === 'morning' ? 'Opening' : 'Closing'}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Audit date">
            <input type="date" className="input" value={auditDate} max={shiftDate(todayDateString(), 1)} onChange={(e) => e.target.value && void changeContext({ date: e.target.value })} />
          </Field>
          <Field label="Store">
            <select className="input" value={locationId} disabled={setup.employeeOnly} onChange={(e) => void changeContext({ locationId: e.target.value })}>
              {setup.locations.length === 0 && <option value="">No store assigned</option>}
              {setup.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <Field label="Floor">
            <select className="input" value={floorId} onChange={(e) => void changeContext({ floorId: e.target.value })}>
              {setup.floors.filter((f) => f.locationId === null || String(f.locationId) === locationId).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
          <Field label="Floor in-charge">
            <select className="input" value={managerId} disabled={!editable}
              onChange={(e) => { setManagerId(e.target.value); managerDirty.current = true; schedule(); }}>
              <option value="">Select in-charge</option>
              {assignees.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.code})</option>)}
            </select>
          </Field>
          <Field label="Conducted by">
            <input className="input bg-ink-50" readOnly value={audit?.conductedByName ?? ''} />
          </Field>
        </div>
      </Card>

      {loading && <Card className="card-pad"><Skeleton lines={8} /></Card>}
      {loadError && !loading && <Card className="card-pad text-sm text-red-700">{loadError}</Card>}

      {audit && !loading && !loadError && (
        <>
          {/* Status bar */}
          <Card className="card-pad space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-ink-900">{audit.shiftLabel.title} — {audit.floor.name}, {audit.locationName}</h2>
                <p className="text-xs text-ink-500">
                  {audit.auditDateFormatted} · Shift {audit.shiftLabel.short} ·{' '}
                  {audit.status === 'submitted'
                    ? <>Submitted {formatDateTime(audit.submittedAt)}{audit.verifiedAt ? ` · Verified by ${audit.verifiedByName}` : ' · Awaiting verification'}</>
                    : audit.status === 'draft' ? 'Draft in progress' : 'Not started'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {saveBadge}
                {audit.status === 'submitted' && audit.canManage && !audit.verifiedAt && <button type="button" className="btn-primary btn-sm" onClick={() => void verify()}>Verify audit</button>}
                {audit.status === 'submitted' && audit.canManage && <button type="button" className="btn-secondary btn-sm" onClick={() => setReopenOpen(true)}>Reopen</button>}
                {editable && <button type="button" className="btn-primary btn-sm" disabled={tasks.length === 0} onClick={() => { void flush(); setSubmitOpen(true); }}>Submit audit</button>}
              </div>
            </div>
            {audit.reportId && <ExportButtons reportId={audit.reportId} />}
            {audit.status === 'submitted' && <p className="rounded-md bg-emerald-50 px-3 py-2 text-xs text-emerald-800">This audit is submitted and locked. Issues raised in it are tracked under Issues &amp; Corrective Actions.</p>}
          </Card>

          {/* Summary */}
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatCard label="Total tasks" value={summary.totalTasks} hint={`${summary.answered} answered`} />
            <StatCard label="Compliant" value={summary.compliant} tone="success" />
            <StatCard label="Need action" value={summary.needAction} tone="warning" />
            <StatCard label="N/A" value={summary.na} tone="neutral" />
            <StatCard label={summary.unanswered > 0 ? 'Score so far' : 'Overall score'} value={<span className={scoreTone(summary.score)}>{summary.scoreLabel}</span>} hint={`${summary.compliant} of ${summary.scorable} scorable`} />
            <StatCard label="Completion" value={`${summary.completionPercent}%`} hint={`${summary.unanswered} left`} />
          </div>

          <Card>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-ink-900 text-left text-xs text-white">
                  <tr>
                    <th className="px-4 py-2">Section / Department</th>
                    <th className="px-4 py-2 text-center">Compliant / Scorable</th>
                    <th className="px-4 py-2 text-center">Issues Flagged</th>
                    <th className="px-4 py-2 text-center">Unanswered</th>
                    <th className="px-4 py-2 text-center">Section Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {summary.sections.map((s) => (
                    <tr key={s.department} className={cx('cursor-pointer hover:bg-ink-50', dept === s.department && 'bg-brand-50')} onClick={() => setDept(dept === s.department ? 'all' : s.department)}>
                      <td className="px-4 py-2 font-medium text-ink-800">{s.department}</td>
                      <td className="px-4 py-2 text-center tabular-nums">{s.compliant} / {s.scorable}</td>
                      <td className={cx('px-4 py-2 text-center tabular-nums', s.needAction > 0 && 'font-semibold text-orange-700')}>{s.needAction}</td>
                      <td className="px-4 py-2 text-center tabular-nums text-ink-500">{s.unanswered}</td>
                      <td className={cx('px-4 py-2 text-center font-semibold tabular-nums', scoreTone(s.score))}>{s.scoreLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Filters + bulk actions */}
          <Card className="card-pad flex flex-wrap items-end gap-3">
            <Field label="Department">
              <select className="input" value={dept} onChange={(e) => setDept(e.target.value)}>
                <option value="all">All departments ({tasks.length})</option>
                {departments.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </Field>
            <Field label="Search tasks">
              <input className="input" placeholder="Brand, area or keyword" value={search} onChange={(e) => setSearch(e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 pb-2 text-xs font-medium text-ink-700">
              <input type="checkbox" className="h-4 w-4 accent-brand-700" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />
              Only unanswered / need action
            </label>
            {editable && (
              <div className="ml-auto flex gap-2 pb-0.5">
                <button type="button" className="btn-secondary btn-sm" onClick={fillRest}>Mark rest Compliant</button>
                <button type="button" className="btn-secondary btn-sm" onClick={resetAnswers}>Reset answers</button>
              </div>
            )}
          </Card>

          {/* Task rows */}
          {tasks.length === 0 && <Card><EmptyState title="No SOP tasks for this floor and shift" description="An administrator can add tasks in SOP Master." /></Card>}
          <div className="space-y-2">
            {visible.map(({ t, key }) => {
              const a = answers[key] ?? answerOf(t);
              return (
                <Card key={key} className={cx('card-pad', a.status === 'need_action' && 'border-l-4 border-l-orange-500', a.status === 'unanswered' && editable && 'border-l-4 border-l-ink-200')}>
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">#{t.sl} · {t.department}</p>
                      <p className="mt-0.5 text-sm font-semibold text-ink-900">{t.tag && <span className="text-ink-500">[{t.tag}] </span>}{t.title}</p>
                      {t.description && <p className="mt-1 text-sm leading-relaxed text-ink-600">{t.description}</p>}
                    </div>
                    <div className="flex shrink-0 gap-1.5" role="radiogroup" aria-label={`Result for task ${t.sl}`}>
                      {(['compliant', 'need_action', 'na'] as ItemStatus[]).map((s) => (
                        <button key={s} type="button" role="radio" aria-checked={a.status === s} disabled={!editable}
                          onClick={() => update(key, { status: a.status === s ? 'unanswered' : s })}
                          className={cx('rounded-md border px-3 py-1.5 text-xs font-semibold transition', a.status === s ? STATUS_META[s].active : 'border-ink-300 text-ink-600 hover:bg-ink-50', !editable && 'cursor-default')}>
                          {STATUS_META[s].label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {a.status === 'need_action' && (
                    <div className="mt-3 grid gap-3 rounded-md bg-orange-50 p-3 sm:grid-cols-2 lg:grid-cols-3">
                      <div className="sm:col-span-2 lg:col-span-3">
                        <Field label="Issue description" required>
                          <textarea className="input" rows={2} disabled={!editable} value={a.notes} onChange={(e) => update(key, { notes: e.target.value })} placeholder="What is wrong, where, and how serious" />
                        </Field>
                      </div>
                      <Field label="Priority" required>
                        <select className="input" disabled={!editable} value={a.priority ?? ''} onChange={(e) => update(key, { priority: (e.target.value || null) as Priority | null })}>
                          <option value="">Select</option>
                          {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
                        </select>
                      </Field>
                      <Field label="Responsible employee">
                        <select className="input" disabled={!editable} value={a.responsibleEmployeeId ?? ''} onChange={(e) => update(key, { responsibleEmployeeId: e.target.value ? Number(e.target.value) : null })}>
                          <option value="">Select employee</option>
                          {assignees.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}
                        </select>
                      </Field>
                      <Field label="Assigned team" hint="Needed if no employee is selected">
                        <input className="input" disabled={!editable} value={a.assignedDepartment ?? ''} onChange={(e) => update(key, { assignedDepartment: e.target.value })} placeholder="e.g. Maintenance" />
                      </Field>
                      <div className="sm:col-span-2">
                        <Field label="Corrective action" required>
                          <input className="input" disabled={!editable} value={a.correctiveAction} onChange={(e) => update(key, { correctiveAction: e.target.value })} placeholder="What must be done to fix it" />
                        </Field>
                      </div>
                      <Field label="Due date" required>
                        <input type="date" className="input" disabled={!editable} min={auditDate} value={a.dueDate ?? ''} onChange={(e) => update(key, { dueDate: e.target.value || null })} />
                      </Field>
                      {!editable && <p className="text-xs text-ink-600 sm:col-span-2 lg:col-span-3">Action status: <strong>{t.actionStatus.replace(/_/g, ' ')}</strong>{t.resolutionNotes && ` — ${t.resolutionNotes}`}</p>}
                    </div>
                  )}

                  {a.status === 'na' && (
                    <div className="mt-3">
                      <Field label="Reason for N/A" required>
                        <input className="input" disabled={!editable} value={a.naReason} onChange={(e) => update(key, { naReason: e.target.value })} placeholder="Why this task does not apply today" />
                      </Field>
                    </div>
                  )}

                  {a.status === 'compliant' && (editable || a.notes) && (
                    <div className="mt-3">
                      <input className="input text-sm" disabled={!editable} value={a.notes} onChange={(e) => update(key, { notes: e.target.value })} placeholder="Remarks (optional)" />
                    </div>
                  )}

                  {(a.status === 'need_action' || t.evidence.length > 0) && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {t.evidence.map((ev) => (
                        <span key={ev.id} className="inline-flex items-center gap-1.5 rounded border border-ink-200 bg-white px-2 py-1 text-xs">
                          <a href={fileUrl(ev.fileId)} target="_blank" rel="noreferrer" className="text-brand-700 hover:underline">{ev.name}</a>
                          {editable && t.itemId && <button type="button" aria-label={`Remove ${ev.name}`} className="text-ink-400 hover:text-red-600" onClick={() => void removeEvidence(t.itemId!, ev.id)}>×</button>}
                        </span>
                      ))}
                      {editable && a.status === 'need_action' && (
                        <label className="btn-secondary btn-sm cursor-pointer">
                          Attach photo / document
                          <input type="file" className="hidden" accept="image/*,application/pdf" capture="environment"
                            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadEvidence(key, f); }} />
                        </label>
                      )}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        </>
      )}

      <Modal open={submitOpen} onClose={() => setSubmitOpen(false)} title="Submit audit" size="lg"
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setSubmitOpen(false)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={!declared || problems.length > 0 || submitting} onClick={() => void submit()}>
              {submitting ? 'Submitting…' : 'Submit and lock audit'}
            </button>
          </>
        }>
        <div className="space-y-3 text-sm">
          <p>Score: <strong className={scoreTone(summary.score)}>{summary.scoreLabel}</strong> · {summary.compliant} compliant, {summary.needAction} need action, {summary.na} N/A of {summary.totalTasks} tasks.</p>
          {problems.length > 0 ? (
            <div className="rounded-md bg-red-50 p-3 text-red-800">
              <p className="font-semibold">Fix these before submitting ({problems.length}):</p>
              <ul className="mt-1 max-h-56 list-disc overflow-y-auto pl-5 text-xs">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          ) : (
            <p className="text-emerald-700">Every task is answered and every issue is fully described.</p>
          )}
          <label className="flex items-start gap-2.5 rounded-md bg-amber-50 p-3 text-xs font-medium text-amber-950">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-700" checked={declared} onChange={(e) => setDeclared(e.target.checked)} />
            I confirm I personally inspected every task on this floor for this shift and the answers recorded are accurate. After submission the audit is locked.
          </label>
        </div>
      </Modal>

      <Modal open={reopenOpen} onClose={() => setReopenOpen(false)} title="Reopen submitted audit"
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setReopenOpen(false)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={reopenReason.trim().length < 5} onClick={() => void reopen()}>Reopen as draft</button>
          </>
        }>
        <Field label="Reason (recorded in the audit log)" required>
          <textarea className="input" rows={3} value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- History

interface ReportDetail {
  id: number; status: string; auditDate: string; auditDateFormatted: string; shift: Shift; locationName: string; floorName: string;
  conductedByName: string; inChargeName: string | null; submittedAt: string | null; verifiedByName: string | null; verifiedAt: string | null;
  summary: Summary;
  items: (AuditTask & { history: { action: string; fromStatus: string | null; toStatus: string | null; notes: string | null; at: string; actorName: string | null }[] })[];
}

function AuditHistory({ setup }: { setup: Setup }) {
  const [from, setFrom] = useState(shiftDate(todayDateString(), -6));
  const [to, setTo] = useState(todayDateString());
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [shift, setShift] = useState('');
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<AuditListRow[] | null>(null);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<ReportDetail | null>(null);

  useEffect(() => {
    setRows(null);
    setError('');
    const q = new URLSearchParams({ fromDate: from, toDate: to });
    if (locationId) q.set('locationId', locationId);
    if (floorId) q.set('floorId', floorId);
    if (shift) q.set('shift', shift);
    if (status) q.set('status', status);
    api.get<{ reports: AuditListRow[] }>(`/mall/checklist/reports?${q}`).then((r) => setRows(r.reports)).catch((e) => setError(errorMessage(e)));
  }, [from, to, locationId, floorId, shift, status]);

  const preset = (days: number) => { setFrom(shiftDate(todayDateString(), -days)); setTo(todayDateString()); };
  const open = async (id: number) => {
    try { setDetail(await api.get<ReportDetail>(`/mall/checklist/reports/${id}`)); } catch (e) { setError(errorMessage(e)); }
  };

  const avg = rows && rows.filter((r) => r.status === 'submitted' && r.score !== null);

  return (
    <div className="space-y-4">
      <Card className="card-pad space-y-3">
        <div className="flex flex-wrap gap-2">
          {[['Today', 0], ['Last 7 days', 6], ['Last 30 days', 29]].map(([l, d]) => (
            <button key={String(l)} type="button" className="btn-secondary btn-sm" onClick={() => preset(Number(d))}>{l}</button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="From"><input type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Store">
            <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All my stores</option>
              {setup.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <Field label="Floor">
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">All floors</option>
              {setup.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
          <Field label="Audit type">
            <select className="input" value={shift} onChange={(e) => setShift(e.target.value)}>
              <option value="">Opening & closing</option><option value="morning">Opening</option><option value="night">Closing</option>
            </select>
          </Field>
          <Field label="Status">
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option><option value="submitted">Submitted</option><option value="draft">Draft</option>
            </select>
          </Field>
        </div>
      </Card>
      {error && <Card className="card-pad text-sm text-red-700">{error}</Card>}
      {!rows && !error && <Card className="card-pad"><Skeleton lines={6} /></Card>}
      {rows && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-2.5 text-xs text-ink-500">
            <span>{rows.length} audit(s)</span>
            {avg && avg.length > 0 && <span>Average submitted score: <strong>{Number((avg.reduce((s, r) => s + (r.score ?? 0), 0) / avg.length).toFixed(1))}%</strong></span>}
          </div>
          {rows.length === 0 ? <EmptyState compact title="No audits in this period" /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-ink-50 text-left text-xs uppercase tracking-wide text-ink-500">
                  <tr>
                    <th className="px-4 py-2">Date</th><th className="px-4 py-2">Store / Floor</th><th className="px-4 py-2">Type</th>
                    <th className="px-4 py-2">In-charge</th><th className="px-4 py-2 text-center">C / NA / N/A</th>
                    <th className="px-4 py-2 text-center">Score</th><th className="px-4 py-2 text-center">Open issues</th><th className="px-4 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {rows.map((r) => (
                    <tr key={r.id} className="cursor-pointer hover:bg-ink-50" onClick={() => void open(r.id)}>
                      <td className="px-4 py-2 tabular-nums">{r.auditDateFormatted}</td>
                      <td className="px-4 py-2">{r.locationName} · {r.floorName}</td>
                      <td className="px-4 py-2">{r.shift === 'morning' ? 'Opening' : 'Closing'}</td>
                      <td className="px-4 py-2">{r.managerName ?? '—'}</td>
                      <td className="px-4 py-2 text-center tabular-nums">{r.compliantCount} / {r.needActionCount} / {r.naCount}</td>
                      <td className={cx('px-4 py-2 text-center font-semibold tabular-nums', scoreTone(r.score))}>{r.scoreLabel}</td>
                      <td className={cx('px-4 py-2 text-center tabular-nums', r.openIssues > 0 && 'font-semibold text-orange-700')}>{r.openIssues}</td>
                      <td className="px-4 py-2">
                        <Badge tone={r.status === 'submitted' ? (r.verifiedAt ? 'success' : 'info') : 'warning'}>
                          {r.status === 'submitted' ? (r.verifiedAt ? 'Verified' : 'Submitted') : 'Draft'}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} size="xl"
        title={detail ? `${detail.shift === 'morning' ? 'Morning Opening' : 'Night Closing'} SOP — ${detail.floorName}, ${detail.locationName}` : ''}
        description={detail ? `${detail.auditDateFormatted} · Conducted by ${detail.conductedByName}${detail.inChargeName ? ` · In-charge ${detail.inChargeName}` : ''}` : undefined}>
        {detail && (
          <div className="space-y-4">
            <ExportButtons reportId={detail.id} />
            <p className="text-sm">
              Total {detail.summary.totalTasks} · <span className="text-emerald-700">Compliant {detail.summary.compliant}</span> ·{' '}
              <span className="text-orange-700">Need action {detail.summary.needAction}</span> · N/A {detail.summary.na} ·{' '}
              <strong className={scoreTone(detail.summary.score)}>Score {detail.summary.scoreLabel}</strong>
            </p>
            <div className="max-h-[60vh] divide-y divide-ink-100 overflow-y-auto rounded border border-ink-200">
              {detail.items.map((it) => (
                <div key={it.sl} className="p-3 text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-brand-700">#{it.sl} · {it.department}</p>
                      <p className="font-medium text-ink-900">{it.tag && <span className="text-ink-500">[{it.tag}] </span>}{it.title}</p>
                    </div>
                    <span className={cx('shrink-0 text-xs font-bold', it.status === 'compliant' ? 'text-emerald-700' : it.status === 'need_action' ? 'text-orange-700' : 'text-ink-500')}>
                      {STATUS_META[it.status].label.toUpperCase()}
                    </span>
                  </div>
                  {it.status === 'need_action' && (
                    <p className="mt-1 text-xs text-orange-800">
                      {it.notes} · Priority {it.priority?.toUpperCase()} · {it.responsibleName ?? it.assignedDepartment} · Due {it.dueDate} · {it.actionStatus.replace(/_/g, ' ')}
                      {it.correctiveAction && <><br />Corrective action: {it.correctiveAction}</>}
                      {it.resolutionNotes && <><br />Resolution: {it.resolutionNotes}</>}
                    </p>
                  )}
                  {it.status === 'na' && it.naReason && <p className="mt-1 text-xs text-ink-600">N/A reason: {it.naReason}</p>}
                  {it.status === 'compliant' && it.notes && <p className="mt-1 text-xs text-ink-600">Remarks: {it.notes}</p>}
                  {it.evidence.length > 0 && (
                    <p className="mt-1 flex flex-wrap gap-2 text-xs">{it.evidence.map((ev) => <a key={ev.id} href={fileUrl(ev.fileId)} target="_blank" rel="noreferrer" className="text-brand-700 hover:underline">{ev.name}</a>)}</p>
                  )}
                  {it.history.length > 0 && (
                    <details className="mt-1 text-xs text-ink-500">
                      <summary className="cursor-pointer">History ({it.history.length})</summary>
                      <ul className="mt-1 space-y-0.5">
                        {it.history.map((h, i) => <li key={i}>{formatDateTime(h.at)} · {h.actorName ?? 'System'} · {h.action.replace(/_/g, ' ')}{h.toStatus ? ` → ${h.toStatus.replace(/_/g, ' ')}` : ''}{h.notes ? ` · ${h.notes}` : ''}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

// -------------------------------------------------------------- SOP Master

interface SopTask {
  id: number; title: string; tag: string | null; description: string; department: string; shift: 'morning' | 'night' | 'both';
  floorId: number | null; floorName: string; locationId: number | null; locationName: string; sortOrder: number; isActive: boolean; version: number;
}

const EMPTY_TASK = { title: '', tag: '', description: '', department: '', shift: 'morning' as SopTask['shift'], floorId: '', locationId: '', sortOrder: '1', isActive: true };

function SopMaster({ setup }: { setup: Setup }) {
  const toast = useToast();
  const [tasks, setTasks] = useState<SopTask[] | null>(null);
  const [error, setError] = useState('');
  const [shift, setShift] = useState('');
  const [dept, setDept] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<{ id: number | null; form: typeof EMPTY_TASK } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    const q = new URLSearchParams({ includeInactive: String(showInactive) });
    if (shift) q.set('shift', shift);
    if (dept) q.set('department', dept);
    api.get<{ tasks: SopTask[] }>(`/mall/sop-tasks?${q}`).then((r) => setTasks(r.tasks)).catch((e) => setError(errorMessage(e)));
  }, [shift, dept, showInactive]);
  useEffect(() => { setTasks(null); load(); }, [load]);

  const departments = useMemo(() => [...new Set([...setup.departments, ...(tasks ?? []).map((t) => t.department)])], [setup.departments, tasks]);

  const save = async () => {
    if (!editing) return;
    const f = editing.form;
    const payload = {
      title: f.title.trim(), tag: f.tag.trim() || null, description: f.description.trim(), department: f.department.trim(), shift: f.shift,
      floorId: f.floorId ? Number(f.floorId) : null, locationId: f.locationId ? Number(f.locationId) : null,
      sortOrder: Number(f.sortOrder) || 1, isActive: f.isActive,
    };
    setSaving(true);
    try {
      if (editing.id) await api.patch(`/mall/sop-tasks/${editing.id}`, payload);
      else await api.post('/mall/sop-tasks', payload);
      toast.success(editing.id ? 'Task updated. Submitted audits keep their original wording.' : 'Task added.');
      setEditing(null);
      load();
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  };

  const toggle = async (t: SopTask) => {
    try { await api.patch(`/mall/sop-tasks/${t.id}`, { isActive: !t.isActive }); load(); } catch (e) { toast.error(errorMessage(e)); }
  };

  const set = (patch: Partial<typeof EMPTY_TASK>) => setEditing((e) => e && ({ ...e, form: { ...e.form, ...patch } }));

  return (
    <div className="space-y-4">
      <Card className="card-pad flex flex-wrap items-end gap-3">
        <Field label="Shift">
          <select className="input" value={shift} onChange={(e) => setShift(e.target.value)}>
            <option value="">All</option><option value="morning">Opening</option><option value="night">Closing</option>
          </select>
        </Field>
        <Field label="Department">
          <select className="input" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </Field>
        <label className="flex items-center gap-2 pb-2 text-xs font-medium text-ink-700">
          <input type="checkbox" className="h-4 w-4 accent-brand-700" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive
        </label>
        <button type="button" className="btn-primary btn-sm ml-auto" onClick={() => setEditing({ id: null, form: { ...EMPTY_TASK, department: dept || departments[0] || '' } })}>Add SOP task</button>
      </Card>
      {error && <Card className="card-pad text-sm text-red-700">{error}</Card>}
      {!tasks && !error && <Card className="card-pad"><Skeleton lines={8} /></Card>}
      {tasks && (
        <Card>
          <div className="border-b border-ink-100 px-4 py-2.5 text-xs text-ink-500">{tasks.length} task(s). Edits apply to new and draft audits; submitted audits keep the wording they were completed with.</div>
          {tasks.length === 0 ? <EmptyState compact title="No tasks match these filters" /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-ink-50 text-left text-xs uppercase tracking-wide text-ink-500">
                  <tr><th className="px-4 py-2">Order</th><th className="px-4 py-2">Task</th><th className="px-4 py-2">Department</th><th className="px-4 py-2">Shift</th><th className="px-4 py-2">Applies to</th><th className="px-4 py-2">Ver.</th><th className="px-4 py-2" /></tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {tasks.map((t) => (
                    <tr key={t.id} className={cx(!t.isActive && 'opacity-60')}>
                      <td className="px-4 py-2 tabular-nums">{t.sortOrder}</td>
                      <td className="max-w-md px-4 py-2"><p className="font-medium text-ink-900">{t.tag && <span className="text-ink-500">[{t.tag}] </span>}{t.title}</p><p className="line-clamp-2 text-xs text-ink-500">{t.description}</p></td>
                      <td className="px-4 py-2">{t.department}</td>
                      <td className="px-4 py-2">{t.shift === 'both' ? 'Both' : t.shift === 'morning' ? 'Opening' : 'Closing'}</td>
                      <td className="px-4 py-2 text-xs">{t.locationName} · {t.floorName}</td>
                      <td className="px-4 py-2 tabular-nums">v{t.version}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right">
                        <button type="button" className="btn-secondary btn-sm mr-1.5" onClick={() => setEditing({ id: t.id, form: { title: t.title, tag: t.tag ?? '', description: t.description, department: t.department, shift: t.shift, floorId: t.floorId ? String(t.floorId) : '', locationId: t.locationId ? String(t.locationId) : '', sortOrder: String(t.sortOrder), isActive: t.isActive } })}>Edit</button>
                        <button type="button" className="btn-secondary btn-sm" onClick={() => void toggle(t)}>{t.isActive ? 'Deactivate' : 'Activate'}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      <Modal open={Boolean(editing)} onClose={() => setEditing(null)} title={editing?.id ? 'Edit SOP task' : 'Add SOP task'} size="lg"
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
            <button type="button" className="btn-primary" disabled={saving || !editing || editing.form.title.trim().length < 3 || editing.form.department.trim().length < 2} onClick={() => void save()}>{saving ? 'Saving…' : 'Save task'}</button>
          </>
        }>
        {editing && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2"><Field label="Task title" required><input className="input" value={editing.form.title} onChange={(e) => set({ title: e.target.value })} /></Field></div>
            <Field label="Tag" hint="Shown in brackets, e.g. Brand: Levi's"><input className="input" value={editing.form.tag} onChange={(e) => set({ tag: e.target.value })} /></Field>
            <Field label="Department / section" required>
              <input className="input" list="sop-departments" value={editing.form.department} onChange={(e) => set({ department: e.target.value })} />
              <datalist id="sop-departments">{departments.map((d) => <option key={d} value={d} />)}</datalist>
            </Field>
            <div className="sm:col-span-2"><Field label="Standard operating procedure"><textarea className="input" rows={4} value={editing.form.description} onChange={(e) => set({ description: e.target.value })} /></Field></div>
            <Field label="Checklist">
              <select className="input" value={editing.form.shift} onChange={(e) => set({ shift: e.target.value as SopTask['shift'] })}>
                <option value="morning">Opening</option><option value="night">Closing</option><option value="both">Both</option>
              </select>
            </Field>
            <Field label="Display order"><input type="number" min={1} max={999} className="input" value={editing.form.sortOrder} onChange={(e) => set({ sortOrder: e.target.value })} /></Field>
            <Field label="Store">
              <select className="input" value={editing.form.locationId} onChange={(e) => set({ locationId: e.target.value })}>
                <option value="">All stores</option>{setup.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
            <Field label="Floor">
              <select className="input" value={editing.form.floorId} onChange={(e) => set({ floorId: e.target.value })}>
                <option value="">All floors</option>{setup.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-brand-700" checked={editing.form.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> Active</label>
          </div>
        )}
      </Modal>
    </div>
  );
}

// ------------------------------------------------ Authorised Managers (3 Slots)

interface ManagerSlotResponse {
  maxManagers: number;
  isCurrentUserAuthorisedManager: boolean;
  canConfigure: boolean;
  envOverrideCodes: string[];
  managers: {
    slotNumber: number;
    employeeId: number;
    employeeCode: string;
    fullName: string;
    email: string | null;
    designation: string | null;
    locationName: string | null;
  }[];
}

function AuthorisedManagersPanel() {
  const toast = useToast();
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [slots, setSlots] = useState<[string, string, string]>(['', '', '']);
  const [envCodes, setEnvCodes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [mgrRes, empRes] = await Promise.all([
        api.get<ManagerSlotResponse>('/mall/audit/managers'),
        api.get<{ assignees: Assignee[] }>('/mall/audit/assignees'),
      ]);
      const next: [string, string, string] = ['', '', ''];
      mgrRes.managers.forEach((m, idx) => {
        if (idx < 3) next[idx] = String(m.employeeId);
      });
      setSlots(next);
      setEnvCodes(mgrRes.envOverrideCodes ?? []);
      setAssignees(empRes.assignees ?? []);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      const employeeIds = slots.map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0);
      await api.put('/mall/audit/managers', { employeeIds });
      toast.success('Authorised audit managers updated (max 3 accounts).');
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Card className="card-pad"><Skeleton lines={4} /></Card>;

  return (
    <Card className="card-pad space-y-4">
      <div>
        <h2 className="text-base font-semibold text-ink-900">Authorised Audit Managers (3 Slots)</h2>
        <p className="mt-1 text-xs text-ink-500">
          Only the 3 configured manager accounts below can view the consolidated section-wise audit dashboard, inspect other employees&apos; submitted reports, and verify/reopen audits. Enforced on both backend APIs and the UI.
        </p>
        {envCodes.length > 0 && (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Environment override active (`SOP_AUDIT_MANAGER_CODES`): <strong>{envCodes.join(', ')}</strong>
          </p>
        )}
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {[0, 1, 2].map((idx) => (
          <Field key={idx} label={`Authorised Manager ${idx + 1}`}>
            <select
              className="input"
              value={slots[idx]}
              onChange={(e) => {
                const copy: [string, string, string] = [...slots] as [string, string, string];
                copy[idx] = e.target.value;
                setSlots(copy);
              }}
            >
              <option value="">— Empty slot —</option>
              {assignees.map((emp) => (
                <option key={emp.id} value={String(emp.id)}>
                  {emp.name} ({emp.code}){emp.designation ? ` · ${emp.designation}` : ''}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button type="button" className="btn-primary btn-sm" disabled={saving} onClick={save}>
          {saving ? 'Saving…' : 'Save Authorised Managers'}
        </button>
      </div>
    </Card>
  );
}
