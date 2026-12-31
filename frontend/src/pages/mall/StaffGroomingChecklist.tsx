import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { isQueued, SENT } from '../../lib/offline';
import { cx, todayDateString } from '../../lib/format';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Icon } from '../../components/icons';
import { Badge, Card, ConfirmDialog, EmptyState, Field, Skeleton, StatCard } from '../../components/ui';

/**
 * Daily Checklist → Staff Grooming. Ticking an item here saves it straight
 * away to the employee's grooming record for that date, which is the same
 * record the Attendance register shows, so it appears there as Checked too.
 */

type GroomStatus = 'completed' | 'pending' | 'not_applicable';

interface GroomItem { key: string; label: string; status: GroomStatus; checkedAt: string | null; checkedByName: string | null; source: string | null }
interface Compliance { checked: number; applicable: number; pending: number; notApplicable: number; isCompliant: boolean; label: string }
interface RosterEmployee {
  employeeId: number; employeeCode: string; fullName: string;
  gender: 'male' | 'female' | 'other' | null; genderMissing: boolean;
  floorName: string; sectionName: string; designationTitle: string;
  attendanceStatus: string; halfDaySession: string | null;
  items: GroomItem[]; compliance: Compliance;
}
interface Roster {
  date: string; locationId: number; isFuture: boolean; canEdit: boolean;
  summary: { employees: number; compliant: number; pendingEmployees: number; pendingItems: number; genderMissing: number };
  employees: RosterEmployee[];
}
interface GroomingUpdate { employeeId: number; locationId: number | null; date: string; items: GroomItem[]; compliance: Compliance }

interface SetupLike {
  floors: { id: number; name: string; locationId: number | null }[];
  locations: { id: number; name: string; code: string }[];
  defaultLocationId: number | null;
}

/** A section or department that somebody heads. */
export interface GroomingTeam { id: number; scopeType: 'department' | 'section'; name: string; locationId: number; locationName: string; departmentId: number | null; sectionId: number | null }
/** The team chosen on the head's other pages. */
const TEAM_KEY = 'my_section_unit';

type CellState = { state: 'saving' } | { state: 'failed'; status: GroomStatus; message: string };

const ATT_LABEL: Record<string, { label: string; tone: string }> = {
  present: { label: 'Present', tone: 'success' },
  late: { label: 'Present', tone: 'success' },
  holiday_present: { label: 'Holiday Present', tone: 'success' },
  half_day: { label: 'Half Day', tone: 'brand' },
  absent: { label: 'Absent', tone: 'danger' },
  on_leave: { label: 'On Leave', tone: 'neutral' },
  leave: { label: 'On Leave', tone: 'neutral' },
  on_duty: { label: 'On Duty', tone: 'brand' },
  weekly_off: { label: 'Weekly Off', tone: 'neutral' },
  holiday: { label: 'Holiday', tone: 'neutral' },
  not_marked: { label: 'Not Marked', tone: 'warning' },
};

/** Nobody checks the grooming of somebody who is not at work; the server leaves them out too. */
const AWAY = new Set(['absent', 'leave', 'on_leave', 'weekly_off', 'holiday']);

const cellKey = (employeeId: number, itemKey: string) => `${employeeId}:${itemKey}`;

const teamQuery = (t: GroomingTeam) => (t.scopeType === 'section' ? `&sectionId=${t.sectionId}` : `&departmentId=${t.departmentId}`);
/** What this page asks first for a team; also fetched ahead so it opens without internet. */
export const firstGroomingPath = (t: GroomingTeam, date: string) => `/mall/grooming?${new URLSearchParams({ locationId: String(t.locationId), date, compliance: 'all' })}${teamQuery(t)}`;

