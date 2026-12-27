import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadFile, errorMessage } from '../lib/api';
import { cx, todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, EmptyState, Field, Modal, PageHeader, Skeleton, StatCard, StatusBadge } from '../components/ui';

type Mark = 'present' | 'half' | 'absent' | 'leave' | 'off' | 'notMarked';
interface Person { id: number; code: string; name: string; designation: string | null; mark: Mark }

/** The people of one department, or of a store who are in no department of it. */
interface Team extends Record<Mark, number> {
  departmentName: string;
  locationId: number;
  locationName: string;
  locationCode: string;
  totalStaff: number;
  groomingChecked: number;
  people: Person[];
}

interface DepartmentRow extends Team {
  departmentId: number;
  hasStockEntry: boolean;
  inward: number;
  outward: number;
  damaged: number;
  hasSopSubmissions: boolean;
  sopPercent: number;
  tasksTotal: number;
  tasksPending: number;
  tasksOverdue: number;
  openIssues: number;
  criticalIssues: number;
  pendingQueries: number;
  eodStatus: string;
}

type Missing = 'notSubmitted' | 'incompleteAttendance' | 'pendingSops' | 'missingStock' | 'criticalIssues';

interface Payload {
  date: string;
  authorizedLocations: { id: number; name: string; code: string }[];
  storeSummary: Record<
    | 'totalDepartments' | 'totalAssignedEmployees' | 'totalPresent' | 'totalHalf' | 'totalAbsent' | 'totalLeave' | 'totalOff' | 'totalNotMarked' | 'groomingChecked'
    | 'totalStockInward' | 'totalCartonsReceived' | 'totalCartonsOpened' | 'totalOutwardStock' | 'totalDamagedStock' | 'averageSopCompletion'
    | 'totalTasks' | 'pendingTasks' | 'overdueTasks' | 'totalOpenIssues' | 'totalUnresolvedQueries', number>;
  departments: DepartmentRow[];
  otherStaff: Team[];
  missingReports: Record<Missing, { departmentId: number }[]>;
  storeComparison: { locationId: number; locationName: string; totalDepartments: number; submittedCount: number; totalStaff: number; present: number; inward: number; openIssues: number }[];
}

interface Listed { no: string; title: string; status: string; raisedBy: string }
interface Details {
  reports: { id: number; eodNo: string; status: string; section: string | null; supervisorName: string; supervisorRemarks: string | null; reviewNote: string | null }[];
  live: {
    stock: { hasRecord: boolean } & Record<'openingBalance' | 'inwardQty' | 'cartonsReceived' | 'cartonsOpened' | 'outwardQty' | 'damagedQty' | 'closingStock', number | null>;
    sop: { hasSubmissions: boolean; total: number; completed: number; notCompleted: number; pending: number; completionPercent: number };
    issues: { items: Listed[] };
    queries: { items: Listed[] };
  } | null;
  tasks: { id: number; no: string; title: string; status: string; due: string | null; people: string | null }[];
  openSops: { id: number; title: string; status: string; person: string }[];
  revisions: { id: number; eodNo: string; revisionNo: number; action: string; actorName: string; reason: string | null }[];
}

const MARKS: { key: Mark; label: string; tone: string }[] = [
  { key: 'present', label: 'Present', tone: 'text-emerald-700' },
  { key: 'half', label: 'Half day', tone: 'text-amber-700' },
  { key: 'absent', label: 'Absent', tone: 'text-red-700' },
  { key: 'leave', label: 'Leave', tone: 'text-amber-700' },
  { key: 'off', label: 'Off', tone: 'text-ink-700' },
  { key: 'notMarked', label: 'Not marked', tone: 'text-ink-700' },
];
/** The people somebody has to follow up on come first. */
const PEOPLE_ORDER: Mark[] = ['absent', 'half', 'leave', 'off', 'notMarked', 'present'];
const MISSING: { key: Missing; label: string }[] = [
  { key: 'notSubmitted', label: 'Report not sent' },
  { key: 'incompleteAttendance', label: 'Attendance not complete' },
  { key: 'pendingSops', label: 'SOPs not finished' },
  { key: 'missingStock', label: 'No stock entry' },
  { key: 'criticalIssues', label: 'Critical issues' },
];
const isDepartment = (t: Team): t is DepartmentRow => 'departmentId' in t;
const rowKey = (t: Team) => (isDepartment(t) ? `d${t.departmentId}` : `o${t.locationId}-${t.departmentName}`);

