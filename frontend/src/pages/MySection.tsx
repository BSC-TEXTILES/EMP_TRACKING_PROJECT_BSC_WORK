import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { SENT } from '../lib/offline';
import { cx, formatDate, formatTime, todayDateString } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, EmptyState, Field, Modal, Skeleton, Tabs } from '../components/ui';
import { Icon } from '../components/icons';
import { StatusButtons } from '../components/attendance/StatusControls';
import { ShiftName, ShiftRequests, useShiftWaiting, type PendingShift, type ShiftMode } from '../components/attendance/ShiftChange';
import type { AnyStatus, HalfSession } from '../components/attendance/attendanceShared';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { TasksStep, type DayTask } from './my-section/TasksStep';
import { MyDuty } from './my-section/MyDuty';
import { TeamStep } from './my-section/TeamStep';
import { SectionsStep } from './my-section/SectionsStep';
import { ChecklistStep } from './my-section/ChecklistStep';
import { AttendanceAlerts } from '../components/AttendanceAlerts';
import { EmployeeDocumentList } from '../components/EmployeeDocuments';
import { CancelModal, ReceiveModal, SendForm, TransferCard, parcelText, type Transfer } from './stock/transfers';

/** The daily round of a section / department head, laid out for a phone. */

interface Unit {
  id: number; scopeType: 'department' | 'section'; name: string; locationId: number; locationName: string;
  sectionId: number | null; departmentId: number | null; departmentName: string | null; floorId: number | null;
  sharedWith: string[]; departmentHeads: string[];
}
interface Mine { ready: { attendance: boolean; stock: boolean }; units: Unit[] }

type AttStatus = 'present' | 'holiday_present' | 'absent' | 'half_day' | 'weekly_off' | 'holiday' | 'leave';
interface Member { employeeId: number; employeeCode: string; fullName: string; photoUrl: string | null; designationTitle: string | null; status: AttStatus | 'not_marked'; notes: string | null; halfDaySession: HalfSession | null; holidayName: string | null; isOffDay: boolean; shiftCode: string | null; pendingShift: PendingShift | null }
type MarkEntry = Pick<Member, 'employeeId' | 'notes'> & { status: AttStatus; halfDaySession?: HalfSession | null };
interface Register {
  scope: { shiftMode: ShiftMode };
  summary: { total: number; present: number; holidayPresent: number; absent: number; halfDay: number; onLeave: number; weeklyOff: number; holiday: number; notMarked: number };
  submission: { submittedAt: string; submittedByName: string } | null;
  records: Member[];
}
interface StockDay { id: number; stockDate: string; departmentId: number; sectionId: number | null; unit: string; openingStockBalance: number; inwardQty: number; cartonsReceived: number; cartonsOpened: number; itemsOpenedFromCartons: number; outwardQty: number; damagedQty: number; closingStock: number }
interface StockEntry { id: number; txType: string; quantity: number; cartonsCount: number; unit: string; supplierName: string | null; referenceNo: string | null; destinationName: string | null; damageReason: string | null; transferId: number | null; sectionName: string | null; createdAt: string }
interface StockPlace { id: number; name: string; linked: boolean; floorId: number | null; floorName: string | null }
const stockPlaceText = (s: StockPlace) => (s.floorName && s.floorName !== s.name ? `${s.name}, ${s.floorName}` : s.name);
type SopStatus = 'pending' | 'completed' | 'not_completed' | 'not_applicable';
interface Sop { templateId: number; title: string; description: string | null; timeSlot: string | null; deadlineTime: string | null; status: SopStatus; isOverdue: boolean; remarks: string | null; verificationStatus: string; verificationNote: string | null }
interface SopDay { summary: { totalAssigned: number; completed: number; pending: number; notCompleted: number; notApplicable: number; overdue: number }; sops: Sop[] }

const unitQuery = (u: Pick<Unit, 'locationId' | 'scopeType' | 'sectionId' | 'departmentId'>) => `locationId=${u.locationId}&${u.scopeType === 'section' ? `sectionId=${u.sectionId}` : `departmentId=${u.departmentId}`}`;
export const registerPath = (u: Parameters<typeof unitQuery>[0], date: string) => `/department-attendance/register?date=${date}&${unitQuery(u)}`;
/** Totals over the rows of this unit only (a department head's list also holds section-level rows). */
function stockTotals(rows: StockDay[], u: Unit) {
  const own = rows.filter((r) => (u.scopeType === 'section' ? r.sectionId === u.sectionId : r.departmentId === u.departmentId));
  const sum = (k: 'cartonsReceived' | 'itemsOpenedFromCartons' | 'inwardQty' | 'outwardQty' | 'damagedQty' | 'closingStock') => own.reduce((n, r) => n + r[k], 0);
  return { entries: own.length, received: sum('cartonsReceived'), opened: sum('itemsOpenedFromCartons'), inward: sum('inwardQty'), outward: sum('outwardQty'), damaged: sum('damagedQty'), closing: sum('closingStock') };
}

const daysBefore = (date: string, n: number) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
/** Yesterday's closing stock is still there today, before anything is entered. Rows arrive newest first. */
function carriedClosing(rows: StockDay[], u: Unit) {
  const latest = new Map<string, StockDay>();
  for (const r of rows) if (!latest.has(`${r.departmentId}-${r.sectionId}-${r.unit}`)) latest.set(`${r.departmentId}-${r.sectionId}-${r.unit}`, r);
  return stockTotals([...latest.values()], u).closing;
}
/** A parcel often arrives days after it was sent, so its result must stay visible to the sender. */
const SENT_DAYS = 14;
const CARRY_DAYS = 90;