export default function StaffGroomingChecklist({ setup, teams }: { setup: SetupLike; teams?: GroomingTeam[] }) {
  const [teamId, setTeamId] = useState(() => Number(sessionStorage.getItem(TEAM_KEY)) || 0);
  const team = teams && (teams.find((t) => t.id === teamId) ?? teams[0]);
  const [shopId, setLocationId] = useState(String(setup.defaultLocationId ?? setup.locations[0]?.id ?? ''));
  const locationId = team ? String(team.locationId) : shopId;
  const teamFilter = team ? teamQuery(team) : '';
  const [date, setDate] = useState(todayDateString());
  const [floorId, setFloorId] = useState('');
  const [search, setSearch] = useState('');
  const [compliance, setCompliance] = useState<'all' | 'pending' | 'compliant' | 'gender_missing'>('all');
  const [roster, setRoster] = useState<Roster | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [cells, setCells] = useState<Record<string, CellState>>({});
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    if (!locationId) return;
    const id = ++reqId.current;
    setLoading(true);
    const q = new URLSearchParams({ locationId, date, compliance });
    if (floorId) q.set('floorId', floorId);
    if (search.trim()) q.set('search', search.trim());
    try {
      const res = await api.get<Roster>(`/mall/grooming?${q}${teamFilter}`);
      if (id === reqId.current) { setRoster(res); setError(''); }
    } catch (e) {
      if (id === reqId.current) setError(errorMessage(e));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [locationId, teamFilter, date, floorId, search, compliance]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [load, search]);

  useEffect(() => { const again = () => void load(); window.addEventListener(SENT, again); return () => window.removeEventListener(SENT, again); }, [load]);

  const patchEmployee = useCallback((u: GroomingUpdate) => {
    setRoster((r) => {
      if (!r || r.date !== u.date || r.locationId !== u.locationId) return r;
      if (!r.employees.some((e) => e.employeeId === u.employeeId)) return r;
      const employees = r.employees.map((e) => (e.employeeId === u.employeeId ? { ...e, items: u.items, compliance: u.compliance } : e));
      return {
        ...r,
        employees,
        summary: {
          ...r.summary,
          compliant: employees.filter((e) => e.compliance.isCompliant).length,
          pendingEmployees: employees.filter((e) => e.compliance.pending > 0).length,
          pendingItems: employees.reduce((n, e) => n + e.compliance.pending, 0),
        },
      };
    });
  }, []);

  // Changes made by anyone else (or from the Attendance register) show up live.
  useSocketEvent('grooming:updated', (payload) => patchEmployee(payload as GroomingUpdate));
  useSocketEvent('attendance:updated', (payload) => {
    const p = payload as { date?: string; reason?: string } | undefined;
    if (p?.reason !== 'grooming' && (!p?.date || p.date === date)) void load();
  });

  const save = useCallback(async (emp: RosterEmployee, itemKey: string, status: GroomStatus) => {
    const key = cellKey(emp.employeeId, itemKey);
    setCells((c) => ({ ...c, [key]: { state: 'saving' } }));
    // Show the tick at once; the server answer replaces it.
    setRoster((r) => r && {
      ...r,
      employees: r.employees.map((e) => (e.employeeId === emp.employeeId
        ? { ...e, items: e.items.map((i) => (i.key === itemKey ? { ...i, status } : i)) }
        : e)),
    });
    try {
      const res = await api.put<GroomingUpdate>('/mall/grooming/item', {
        employeeId: emp.employeeId, locationId: Number(locationId), date, itemKey, status,
      });
      if (isQueued(res)) void load(); else patchEmployee(res);
      setCells((c) => { const n = { ...c }; delete n[key]; return n; });
      setLastSaved(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch (e) {
      // Keep the change pending so it can be retried; never pretend it saved.
      setCells((c) => ({ ...c, [key]: { state: 'failed', status, message: errorMessage(e) } }));
    }
  }, [date, locationId, patchEmployee, load]);

  const tickAll = async (emp: RosterEmployee) => {
    for (const item of emp.items) if (item.status === 'pending') await save(emp, item.key, 'completed');
  };

  // Many people at once: everything, or one item. Whoever is not in order is unticked afterwards.
  const [many, setMany] = useState<{ key?: string; label?: string } | null>(null);
  const [manyBusy, setManyBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pendingFor = (key?: string) => (roster?.employees ?? []).filter((e) => !AWAY.has(e.attendanceStatus) && e.items.some((i) => i.status === 'pending' && (!key || i.key === key)));
  const checkMany = async () => {
    if (!many) return;
    setManyBusy(true);
    try {
      const res = await api.post<{ people: number }>('/mall/grooming/check-many', { locationId: Number(locationId), date, employeeIds: pendingFor(many.key).map((e) => e.employeeId), itemKey: many.key });
      const people = isQueued(res) ? pendingFor(many.key).length : res.people;
      setNotice(`${people} ${people === 1 ? 'person' : 'people'} ticked. Now untick whoever is not in order.`);
      setLastSaved(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      await load();
    } catch (e) {
      setNotice('');
      setError(errorMessage(e));
    } finally {
      setManyBusy(false);
      setMany(null);
    }
  };

  const failed = useMemo(() => Object.entries(cells).filter(([, v]) => v.state === 'failed') as [string, Extract<CellState, { state: 'failed' }>][], [cells]);
  const saving = Object.values(cells).some((v) => v.state === 'saving');

  const retryAll = useCallback(() => {
    if (!roster) return;
    for (const [key, v] of failed) {
      const [empId, itemKey] = key.split(':');
      const emp = roster.employees.find((e) => e.employeeId === Number(empId));
      if (emp) void save(emp, itemKey, v.status);
    }
  }, [failed, roster, save]);

  // Retry automatically when the connection comes back.
  useEffect(() => {
    const onOnline = () => retryAll();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [retryAll]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (failed.length === 0 && !saving) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [failed.length, saving]);

  const itemColumns = useMemo(() => {
    const cols: { key: string; label: string }[] = [];
    for (const e of roster?.employees ?? []) for (const i of e.items) if (!cols.some((c) => c.key === i.key)) cols.push({ key: i.key, label: i.label });
    return cols;
  }, [roster]);

  const floors = setup.floors.filter((f) => f.locationId === null || String(f.locationId) === locationId);
  const editable = Boolean(roster?.canEdit && !roster.isFuture);

  const saveState = failed.length > 0 ? (
    <span className="inline-flex items-center gap-2 text-xs font-medium text-red-700">
      {failed.length} change{failed.length > 1 ? 's' : ''} not saved: {failed[0][1].message}
      <button type="button" className="btn-secondary btn-sm" onClick={retryAll}>Retry</button>
    </span>
  ) : saving ? (
    <span className="text-xs text-ink-500">Saving…</span>
  ) : lastSaved ? (
    <span className="text-xs text-emerald-700">All changes saved · {lastSaved}</span>
  ) : (
    <span className="text-xs text-ink-500">Ticks save automatically and update Attendance</span>
  );

  return (
    <div className="space-y-4">
      <Card className="card-pad">
        <div className={cx('grid grid-cols-2 gap-3', team ? 'lg:grid-cols-4' : 'lg:grid-cols-5')}>
          {team ? (
            <div className="col-span-2 lg:col-span-1"><Field label="Team">
              <select className="input" value={team.id} onChange={(e) => { setTeamId(Number(e.target.value)); sessionStorage.setItem(TEAM_KEY, e.target.value); }}>
                {teams!.map((t) => <option key={t.id} value={t.id}>{t.name}, {t.locationName}</option>)}
              </select>
            </Field></div>
          ) : <div className="col-span-2 sm:col-span-1"><Field label="Shop">
            <select className="input" value={locationId} onChange={(e) => { setLocationId(e.target.value); setFloorId(''); }}>
              {setup.locations.length === 0 && <option value="">No shop assigned</option>}
              {setup.locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
            </select>
          </Field></div>}
          <Field label="Date">
            <input type="date" className="input" value={date} max={todayDateString()} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </Field>
          {!team && <Field label="Floor">
            <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
              <option value="">All floors</option>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>}
          <Field label="Show">
            <select className="input" value={compliance} onChange={(e) => setCompliance(e.target.value as typeof compliance)}>
              <option value="all">All employees</option>
              <option value="pending">Pending items</option>
              <option value="compliant">Fully compliant</option>
              <option value="gender_missing">Gender not recorded</option>
            </select>
          </Field>
          <div className={cx('lg:col-span-1', team && 'col-span-2')}><Field label="Search">
            <input className="input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} />
          </Field></div>
        </div>
      </Card>

      {roster && (
        <p className="text-sm text-ink-700 sm:hidden" aria-live="polite">
          <strong className="font-semibold text-ink-900">{roster.summary.compliant} of {roster.summary.employees} complete.</strong>
          {roster.summary.pendingItems > 0 && ` ${roster.summary.pendingItems} items left to check.`}
          {roster.summary.genderMissing > 0 && <span className="text-red-700"> Gender not recorded for {roster.summary.genderMissing}.</span>}
        </p>
      )}
      {roster && (
        <div className="hidden grid-cols-2 gap-3 sm:grid lg:grid-cols-5">
          <StatCard label="Employees" value={roster.summary.employees} tone="neutral" onClick={() => setCompliance('all')} />
          <StatCard label="Fully compliant" value={roster.summary.compliant} tone="success" onClick={() => setCompliance('compliant')} />
          <StatCard label="With pending items" value={roster.summary.pendingEmployees} tone="warning" onClick={() => setCompliance('pending')} />
          <StatCard label="Pending items" value={roster.summary.pendingItems} tone="warning" onClick={() => setCompliance('pending')} />
          <StatCard label="Gender not recorded" value={roster.summary.genderMissing} tone={roster.summary.genderMissing ? 'danger' : 'neutral'} onClick={() => setCompliance('gender_missing')} />
        </div>
      )}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3">
          <div>
            <h3 className="text-sm font-semibold text-ink-800">Staff grooming checklist</h3>
            <p className="hidden text-xs text-ink-500 sm:block">Hair Tied applies to women only. Items count toward compliance unless marked N/A.</p>
          </div>
          {saveState}
        </div>
        {editable && (pendingFor().length > 0 || notice) && (
          <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 px-4 py-3">
            {pendingFor().length > 0 && <button type="button" className="btn-primary min-h-11 w-full sm:min-h-0 sm:w-auto" onClick={() => setMany({})}>Tick everything for all {pendingFor().length}</button>}
            <p className="text-sm text-ink-700" aria-live="polite">{notice || 'Then untick only the people who are not in order.'}</p>
          </div>
        )}
        {error && <div className="px-4 py-3 text-sm text-red-700">{error}</div>}
        {!roster && !error && <div className="p-4"><Skeleton lines={6} /></div>}
        {roster && roster.isFuture && <div className="px-4 py-3 text-sm text-amber-700">Grooming cannot be recorded for a future date.</div>}
        {roster && roster.employees.length === 0 && !loading && (
          <EmptyState title="No employees" description="No active employees match this shop and filter." compact />
        )}
        {roster && roster.employees.length > 0 && (
          <ul className="divide-y divide-ink-100 lg:hidden">
            {roster.employees.map((emp) => {
              const att = ATT_LABEL[emp.attendanceStatus] ?? ATT_LABEL.not_marked;
              const saving = emp.items.some((i) => cells[cellKey(emp.employeeId, i.key)]?.state === 'saving');
              return (
                <li key={emp.employeeId} className="space-y-2 px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-base font-medium text-ink-900">{emp.fullName}</p>
                      <p className="truncate text-xs text-ink-500">{emp.employeeCode} · {team ? emp.designationTitle : `${emp.floorName}, ${emp.sectionName}`}</p>
                    </div>
                    <Badge tone={att.tone}>{att.label}</Badge>
                  </div>
                  {emp.genderMissing && <p className="text-xs text-red-700">Gender not recorded. Ask your administrator to add it.</p>}
                  <div className="grid grid-cols-2 gap-1.5" role="group" aria-label={`Grooming of ${emp.fullName}`}>
                    {emp.items.map((item) => {
                      const cell = cells[cellKey(emp.employeeId, item.key)];
                      const on = item.status === 'completed';
                      return (
                        <button key={item.key} type="button" aria-pressed={on} disabled={!editable || saving || item.status === 'not_applicable'}
                          onClick={() => void save(emp, item.key, on ? 'pending' : 'completed')}
                          className={cx('flex min-h-11 items-center gap-2 rounded-lg border px-2.5 text-left text-sm font-medium leading-tight', cell?.state === 'failed' ? 'border-red-400 bg-red-50 text-red-800' : on ? 'border-emerald-600 bg-emerald-50 text-emerald-900' : 'border-ink-300 bg-surface text-ink-700')}>
                          <span className={cx('flex h-5 w-5 shrink-0 items-center justify-center rounded border', on ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-ink-400')}>{on && <Icon name="check" size={14} />}</span>
                          <span className="min-w-0">{item.label}{cell?.state === 'failed' ? ' (not saved)' : item.status === 'not_applicable' ? ' (N/A)' : ''}</span>
                        </button>
                      );
                    })}
                    {editable && emp.compliance.pending > 1 && (
                      <button type="button" disabled={saving} aria-label={`All good for ${emp.fullName}`} className="min-h-11 rounded-lg bg-brand-50 px-2.5 text-sm font-semibold text-brand-700" onClick={() => void tickAll(emp)}>All good</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {roster && roster.employees.length > 0 && (
          <div className="hidden overflow-x-auto lg:block">
            <table className="table-base min-w-[900px]">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Gender</th>
                  <th>Floor / Section</th>
                  <th>Attendance</th>
                  {itemColumns.map((c) => (
                    <th key={c.key} className="text-center">
                      {c.label}
                      {editable && pendingFor(c.key).length > 0 && <button type="button" className="mx-auto mt-1 block text-xs font-semibold text-brand-700 hover:underline" aria-label={`Tick ${c.label} for all`} onClick={() => setMany(c)}>Tick all</button>}
                    </th>
                  ))}
                  <th>Compliance</th>
                </tr>
              </thead>
              <tbody>
                {roster.employees.map((emp) => {
                  const att = ATT_LABEL[emp.attendanceStatus] ?? ATT_LABEL.not_marked;
                  return (
                    <tr key={emp.employeeId}>
                      <td>
                        <p className="font-medium text-ink-800">{emp.fullName}</p>
                        <p className="text-[11px] text-ink-500">{emp.employeeCode} · {emp.designationTitle}</p>
                      </td>
                      <td>
                        {emp.genderMissing
                          ? <Badge tone="danger">Not recorded – fix employee record</Badge>
                          : <span className="capitalize">{emp.gender}</span>}
                      </td>
                      <td className="text-xs">{emp.floorName}<br /><span className="text-ink-500">{emp.sectionName}</span></td>
                      <td>
                        <Badge tone={att.tone}>
                          {att.label}{emp.attendanceStatus === 'half_day' && emp.halfDaySession ? ` (${emp.halfDaySession === 'morning' ? 'Morning' : 'Afternoon'})` : ''}
                        </Badge>
                      </td>
                      {itemColumns.map((c) => {
                        const item = emp.items.find((i) => i.key === c.key);
                        if (!item) return <td key={c.key} className="text-center text-ink-300" title="Does not apply">—</td>;
                        const cell = cells[cellKey(emp.employeeId, item.key)];
                        const checked = item.status === 'completed';
                        return (
                          <td key={c.key} className="text-center">
                            <label className={cx('inline-flex flex-col items-center gap-0.5', editable ? 'cursor-pointer' : 'cursor-not-allowed opacity-70')}
                              title={item.checkedAt ? `Checked by ${item.checkedByName ?? '—'} at ${item.checkedAt}` : undefined}>
                              <input
                                type="checkbox"
                                className="h-5 w-5 accent-emerald-600"
                                aria-label={`${item.label} for ${emp.fullName}`}
                                checked={checked}
                                disabled={!editable || cell?.state === 'saving' || item.status === 'not_applicable'}
                                onChange={(e) => void save(emp, item.key, e.target.checked ? 'completed' : 'pending')}
                              />
                              <span className={cx('text-[10px]', item.status === 'not_applicable' ? 'text-ink-400' : checked ? 'text-emerald-700' : 'text-amber-700')}>
                                {cell?.state === 'saving' ? 'Saving…' : cell?.state === 'failed' ? 'Not saved' : item.status === 'not_applicable' ? 'N/A' : checked ? 'Checked' : 'Pending'}
                              </span>
                            </label>
                          </td>
                        );
                      })}
                      <td>
                        <Badge tone={emp.compliance.isCompliant ? 'success' : 'warning'}>{emp.compliance.label}</Badge>
                        {editable && emp.compliance.pending > 1 && <button type="button" className="mt-1 block text-xs font-semibold text-brand-700 hover:underline" aria-label={`Tick everything for ${emp.fullName}`} onClick={() => void tickAll(emp)}>All good</button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <ConfirmDialog open={many !== null} title={many?.label ? `Tick ${many.label} for everyone?` : 'Tick everything for everyone?'}
        description={`${pendingFor(many?.key).length} people in this list are marked as in order. People who are absent, on leave or off are left out. Untick anyone who is not in order afterwards.`}
        confirmLabel="Tick all" tone="brand" busy={manyBusy} onClose={() => setMany(null)} onConfirm={() => void checkMany()} />
    </div>
  );
}