function ReportStatus({ status }: { status: string }) {
  return status === 'not_submitted' ? <Badge tone="danger" className="shrink-0 whitespace-nowrap">Not sent</Badge> : <StatusBadge status={status} className="shrink-0 whitespace-nowrap" />;
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-ink-900">{title}</h3>
      {children}
    </section>
  );
}

function Facts({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label}><dt className="text-xs text-ink-600">{label}</dt><dd className="font-medium tabular-nums text-ink-900">{value}</dd></div>
      ))}
    </dl>
  );
}

function Lines({ items, empty }: { items: { key: string | number; title: string; note: string; status: string }[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-ink-600">{empty}</p>;
  return (
    <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
      {items.map((i) => (
        <li key={i.key} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]"><span className="text-ink-900">{i.title}</span>{i.note && <span className="block text-xs text-ink-600">{i.note}</span>}</span>
          <StatusBadge status={i.status} className="shrink-0" />
        </li>
      ))}
    </ul>
  );
}

export default function ConsolidatedEodDashboard() {
  useDocumentTitle('End of Day');
  const { toast } = useToast();

  const [date, setDate] = useState(() => todayDateString());
  const [locationId, setLocationId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<Payload | null>(null);
  const [only, setOnly] = useState<Missing | null>(null);
  const [target, setTarget] = useState<Team | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.get<Payload>(`/consolidated-eod/dashboard?date=${date}${locationId ? `&locationId=${locationId}` : ''}`));
    } catch (err) {
      setData(null);
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [date, locationId]);

  useEffect(() => { void load(); }, [load]);

  const targetId = target && isDepartment(target) ? target.departmentId : null;
  useEffect(() => {
    setDetails(null);
    setNote('');
    if (!targetId) return;
    let current = true;
    api.get<Details>(`/consolidated-eod/department/${targetId}?date=${date}`)
      .then((res) => { if (current) setDetails(res); })
      .catch((err) => { if (current) { toast(errorMessage(err), 'error'); setTarget(null); } });
    return () => { current = false; };
  }, [targetId, date, toast]);

  const download = async (path: string, name: string) => {
    setBusy(true);
    try { await downloadFile(path, name); } catch (err) { toast(errorMessage(err), 'error'); } finally { setBusy(false); }
  };

  const review = async (id: number, status: 'approved' | 'rejected' | 'revision_requested') => {
    if (status !== 'approved' && !note.trim()) { toast('Write the reason in the note first.', 'error'); return; }
    setBusy(true);
    try {
      await api.post(`/department-eod/${id}/review`, { status, note: note.trim() || null });
      toast({ approved: 'Report approved.', rejected: 'Report rejected.', revision_requested: 'Sent back for corrections.' }[status], 'success');
      setTarget(null);
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const s = data?.storeSummary;
  const chosen = only && data ? new Set(data.missingReports[only].map((d) => d.departmentId)) : null;
  const rows: Team[] = data ? [...data.departments.filter((d) => !chosen || chosen.has(d.departmentId)), ...(chosen ? [] : data.otherStaff)]
    // Departments without employees are the least interesting ones.
    .sort((a, b) => Number(b.totalStaff > 0) - Number(a.totalStaff > 0)) : [];
  const manyStores = (data?.storeComparison.length ?? 0) > 1;

  return (
    <div className="space-y-4">
      <PageHeader
        title="End of Day"
        description="Attendance, stock, SOPs, tasks, issues and the report of every department for one day."
        actions={
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <input type="date" className="input min-h-11 flex-1 sm:w-40 sm:flex-none" value={date} max={todayDateString()} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Date" />
            <select className="input min-h-11 flex-1 sm:w-44 sm:flex-none" value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Store">
              <option value="">All stores</option>
              {(data?.authorizedLocations ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            <button type="button" className="btn-primary min-h-11" disabled={busy || !data} onClick={() => void download(`/consolidated-eod/pdf?date=${date}${locationId ? `&locationId=${locationId}` : ''}`, `end-of-day-${date}.pdf`)}>
              Download PDF
            </button>
          </div>
        }
      />

      {error && <div role="alert"><Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card></div>}

      {loading && !data ? (
        <Card className="card-pad"><Skeleton lines={6} /></Card>
      ) : data && s ? (
        <div className={cx('space-y-4', loading && 'opacity-60')} aria-busy={loading}>
          <section aria-label="Attendance" className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
            <StatCard label="Employees" value={s.totalAssignedEmployees} hint={`${s.groomingChecked} checked for grooming`} />
            <StatCard label="Present" value={s.totalPresent} tone="success" />
            <StatCard label="Half day" value={s.totalHalf} />
            <StatCard label="Absent" value={s.totalAbsent} tone={s.totalAbsent ? 'danger' : undefined} />
            <StatCard label="Leave" value={s.totalLeave} />
            <StatCard label="Weekly off or holiday" value={s.totalOff} />
            <StatCard label="Not marked" value={s.totalNotMarked} tone={s.totalNotMarked ? 'warning' : undefined} />
          </section>
          <section aria-label="Stock and work" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard label="Stock in" value={s.totalStockInward} hint={`${s.totalCartonsReceived} cartons received, ${s.totalCartonsOpened} opened`} />
            <StatCard label="Stock out" value={s.totalOutwardStock} hint={`${s.totalDamagedStock} damaged`} />
            <StatCard label="SOPs done" value={`${s.averageSopCompletion}%`} />
            <StatCard label="Tasks" value={s.totalTasks} hint={`${s.pendingTasks} pending, ${s.overdueTasks} late`} />
            <StatCard label="Open issues" value={s.totalOpenIssues} hint={`${s.totalUnresolvedQueries} open queries`} />
          </section>

          <Card className="card-pad">
            <h2 className="text-sm font-semibold text-ink-900">Still missing</h2>
            <p className="mb-3 text-xs text-ink-600">Tap one to see only those departments.</p>
            <div className="flex flex-wrap gap-2">
              {MISSING.map((m) => (
                <button key={m.key} type="button" aria-pressed={only === m.key} disabled={data.missingReports[m.key].length === 0 && only !== m.key} onClick={() => setOnly(only === m.key ? null : m.key)}
                  className={cx('min-h-11 rounded-lg border px-3 text-sm disabled:opacity-60', only === m.key ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-800 hover:border-brand-600')}>
                  {m.label} <span className="ml-1 font-semibold tabular-nums">{data.missingReports[m.key].length}</span>
                </button>
              ))}
            </div>
          </Card>

          {manyStores && (
            <Card className="overflow-hidden">
              <h2 className="border-b border-ink-100 px-4 py-3 text-sm font-semibold text-ink-900">Each store</h2>
              <ul className="divide-y divide-ink-100">
                {data.storeComparison.map((st) => (
                  <li key={st.locationId} className="grid gap-x-4 gap-y-1 px-4 py-2.5 text-sm text-ink-700 sm:grid-cols-5">
                    <span className="font-medium text-ink-900">{st.locationName}</span>
                    <span>{st.submittedCount} of {st.totalDepartments} reports sent</span>
                    <span>{st.present} of {st.totalStaff} present</span>
                    <span>{st.inward} stock in</span>
                    <span>{st.openIssues} open issues</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3">
              <h2 className="text-sm font-semibold text-ink-900">{only ? `Departments: ${MISSING.find((m) => m.key === only)!.label.toLowerCase()}` : 'Departments'}<span className="block text-xs font-normal text-ink-600">Open one to see the names, stock, tasks and its report.</span></h2>
              {only && <button type="button" className="btn-secondary min-h-11 sm:min-h-0" onClick={() => setOnly(null)}>Show all</button>}
            </div>
            {rows.length === 0 && <EmptyState title="No departments here" description="Choose another store or day." />}

            <ul className="divide-y divide-ink-100 xl:hidden">
              {rows.map((t) => (
                <li key={rowKey(t)}>
                  <button type="button" className="w-full px-4 py-3 text-left hover:bg-ink-50" onClick={() => setTarget(t)}>
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0 font-medium text-ink-900 [overflow-wrap:anywhere]">{t.departmentName}{manyStores && <span className="block text-xs font-normal text-ink-600">{t.locationName}</span>}</span>
                      {isDepartment(t) && <ReportStatus status={t.eodStatus} />}
                    </span>
                    <span className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-700">
                      <span>{t.totalStaff} staff</span>
                      {MARKS.filter((m) => t[m.key] > 0).map((m) => <span key={m.key} className={m.tone}>{t[m.key]} {m.label.toLowerCase()}</span>)}
                    </span>
                    {isDepartment(t) && (
                      <span className="mt-1 block text-xs text-ink-600">
                        {t.hasStockEntry ? `Stock in ${t.inward}, out ${t.outward}` : 'No stock entry'} · {t.hasSopSubmissions ? `SOPs ${t.sopPercent}%` : 'No SOPs'} · {t.tasksPending} tasks pending · {t.openIssues} issues
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>

            <div className="hidden overflow-x-auto xl:block">
              <table className="table-base [&_td]:px-2.5 [&_th]:px-2.5">
                <thead>
                  <tr>
                    <th>Department</th><th>Staff</th>{MARKS.map((m) => <th key={m.key}>{m.label}</th>)}
                    <th>Stock in / out</th><th>SOPs</th><th>Tasks pending</th><th>Issues / queries</th><th>Report</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={rowKey(t)}>
                      <td><button type="button" className="text-left font-medium text-brand-700 hover:underline" onClick={() => setTarget(t)}>{t.departmentName}</button>{manyStores && <span className="block text-xs text-ink-600">{t.locationName}</span>}</td>
                      <td>{t.totalStaff}</td>
                      {MARKS.map((m) => <td key={m.key} className={t[m.key] ? cx('font-medium', m.tone) : '!text-ink-400'}>{t[m.key]}</td>)}
                      {isDepartment(t) ? (
                        <>
                          <td>{t.hasStockEntry ? <>{t.inward} / {t.outward}{t.damaged > 0 && <span className="block text-xs text-red-700">{t.damaged} damaged</span>}</> : <span className="text-ink-600">No entry</span>}</td>
                          <td>{t.hasSopSubmissions ? `${t.sopPercent}%` : <span className="text-ink-600">None</span>}</td>
                          <td>{t.tasksPending} of {t.tasksTotal}{t.tasksOverdue > 0 && <span className="block text-xs text-red-700">{t.tasksOverdue} late</span>}</td>
                          <td>{t.openIssues} / {t.pendingQueries}{t.criticalIssues > 0 && <span className="block text-xs text-red-700">{t.criticalIssues} critical</span>}</td>
                          <td><ReportStatus status={t.eodStatus} /></td>
                        </>
                      ) : <td colSpan={5} className="!text-ink-600">Attendance only</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      ) : null}

      <Modal open={Boolean(target)} onClose={() => setTarget(null)} size="xl" title={target?.departmentName ?? ''} description={target ? `${target.locationName}, ${date.split('-').reverse().join('/')}` : undefined}>
        {target && (
          <div className="space-y-5">
            <Block title={`Attendance: ${target.present} of ${target.totalStaff} present`}>
              <div className="space-y-2">
                {PEOPLE_ORDER.filter((k) => target[k] > 0).map((k) => {
                  const mark = MARKS.find((m) => m.key === k)!;
                  return (
                    <details key={k} open={k !== 'present' && k !== 'notMarked'} className="rounded-lg border border-ink-200">
                      <summary className={cx('flex min-h-11 cursor-pointer items-center px-3 text-sm font-medium', mark.tone)}>{mark.label}: {target[k]}</summary>
                      <ul className="grid gap-x-4 gap-y-1.5 border-t border-ink-100 px-3 py-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
                        {target.people.filter((p) => p.mark === k).map((p) => (
                          <li key={p.id} className="min-w-0 text-ink-900 [overflow-wrap:anywhere]">{p.name}<span className="block text-xs text-ink-600">{[p.code, p.designation].filter(Boolean).join(', ')}</span></li>
                        ))}
                      </ul>
                    </details>
                  );
                })}
                {target.totalStaff === 0 && <p className="text-sm text-ink-600">No employees in this department.</p>}
              </div>
              <Link to="/department-attendance" className="btn-secondary mt-3 inline-flex min-h-11 items-center">Mark or change attendance</Link>
            </Block>

            {targetId && !details && <Skeleton lines={5} />}
            {targetId && details && (
              <>
                {details.live && (
                  <>
                    <Block title="Stock">
                      {details.live.stock.hasRecord ? (
                        <Facts items={[
                          ['Opening', details.live.stock.openingBalance], ['In', details.live.stock.inwardQty], ['Out', details.live.stock.outwardQty], ['Closing', details.live.stock.closingStock],
                          ['Damaged', details.live.stock.damagedQty], ['Cartons received', details.live.stock.cartonsReceived], ['Cartons opened', details.live.stock.cartonsOpened],
                        ]} />
                      ) : <p className="text-sm text-ink-600">No stock entry for this day.</p>}
                    </Block>
                    <Block title={details.live.sop.hasSubmissions ? `SOPs: ${details.live.sop.completed} of ${details.live.sop.total} done (${details.live.sop.completionPercent}%)` : 'SOPs'}>
                      <Lines empty={details.live.sop.hasSubmissions ? 'Nothing left to do.' : 'No SOPs were filled in for this day.'} items={details.openSops.map((x) => ({ key: x.id, title: x.title, note: x.person, status: x.status }))} />
                    </Block>
                  </>
                )}
                <Block title="Tasks">
                  <Lines empty="No tasks for this day." items={details.tasks.map((t) => ({ key: t.id, title: t.title, note: [t.people, t.due && `due ${t.due.split('-').reverse().join('/')}`].filter(Boolean).join(', '), status: t.status }))} />
                </Block>
                {details.live && (
                  <>
                    <Block title="Issues"><Lines empty="No open issues." items={details.live.issues.items.map((i) => ({ key: i.no, title: i.title, note: i.raisedBy, status: i.status }))} /></Block>
                    <Block title="Queries"><Lines empty="No open queries." items={details.live.queries.items.map((i) => ({ key: i.no, title: i.title, note: i.raisedBy, status: i.status }))} /></Block>
                  </>
                )}
                <Block title="Report of the department">
                  {details.reports.length === 0 && <p className="text-sm text-ink-600">No report was sent for this day.</p>}
                  {details.reports.some((r) => r.status !== 'draft') && (
                    <Field label="Note" hint="Needed when you reject a report or ask for corrections.">
                      <textarea className="input min-h-16" value={note} onChange={(e) => setNote(e.target.value)} />
                    </Field>
                  )}
                  <div className="mt-3 space-y-3">
                    {details.reports.map((r) => (
                      <div key={r.id} className="rounded-lg border border-ink-200 p-3 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-ink-900">{r.section ?? 'Whole department'}, by {r.supervisorName}</span>
                          <ReportStatus status={r.status} />
                        </div>
                        <p className="mt-1 text-ink-700 [overflow-wrap:anywhere]">{r.supervisorRemarks || 'No remarks.'}</p>
                        {r.reviewNote && <p className="mt-1 text-xs text-ink-600">Review note: {r.reviewNote}</p>}
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button type="button" className="btn-secondary min-h-11" disabled={busy} onClick={() => void download(`/department-eod/${r.id}/pdf`, `end-of-day-${r.eodNo}.pdf`)}>PDF</button>
                          {r.status !== 'draft' && (
                            <>
                              <button type="button" className="btn-secondary min-h-11" disabled={busy} onClick={() => void review(r.id, 'revision_requested')}>Ask for corrections</button>
                              <button type="button" className="btn-secondary min-h-11 text-red-700" disabled={busy} onClick={() => void review(r.id, 'rejected')}>Reject</button>
                              <button type="button" className="btn-primary min-h-11" disabled={busy} onClick={() => void review(r.id, 'approved')}>Approve</button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </Block>
                {details.revisions.length > 0 && (
                  <Block title="History">
                    <Lines empty="" items={details.revisions.map((r) => ({ key: r.id, title: r.actorName, note: [r.eodNo, r.reason].filter(Boolean).join(', '), status: r.action }))} />
                  </Block>
                )}
              </>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