/** Parcels this unit can take in: named for it, or for its department without a section. */
const isForUnit = (t: Transfer, u: Unit) => t.to.locationId === u.locationId && t.to.departmentId === u.departmentId && (u.scopeType === 'department' || t.to.sectionId === null || t.to.sectionId === u.sectionId);
const isFromUnit = (t: Transfer, u: Unit) => t.from.locationId === u.locationId && t.from.departmentId === u.departmentId && (u.scopeType === 'department' || t.from.sectionId === u.sectionId);
const comingPath = '/department-stock/transfers?direction=in&status=in_transit';

export default function MySection() {
  const { step } = useParams();
  const { user } = useAuth();
  const [mine, setMine] = useState<Mine | null>(null);
  const [error, setError] = useState('');
  const [unitId, setUnitId] = useState<number | null>(() => Number(sessionStorage.getItem('my_section_unit')) || null);
  const [date, setDate] = useState(todayDateString);
  const [longAbsent, setLongAbsent] = useState<number | null>(null);
  useDocumentTitle('My Section');

  const load = useCallback(async () => {
    try {
      setMine(await api.get<Mine>('/store-org/my-section'));
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('permissions:updated', () => void load());

  const unit = mine?.units.find((u) => u.id === unitId) ?? mine?.units[0] ?? null;

  if (error && !mine) return <LoadError message={error} onRetry={() => void load()} />;
  if (!mine) return <div className="mx-auto max-w-2xl space-y-3"><div className="card p-4"><Skeleton lines={3} /></div><div className="card p-4"><Skeleton lines={5} /></div></div>;
  if (!unit) {
    return <div className="card mx-auto max-w-2xl"><EmptyState title="No section is assigned to you" description="Ask your store administrator to make you head of a section or department." /></div>;
  }

  // The SOPs and the tasks used to be two pages; the old address opens the same one.
  const active = step === 'sop' ? 'tasks' : step === 'attendance' || step === 'stock' || step === 'tasks' || step === 'team' || step === 'documents' || step === 'sections' || step === 'checklist' ? step : 'home';
  const titles = { home: unit.name, attendance: 'Attendance', stock: 'Stock and parcels', tasks: user?.biller ? 'Billing tasks' : 'Daily SOPs and tasks', team: 'My team', documents: 'Employee documents', sections: 'Sections', checklist: 'Checklist' };

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-ink-900">{titles[active]}</h1>
          <p className="text-sm text-ink-600">{active === 'home' ? `${unit.locationName}${unit.departmentName && unit.departmentName !== unit.name ? ` · ${unit.departmentName}` : ''} · ${user?.fullName ?? ''}` : active === 'sections' ? [...new Set(mine.units.map((u) => u.locationName))].join(', ') : `${unit.name}, ${unit.locationName}`}</p>
          {active === 'home' && unit.sharedWith.length > 0 && <p className="text-sm text-ink-600"><span>Together with</span> <strong className="font-semibold text-ink-800">{unit.sharedWith.join(', ')}</strong></p>}
          {active === 'home' && unit.departmentHeads.length > 0 && <p className="text-sm text-ink-600"><span>{unit.departmentHeads.length === 1 ? 'Department head:' : 'Department heads:'}</span> <strong className="font-semibold text-ink-800">{unit.departmentHeads.join(', ')}</strong></p>}
        </div>
        {active !== 'team' && active !== 'documents' && active !== 'sections' && <input type="date" className="input h-11 w-auto text-base" aria-label="Date" max={todayDateString()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />}
      </div>
      {mine.units.length > 1 && active !== 'tasks' && active !== 'sections' && (
        <select className="input h-11 text-base" aria-label="Section" value={unit.id} onChange={(e) => { setUnitId(Number(e.target.value)); sessionStorage.setItem('my_section_unit', e.target.value); }}>
          {mine.units.map((u) => <option key={u.id} value={u.id}>{u.name}, {u.locationName}</option>)}
        </select>
      )}
      {(!mine.ready.attendance || (!mine.ready.stock && !user?.biller)) && (
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Your role cannot {[!mine.ready.attendance && 'mark attendance', !mine.ready.stock && !user?.biller && 'enter stock'].filter(Boolean).join(' or ')} yet. Ask your administrator to give you a head role.
        </p>
      )}
      {active === 'home' && (
        <div className="flex flex-col gap-4">
          <div className="-order-3 empty:hidden"><AttendanceAlerts onLong={setLongAbsent} /></div>
          <div className="-order-1 space-y-4 empty:hidden"><MyDuty /></div>
          <Today unit={unit} date={date} longAbsent={longAbsent} />
        </div>
      )}
      {active === 'team' && <TeamStep key={unit.id} unit={unit} registerUrl={registerPath(unit, todayDateString())} />}
      {active === 'documents' && <EmployeeDocumentList key={unit.id} unit={{ id: unit.id, locationId: unit.locationId, departmentId: unit.departmentId, sectionId: unit.scopeType === 'section' ? unit.sectionId : null }} />}
      {active === 'attendance' && <Link to="/attendance-report" className="btn-secondary min-h-11 w-full justify-center">Month to date report</Link>}
      {active === 'attendance' && <AttendanceStep key={`${unit.id}-${date}`} unit={unit} date={date} canEdit={mine.ready.attendance} />}
      {active === 'stock' && <StockStep key={`${unit.id}-${date}`} unit={unit} date={date} canEdit={mine.ready.stock} />}
      {active === 'sections' && <SectionsStep registerUrl={(d) => registerPath({ ...d, scopeType: 'department', sectionId: null }, todayDateString())} />}
      {active === 'checklist' && <ChecklistStep key={`${unit.id}-${date}`} unit={unit} date={date} />}
      {active === 'tasks' && <TasksStep unit={unit} registerUrl={registerPath(unit, todayDateString())} date={date} onDate={setDate} sops={<SopStep key={date} date={date} />} />}
    </div>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="card mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3 p-4">
      <p className="text-sm text-red-700">{message}</p>
      <button type="button" className="btn-secondary min-h-11" onClick={onRetry}>Try again</button>
    </div>
  );
}

// ------------------------------------------------------------------ Today

function Today({ unit, date, longAbsent }: { unit: Unit; date: string; longAbsent: number | null }) {
  const biller = Boolean(useAuth().user?.biller);
  const hasStock = Boolean(unit.departmentId) && !biller;
  const [att, setAtt] = useState<Register | null>(null);
  const [stock, setStock] = useState<StockDay[] | null>(null);
  const [sop, setSop] = useState<SopDay | null>(null);
  const [coming, setComing] = useState<Transfer[]>([]);
  const [tasks, setTasks] = useState<DayTask[]>([]);
  const [approvals, setApprovals] = useState(0);
  const [checks, setChecks] = useState<{ done: number; all: number; submitted: boolean } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [a, s, p, c, k] = await Promise.all([
        api.get<Register>(registerPath(unit, date)),
        hasStock ? api.get<{ records: StockDay[] }>(`/department-stock/daily?date=${date}&locationId=${unit.locationId}`) : Promise.resolve({ records: [] }),
        api.get<SopDay>(`/role-sop/dashboard?date=${date}`),
        hasStock ? api.get<{ transfers: Transfer[] }>(comingPath) : Promise.resolve({ transfers: [] }),
        api.get<{ tasks: DayTask[] }>('/store-tasks/my-day'),
      ]);
      setTasks(k.tasks); setAtt(a); setStock(s.records); setSop(p); setComing(c.transfers.filter((t) => isForUnit(t, unit))); setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [unit, date, hasStock]);
  useEffect(() => { void load(); }, [load]);
  // Extra, so a problem here never hides the daily round.
  useEffect(() => {
    api.get<{ items: unknown[] }>('/approvals').then((r) => setApprovals(r.items.length)).catch(() => {});
  }, []);
  useEffect(() => {
    api.get<{ submission: object | null; items: { result: string }[] }>(`/my-unit/${unit.id}/checklist?date=${date}`).then((r) => setChecks({ done: r.items.filter((i) => i.result !== 'open').length, all: r.items.length, submitted: r.submission !== null })).catch(() => {});
  }, [unit.id, date]);
  useSocketEvent('mall:updated', () => void load());
  useSocketEvent('task:updated', () => void load());

  if (error) return <LoadError message={error} onRetry={() => void load()} />;
  if (!att || !stock || !sop) return <div className="card p-4"><Skeleton lines={7} /></div>;

  const t = stockTotals(stock, unit);
  const comingParcels = coming.reduce((n, c) => n + c.parcelsSent, 0);
  const sopTotal = sop.summary.totalAssigned - sop.summary.notApplicable;
  const sopOpen = sop.summary.pending + sop.summary.notCompleted;
  const late = sop.summary.overdue + tasks.filter((k) => k.overdue).length;
  return (
    <>
      {att.summary.total > 0 && (
        <Link to="/my-section/attendance" className="card -order-2 grid grid-cols-5 divide-x divide-ink-100 py-3 text-center">
          {([['Present', att.summary.present + att.summary.holidayPresent, 'text-emerald-700'], ['Absent', att.summary.absent, 'text-red-700'], ['Half day', att.summary.halfDay, 'text-ink-900'], ['Long absent', longAbsent ?? '—', longAbsent ? 'text-red-700' : 'text-ink-900'], ['Not marked', att.summary.notMarked, att.summary.notMarked ? 'text-amber-800' : 'text-ink-900']] as const).map(([label, n, tone]) => (
            <span key={label} className="min-w-0 px-1"><span className={cx('block text-2xl font-semibold tabular-nums', tone)}>{n}</span><span className="block text-xs text-ink-600">{label}</span></span>
          ))}
        </Link>
      )}
      <div className="card divide-y divide-ink-100">
        <StepLink to="attendance" icon="userCheck" title="Attendance" done={Boolean(att.submission)}
          status={att.submission ? `Submitted at ${formatTime(att.submission.submittedAt)}${unit.sharedWith.length > 0 ? ` by ${att.submission.submittedByName}` : ''}` : att.summary.total === 0 ? 'No employees allocated yet' : att.summary.notMarked > 0 ? `${att.summary.notMarked} of ${att.summary.total} still to mark` : 'All marked. Submit to finish'}
          detail={att.summary.total > 0 ? `${att.summary.present + att.summary.holidayPresent} present, ${att.summary.absent} absent${att.summary.halfDay ? `, ${att.summary.halfDay} half day` : ''}` : undefined} />
        <StepLink to="team" icon="users" title="My team" done={false} status={`${att.summary.total} ${att.summary.total === 1 ? 'person' : 'people'}`} detail="Ask for someone from another department" />
        {!biller && <StepLink to="stock" icon="inbox" title="Stock and parcels" done={t.entries > 0 && coming.length === 0}
          detail={coming.length > 0 ? `${parcelText(Math.max(comingParcels, coming.length))} coming to you${coming.some((c) => c.isLate) ? ', some late' : ''}` : undefined} urgent={coming.length > 0}
          status={!unit.departmentId ? 'This section has no department set' : t.entries === 0 ? 'Only if stock came or left' : `${t.received} parcel${t.received === 1 ? '' : 's'} received, ${t.opened} pieces opened`} />}
        <StepLink to="tasks" icon="tasks" title={biller ? 'Billing tasks' : 'Daily SOPs and tasks'} done={sop.summary.totalAssigned + tasks.length > 0 && sopOpen === 0 && tasks.every((k) => k.done)}
          status={[sop.summary.totalAssigned > 0 && `${sop.summary.completed} of ${sopTotal} SOPs done`, tasks.length > 0 && `${tasks.filter((k) => k.done).length} of ${tasks.length} tasks done`].filter(Boolean).join(', ') || 'None for today'}
          detail={late > 0 ? `${late} overdue` : undefined} urgent={late > 0} />
        <StepLink to="checklist" icon="check" title="Checklist" done={Boolean(checks?.submitted)} status={!checks?.all ? 'Make your own list' : checks.submitted ? 'Submitted' : checks.done === checks.all ? 'All answered. Submit to finish' : `${checks.done} of ${checks.all} answered`} />
      </div>
      {approvals > 0 && (
        <Link to="/approvals" className="card flex min-h-14 items-center gap-3 px-4 py-3 text-sm font-medium text-ink-800 active:bg-ink-50">
          <Icon name="check" size={20} className="text-ink-500" /><span className="flex-1">{approvals} request{approvals === 1 ? '' : 's'} to approve</span><Icon name="chevronRight" size={18} className="text-ink-400" />
        </Link>
      )}
      <Link to={`/department-eod?date=${date}${unit.departmentId ? `&${new URLSearchParams({ locationId: String(unit.locationId), departmentId: String(unit.departmentId), ...(unit.sectionId ? { sectionId: String(unit.sectionId) } : {}) })}` : ''}`} className="card flex min-h-14 items-center gap-3 px-4 py-3 text-sm font-medium text-ink-800 active:bg-ink-50">
        <Icon name="report" size={20} className="text-ink-500" /><span className="flex-1">End-of-day report</span><Icon name="chevronRight" size={18} className="text-ink-400" />
      </Link>
      <section className="card overflow-hidden">
        <h2 className="px-4 pb-1 pt-3 text-base font-semibold text-ink-900">Ask for help</h2>
        <div className="grid grid-cols-3 gap-2 p-3">
          {([['hr', 'users', 'HR'], ['maintenance', 'settings', 'Maintenance'], ['stationery', 'file', 'Stationery']] as const).map(([kind, icon, label]) => (
            <Link key={kind} to={`/support-requests?ask=${kind}`} className="flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border border-ink-200 px-1 py-2 text-sm font-medium text-ink-800 active:bg-ink-50"><Icon name={icon} size={20} className="text-brand-700" /><span>{label}</span></Link>
          ))}
        </div>
      </section>
      <div className="grid grid-cols-2 gap-3">
        <Link to="/attendance-report" className="btn-secondary min-h-11 justify-center">Attendance report</Link>
        <Link to="/health-report" className="btn-secondary min-h-11 justify-center">Health report</Link>
        <Link to="/mall/store-directory" className="btn-secondary min-h-11 justify-center">Store directory</Link>
        <Link to="/department-issues?raise=query" className="btn-secondary min-h-11 justify-center">Raise a query</Link>
        <Link to="/department-issues?raise=issue" className="btn-secondary min-h-11 justify-center">Raise an issue</Link>
      </div>
      <LanguageSwitch />
    </>
  );
}

function StepLink({ to, icon, title, status, detail, done, urgent }: { to: string; icon: string; title: string; status: string; detail?: string; done: boolean; urgent?: boolean }) {
  return (
    <Link to={`/my-section/${to}`} className="flex min-h-20 items-center gap-3.5 px-4 py-3.5 active:bg-ink-50">
      <span className={cx('flex h-11 w-11 shrink-0 items-center justify-center rounded-full', done ? 'bg-emerald-100 text-emerald-700' : 'bg-brand-50 text-brand-700')}>
        <Icon name={done ? 'check' : icon} size={22} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold text-ink-900">{title}</span>
        <span className="block text-sm text-ink-600">{status}</span>
        {detail && <span className={cx('block text-sm', urgent ? 'font-medium text-red-700' : 'text-ink-600')}>{detail}</span>}
      </span>
      <Icon name="chevronRight" size={20} className="shrink-0 text-ink-400" />
    </Link>
  );
}

// ------------------------------------------------------------------ Attendance

function AttendanceStep({ unit, date, canEdit }: { unit: Unit; date: string; canEdit: boolean }) {
  const { toast } = useToast();
  const [reg, setReg] = useState<Register | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'mark' | 'shifts'>('mark');
  const waiting = useShiftWaiting();
  const inFlight = useRef(0);

  const load = useCallback(async () => {
    try {
      const res = await api.get<Register>(registerPath(unit, date));
      // A reload that lands while a tap is being saved would undo it on screen.
      if (inFlight.current === 0) setReg(res);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [unit, date]);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('mall:updated', () => { if (inFlight.current === 0) void load(); });
  useEffect(() => { const again = () => void load(); window.addEventListener(SENT, again); return () => window.removeEventListener(SENT, again); }, [load]);

  const mark = async (entries: MarkEntry[], isBulk = false) => {
    const before = reg;
    const ids = entries.map((e) => e.employeeId);
    const next = new Map(entries.map((e) => [e.employeeId, e]));
    setSaving((s) => [...s, ...ids]);
    setReg((r) => r && { ...r, records: r.records.map((m) => (next.has(m.employeeId) ? { ...m, ...next.get(m.employeeId)! } : m)) });
    inFlight.current += 1;
    try {
      await api.post('/department-attendance/mark', { date, isBulk, entries });
    } catch (err) {
      setReg((r) => r && before && { ...r, records: r.records.map((m) => (next.has(m.employeeId) ? before.records.find((b) => b.employeeId === m.employeeId) ?? m : m)) });
      toast(`Not saved. ${errorMessage(err)}`, 'error');
    } finally {
      inFlight.current -= 1;
      setSaving((s) => s.filter((id) => !ids.includes(id)));
      if (inFlight.current === 0) void load();
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      await api.post('/department-attendance/submit', {
        date, locationId: unit.locationId,
        ...(unit.scopeType === 'section' ? { sectionId: unit.sectionId } : { departmentId: unit.departmentId }),
      });
      toast('Attendance submitted.', 'success');
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (error && !reg) return <LoadError message={error} onRetry={() => void load()} />;
  if (!reg) return <div className="card p-4"><Skeleton lines={8} /></div>;
  if (reg.records.length === 0) return <div className="card"><EmptyState title="No employees allocated to you" description="Your administrator adds employees to your team in Floors & Sections, under Heads." /></div>;

  const left = reg.records.filter((r) => r.status === 'not_marked');
  const count = (s: AttStatus) => reg.records.filter((r) => r.status === s).length;
  const q = search.trim().toLowerCase();
  const shown = q ? reg.records.filter((r) => r.fullName.toLowerCase().includes(q) || r.employeeCode.toLowerCase().includes(q)) : reg.records;

  const views = reg.scope.shiftMode !== 'none' && (
    <div className="touch"><Tabs ariaLabel="Attendance" value={view} onChange={(v) => setView(v as typeof view)} tabs={[{ value: 'mark', label: 'Mark attendance' }, { value: 'shifts', label: 'Shift changes', count: waiting || undefined }]} /></div>
  );
  if (view === 'shifts') return <>{views}<ShiftRequests /></>;

  const shift = (m: Member) => <ShiftName large employeeId={m.employeeId} name={m.fullName} shift={m.shiftCode} pending={m.pendingShift} mode={reg.scope.shiftMode} onChanged={() => void load()} />;

  return (
    <>
      {views}
      <p className="text-sm text-ink-700" aria-live="polite">
        <strong className="font-semibold text-ink-900">{count('present') + count('holiday_present')} present</strong>, {count('absent')} absent, {count('half_day')} half day, {count('weekly_off') + count('leave') + count('holiday')} off or on leave.{' '}
        <strong className={left.length ? 'font-semibold text-amber-800' : 'font-semibold text-emerald-700'}>{left.length ? `${left.length} left to mark.` : 'Everyone is marked.'}</strong>
      </p>
      {reg.records.length > 8 && <input type="search" className="input h-11 text-base" placeholder="Find by name or ID" aria-label="Find employee" value={search} onChange={(e) => setSearch(e.target.value)} />}
      <ul className="card divide-y divide-ink-100">
        {shown.map((m) => {
          const set = (status: AnyStatus, halfDaySession: HalfSession | null) => void mark([{ employeeId: m.employeeId, status: status as AttStatus, halfDaySession, notes: m.notes }]);
          const disabled = !canEdit || saving.includes(m.employeeId);
          return (
            <li key={m.employeeId} className="px-3.5 py-3">
              <div className="mb-2 flex flex-wrap items-center gap-x-3">
                <Avatar name={m.fullName} src={m.photoUrl} size={38} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-medium text-ink-900">{m.fullName}</p>
                  <p className="truncate text-xs text-ink-500">{m.employeeCode}{m.designationTitle ? ` · ${m.designationTitle}` : ''}</p>
                </div>
                {saving.includes(m.employeeId) ? <span className="text-xs text-ink-500">Saving…</span>
                  : !m.pendingShift && shift(m)}
              </div>
              {m.pendingShift && <div className="pt-1">{shift(m)}</div>}
              {m.holidayName && <p className="pb-1 text-xs text-violet-800">Store holiday: {m.holidayName}</p>}
              <StatusButtons name={m.fullName} status={m.status} session={m.halfDaySession} offDay={m.isOffDay} disabled={disabled} onChange={set} />
              {(m.status === 'absent' || m.status === 'half_day' || m.notes) && canEdit && (
                <input key={m.notes ?? ''} className="input mt-2 h-11 text-base" placeholder="Reason (optional)" aria-label={`Reason for ${m.fullName}`} maxLength={255} defaultValue={m.notes ?? ''}
                  onBlur={(e) => { const notes = e.target.value.trim() || null; if (notes !== m.notes && m.status !== 'not_marked') void mark([{ employeeId: m.employeeId, status: m.status, halfDaySession: m.halfDaySession, notes }]); }} />
              )}
            </li>
          );
        })}
        {shown.length === 0 && <li className="p-4 text-sm text-ink-600">Nobody in your team matches that.</li>}
      </ul>
      <MoreLink to="/department-attendance">Past days and corrections</MoreLink>
      {canEdit && (
        <StickyBar>
          {left.length > 0 ? (
            <button type="button" className="btn-primary min-h-12 w-full text-base" disabled={saving.length > 0} onClick={() => void mark(left.map((r) => ({ employeeId: r.employeeId, status: 'present', notes: r.notes })), true)}>
              Mark remaining {left.length} present
            </button>
          ) : (
            <button type="button" className={cx(reg.submission ? 'btn-secondary' : 'btn-primary', 'min-h-12 w-full text-base')} disabled={busy || saving.length > 0} onClick={() => void submit()}>
              {busy ? 'Submitting…' : reg.submission ? `Submit again (sent ${formatTime(reg.submission.submittedAt)})` : 'Submit attendance'}
            </button>
          )}
        </StickyBar>
      )}
    </>
  );
}

function MoreLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="flex min-h-11 items-center gap-1 text-sm font-medium text-brand-700">{children}<Icon name="chevronRight" size={16} /></Link>;
}

function StickyBar({ children }: { children: ReactNode }) {
  return <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 -mx-4 border-t border-ink-200 bg-surface px-4 py-3 sm:mx-0 sm:rounded-xl sm:border lg:bottom-4">{children}</div>;
}

// ------------------------------------------------------------------ Stock

type Entry = 'inward' | 'opened' | 'outward' | 'damaged' | 'opening';
const ENTRY: Record<Entry, { button: string; title: string; icon: string }> = {
  inward: { button: 'Parcels received', title: 'Parcels received', icon: 'inbox' },
  opened: { button: 'Stock opened', title: 'Stock opened', icon: 'folder' },
  outward: { button: 'Sent out', title: 'Stock sent out', icon: 'arrowRight' },
  damaged: { button: 'Damaged', title: 'Damaged stock', icon: 'alertTriangle' },
  opening: { button: 'Opening stock', title: 'Opening stock', icon: 'edit' },
};

function StockStep({ unit, date, canEdit }: { unit: Unit; date: string; canEdit: boolean }) {
  const { toast } = useToast();
  const [coming, setComing] = useState<Transfer[]>([]);
  const [sent, setSent] = useState<Transfer[]>([]);
  const [receiving, setReceiving] = useState<Transfer | null>(null);
  const [cancelling, setCancelling] = useState<Transfer | null>(null);
  const [days, setDays] = useState<StockDay[] | null>(null);
  const [closing, setClosing] = useState(0);
  const [entries, setEntries] = useState<StockEntry[]>([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Entry | null>(null);
  const [places, setPlaces] = useState<StockPlace[]>([]);
  const [placeId, setPlaceId] = useState<number | null>(unit.sectionId);
  useEffect(() => { api.get<{ sections: StockPlace[] }>(`/my-unit/${unit.id}/sections`).then((r) => setPlaces(r.sections.filter((s) => s.linked))).catch(() => {}); }, [unit.id]);

  const load = useCallback(async () => {
    if (!unit.departmentId) return;
    try {
      const [d, t, c, s] = await Promise.all([
        api.get<{ records: StockDay[] }>(`/department-stock/daily?from=${daysBefore(date, CARRY_DAYS)}&to=${date}&${unitQuery(unit)}`),
        api.get<{ transactions: StockEntry[] }>(`/department-stock/transactions?from=${date}&to=${date}&${unitQuery(unit)}`),
        api.get<{ transfers: Transfer[] }>(comingPath),
        api.get<{ transfers: Transfer[] }>(`/department-stock/transfers?direction=out&includeOpen=true&from=${daysBefore(date, SENT_DAYS)}&to=${date}`),
      ]);
      setDays(d.records.filter((r) => r.stockDate === date)); setClosing(carriedClosing(d.records, unit)); setEntries(t.transactions); setError('');
      setComing(c.transfers.filter((x) => isForUnit(x, unit))); setSent(s.transfers.filter((x) => isFromUnit(x, unit)));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [unit, date]);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('mall:updated', (p) => { if ((p as { module?: string } | undefined)?.module === 'stock_transfer') void load(); });
  const done = (message: string) => { toast(message, 'success'); setReceiving(null); setCancelling(null); void load(); };

  if (!unit.departmentId) return <div className="card"><EmptyState title="Stock is not ready for this section" description="The section has no department. Ask your administrator to set one in Floors & Sections." /></div>;
  if (error && !days) return <LoadError message={error} onRetry={() => void load()} />;
  if (!days) return <div className="card p-4"><Skeleton lines={7} /></div>;

  const t = stockTotals(days, unit);
  const figures: [string, number][] = [['Pieces in', t.inward], ['Pieces out', t.outward], ['Damaged', t.damaged], ['Closing stock', closing]];
  return (
    <>
      {coming.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-ink-900">Coming to you ({coming.length})</h2>
          <ul className="card divide-y divide-ink-100">
            {coming.map((c) => (
              <TransferCard key={c.id} transfer={c} side="in">
                {c.canReceive && <button type="button" className="btn-primary min-h-12 w-full text-base" onClick={() => setReceiving(c)}>Receive</button>}
              </TransferCard>
            ))}
          </ul>
        </section>
      )}
      <div className="card">
        <div className="grid grid-cols-2 divide-x divide-ink-100">
          {([['Parcels received', t.received], ['Pieces opened', t.opened]] as const).map(([label, value]) => (
            <div key={label} className="p-4"><p className="text-3xl font-semibold tabular-nums text-ink-900">{value.toLocaleString('en-IN')}</p><p className="text-sm text-ink-600">{label}</p></div>
          ))}
        </div>
        <dl className="border-t border-ink-100 px-4 py-2">
          {figures.map(([label, value]) => <div key={label} className="flex justify-between py-1.5 text-sm"><dt className="text-ink-600">{label}</dt><dd className="font-medium tabular-nums text-ink-900">{value.toLocaleString('en-IN')}</dd></div>)}
        </dl>
      </div>
      <MoreLink to="/department-stock">Full stock register and reports</MoreLink>
      {canEdit && (
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(ENTRY) as Entry[]).map((k) => (
            <button key={k} type="button" className={cx(k === 'inward' ? 'btn-primary col-span-2' : 'btn-secondary', 'min-h-12 px-2 text-base max-sm:gap-1.5')} onClick={() => setOpen(k)}>
              <Icon name={ENTRY[k].icon} size={18} className="shrink-0" />{ENTRY[k].button}
            </button>
          ))}
        </div>
      )}
      {sent.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-ink-900">You sent <span className="font-normal text-ink-600">(last {SENT_DAYS} days)</span></h2>
          <ul className="card divide-y divide-ink-100">
            {sent.map((c) => (
              <TransferCard key={c.id} transfer={c} side="out">
                {c.canCancel && <button type="button" className="btn-secondary min-h-11" onClick={() => setCancelling(c)}>Cancel sending</button>}
              </TransferCard>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="mb-2 text-sm font-semibold text-ink-900">Entries on {formatDate(date)}</h2>
        {entries.length === 0 ? <p className="card p-4 text-sm text-ink-600">Nothing entered yet. Start with Parcels received.</p> : (
          <ul className="card divide-y divide-ink-100">
            {entries.map((e) => (
              <li key={e.id} className="flex items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink-900">{ENTRY[e.txType as Entry]?.title ?? 'Correction'}</p>
                  <p className="break-words text-xs text-ink-600">{[unit.scopeType === 'department' && e.sectionName, e.supplierName, e.destinationName, e.damageReason, e.referenceNo && (e.transferId ? e.referenceNo : `Invoice ${e.referenceNo}`)].filter(Boolean).join(' · ') || 'No details'}</p>
                </div>
                <p className="shrink-0 text-right text-sm tabular-nums text-ink-900">
                  {e.cartonsCount > 0 && <span className="block font-semibold">{e.cartonsCount} parcel{e.cartonsCount === 1 ? '' : 's'}</span>}
                  {(e.quantity > 0 || e.cartonsCount === 0) && <span className="block">{e.quantity} {e.unit}</span>}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
      {receiving && <ReceiveModal transfer={receiving} intoSectionId={unit.sectionId} onClose={() => setReceiving(null)} onDone={done} />}
      {cancelling && <CancelModal transfer={cancelling} onClose={() => setCancelling(null)} onDone={done} />}
      {open && <StockModal kind={open} unit={unit} places={places} placeId={placeId} onPlace={setPlaceId} date={date} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); void load(); }} />}
    </>
  );
}

function StockModal({ kind, unit, places, placeId, onPlace, date, onClose, onSaved }: { kind: Entry; unit: Unit; places: StockPlace[]; placeId: number | null; onPlace: (id: number | null) => void; date: string; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const place = places.find((s) => s.id === placeId) ?? null;
  const sectionId = unit.scopeType === 'section' ? unit.sectionId : place?.id ?? null;
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const num = (k: string) => Number(f.get(k) || 0);
    const text = (k: string) => String(f.get(k) || '').trim();
    const base = { stockDate: date, locationId: unit.locationId, departmentId: unit.departmentId, sectionId, floorId: place?.floorId ?? unit.floorId, unit: 'pcs', remarks: text('remarks') || null };
    const body = {
      inward: { cartonsReceived: num('parcels'), itemsReceived: num('pieces'), supplierName: text('supplier'), referenceNo: text('reference') },
      opened: { referenceNo: text('reference'), itemsTakenOut: num('pieces') },
      outward: { quantity: num('pieces'), destinationName: text('destination'), referenceNo: text('reference') },
      damaged: { quantity: num('pieces'), damageReason: text('reason') },
      opening: { openingQuantity: num('pieces') },
    }[kind];
    setBusy(true);
    setError('');
    try {
      await api.post(`/department-stock/${kind}`, { ...base, ...body });
      toast('Saved.', 'success');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const parcels = kind === 'inward';
  const cls = 'input h-11 text-base';
  const invoice = <Field label="Invoice number" required><input name="reference" className={cls} minLength={2} maxLength={80} required autoCapitalize="characters" autoComplete="off" /></Field>;
  const where = unit.scopeType === 'section' ? null : places.length === 0
    ? <p className="text-sm text-ink-600">To enter stock floor by floor, <Link to="/my-section/sections" className="font-medium text-brand-700 underline">add your sections</Link> first, for example 3rd Floor.</p>
    : (
      <Field label="Floor or section" hint={kind === 'opening' ? 'Enter each section once, or the whole department once. All are added together.' : undefined}>
        <select className={cls} value={place?.id ?? ''} onChange={(e) => onPlace(Number(e.target.value) || null)}>
          <option value="">Whole department</option>
          {places.map((s) => <option key={s.id} value={s.id}>{stockPlaceText(s)}</option>)}
        </select>
      </Field>
    );
  const form = (
    <form onSubmit={submit} className="space-y-4">
      {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {kind !== 'outward' && where}
      <div className={cx('grid gap-3', (parcels || kind === 'opened') && 'grid-cols-2')}>
        {kind === 'opened' && invoice}
        {parcels && <Field label="Parcels" required><input name="parcels" className={cls} type="number" inputMode="numeric" min="1" step="1" required /></Field>}
        <Field label={parcels || kind === 'opened' ? 'Pieces' : 'Number of pieces'} required={!parcels} hint={parcels ? 'If counted' : undefined}>
          <input name="pieces" className={cls} type="number" inputMode="decimal" min={kind === 'outward' || kind === 'damaged' || kind === 'opened' ? '0.01' : '0'} step="0.01" required={!parcels} />
        </Field>
      </div>
      {kind === 'inward' && <Field label="Supplier" required><input name="supplier" className={cls} minLength={2} maxLength={160} required /></Field>}
      {kind === 'outward' && <Field label="Sent to" required><input name="destination" className={cls} maxLength={160} required placeholder="Supplier or other place" /></Field>}
      {(kind === 'inward' || kind === 'outward') && invoice}
      {kind === 'damaged' && <Field label="What is damaged?" required><input name="reason" className={cls} minLength={2} maxLength={200} required /></Field>}
      <Field label="Remarks"><input name="remarks" className={cls} maxLength={500} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="btn-secondary min-h-12 text-base" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-primary min-h-12 text-base" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
  return (
    <Modal className="touch" open onClose={onClose} title={ENTRY[kind].title} description={`${place ? (unit.scopeType === 'section' ? stockPlaceText(place) : `${unit.name}, ${stockPlaceText(place)}`) : unit.name}, ${formatDate(date)}`}>
      {kind === 'outward' && where && <div className="mb-4">{where}</div>}
      {kind !== 'outward' ? form : (
        <SendForm origin={unit.departmentId ? { locationId: unit.locationId, departmentId: unit.departmentId, sectionId } : null} unit="pcs" notToday={date !== todayDateString()}
          onCancel={onClose} onSent={(message) => { toast(message, 'success'); onSaved(); }} outside={form} />
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ SOPs

function SopStep({ date }: { date: string }) {
  const biller = Boolean(useAuth().user?.biller);
  const { toast } = useToast();
  const [day, setDay] = useState<SopDay | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<number | null>(null);
  const [explain, setExplain] = useState<Sop | null>(null);

  const load = useCallback(async () => {
    try {
      setDay(await api.get<SopDay>(`/role-sop/dashboard?date=${date}`));
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [date]);
  useEffect(() => { void load(); }, [load]);

  const save = async (sop: Sop, status: SopStatus, remarks: string | null) => {
    setSaving(sop.templateId);
    try {
      await api.post('/role-sop/execute', { sopDate: date, templateId: sop.templateId, status, remarks });
      setExplain(null);
      await load();
    } catch (err) {
      toast(`Not saved. ${errorMessage(err)}`, 'error');
    } finally {
      setSaving(null);
    }
  };

  const sorted = useMemo(() => [...(day?.sops ?? [])].sort((a, b) => (a.deadlineTime ?? '99').localeCompare(b.deadlineTime ?? '99')), [day]);
  if (error && !day) return <LoadError message={error} onRetry={() => void load()} />;
  if (!day) return <div className="card p-4"><Skeleton lines={8} /></div>;
  // A biller works from the billing tasks; SOPs only show when the office gave some.
  if (sorted.length === 0) return biller ? null : <div className="card"><EmptyState title="No daily SOPs for your role" description="Your administrator adds them in Role SOPs." /></div>;

  const total = day.summary.totalAssigned - day.summary.notApplicable;
  return (
    <>
      {biller && <h2 className="pt-2 text-base font-semibold text-ink-900">Daily SOPs</h2>}
      <div>
        <p className="text-sm text-ink-700" aria-live="polite">
          <strong className="font-semibold text-ink-900">{day.summary.completed} of {total} done.</strong>
          {day.summary.overdue > 0 && <span className="font-medium text-red-700"> {day.summary.overdue} overdue.</span>}
        </p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-ink-200" role="progressbar" aria-label="SOPs done" aria-valuemin={0} aria-valuemax={total} aria-valuenow={day.summary.completed}>
          <div className="h-full rounded-full bg-emerald-600" style={{ width: `${total ? (day.summary.completed / total) * 100 : 0}%` }} />
        </div>
      </div>
      <ul className="card divide-y divide-ink-100">
        {sorted.map((s) => {
          const done = s.status === 'completed';
          return (
            <li key={s.templateId} className="flex items-start gap-3 p-3.5">
              <button type="button" aria-pressed={done} aria-label={done ? `Mark ${s.title} not done yet` : `Mark ${s.title} done`} disabled={saving === s.templateId}
                onClick={() => void save(s, done ? 'pending' : 'completed', s.remarks)}
                className={cx('tick flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2', done ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-ink-400 text-transparent active:bg-ink-100')}>
                <Icon name="check" size={22} />
              </button>
              <div className="min-w-0 flex-1 pt-0.5">
                <p className={cx('text-base font-medium', done ? 'text-ink-600' : 'text-ink-900')}>{s.title}</p>
                {s.description && <p className="text-sm text-ink-600">{s.description}</p>}
                <p className="text-sm text-ink-600">
                  {s.timeSlot ?? (s.deadlineTime ? `By ${s.deadlineTime.slice(0, 5)}` : 'Any time')}
                  {s.isOverdue && <span className="font-medium text-red-700"> · Overdue</span>}
                  {s.status === 'not_completed' && <span className="font-medium text-red-700"> · Could not do</span>}
                  {s.status === 'not_applicable' && ' · Not needed today'}
                </p>
                {s.remarks && <p className="mt-1 break-words text-sm text-ink-700">{s.remarks}</p>}
                {s.verificationStatus === 'rejected' && <p className="mt-1 text-sm font-medium text-red-700">Sent back by your manager{s.verificationNote ? `: ${s.verificationNote}` : ''}</p>}
                {!done && <button type="button" className="-ml-2 mt-1 min-h-11 rounded-md px-2 text-sm font-medium text-brand-700 active:bg-brand-50" onClick={() => setExplain(s)}>{s.status === 'pending' ? 'Could not do this' : 'Change reason'}</button>}
              </div>
            </li>
          );
        })}
      </ul>
      {explain && <ExplainModal sop={explain} busy={saving === explain.templateId} onClose={() => setExplain(null)} onSave={(status, remarks) => void save(explain, status, remarks)} />}
    </>
  );
}

function ExplainModal({ sop, busy, onClose, onSave }: { sop: Sop; busy: boolean; onClose: () => void; onSave: (status: SopStatus, remarks: string) => void }) {
  const [remarks, setRemarks] = useState(sop.remarks ?? '');
  const ok = remarks.trim().length >= 2;
  return (
    <Modal className="touch" open onClose={onClose} title={sop.title} description="Tell your manager why.">
      <div className="space-y-4">
        <Field label="Reason" required><textarea className="input min-h-24 text-base" maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
        <div className="grid gap-2">
          <button type="button" className="btn-primary min-h-12 text-base" disabled={!ok || busy} onClick={() => onSave('not_completed', remarks.trim())}>Save as could not do</button>
          <button type="button" className="btn-secondary min-h-12 text-base" disabled={!ok || busy} onClick={() => onSave('not_applicable', remarks.trim())}>Not needed today</button>
        </div>
      </div>
    </Modal>
  );
}
