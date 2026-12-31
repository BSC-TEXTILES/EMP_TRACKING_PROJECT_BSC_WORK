import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Badge, Card, ConfirmDialog, EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { findOldHeadTasks, OldHeadTasksModal, type OldHeadOffer } from './OldHeadTasks';
import type { MasterData, Permissions } from './types';

type HeadScope = 'department' | 'section';

interface HeadRole { id: number; slug: string; name: string; sopCount: number }

interface Head {
  id: number;
  employeeId: number;
  fullName: string;
  employeeCode: string;
  photoUrl: string | null;
  isActive: boolean;
  canSignIn: boolean;
  reportsTo: { name: string; role: string } | null;
  locationId: number;
  locationName: string;
  scopeType: HeadScope;
  departmentId: number | null;
  sectionId: number | null;
  unitName: string;
  hasStockDepartment: boolean;
  roleId: number;
  roleName: string;
  teamCount: number;
  sopCount: number;
  ready: { attendance: boolean; stock: boolean };
  toPlace: number;
}

interface Unit { key: string; scopeType: HeadScope; id: number; name: string; detail: string; employees: number; heads: Head[] }

interface Person { id: number; fullName: string; employeeCode: string; photoUrl?: string | null; designationTitle: string | null; roleName: string; roleId?: number | null }

interface TeamMember {
  id: number; fullName: string; employeeCode: string; photoUrl: string | null; designationTitle: string | null;
  departmentName: string | null; sectionName: string | null; headId: number | null; headName: string | null; inTeam: boolean;
}

/** Best guess at the head role from the unit's name; the administrator can change it. */
function suggestRole(roles: HeadRole[], name: string, scope: HeadScope): string {
  const n = name.toLowerCase();
  const slug =
    n.includes('saree') ? (scope === 'department' ? 'saree_department_head' : 'saree_section_supervisor')
    : n.includes('kid') ? 'kids_supervisor'
    : n.includes('ladies') || n.includes('women') ? 'ladies_supervisor'
    : /\bmen/.test(n) ? 'mens_supervisor'
    : n.includes('cash') ? 'cashier_supervisor'
    : n.includes('bill') ? 'billing_supervisor'
    : n.includes('pack') ? 'packing_supervisor'
    : /house\s*-?\s*keep/.test(n) ? 'housekeeping_supervisor'
    : n.includes('maintenance') ? 'floor_maintenance_supervisor'
    : n.includes('inward') || n.includes('stock') ? 'stock_inward_outward_manager'
    : 'section_supervisor';
  return String((roles.find((r) => r.slug === slug) ?? roles[0])?.id ?? '');
}

function roleLabel(role: HeadRole): string {
  return `${role.name} (${role.sopCount === 0 ? 'no daily SOPs yet' : `${role.sopCount} daily SOPs`})`;
}

export function HeadsTab({ data, perms }: { data: MasterData; perms: Permissions }) {
  const { toast } = useToast();
  const stores = useMemo(() => data.locations.filter((l) => l.isActive && (l.floorCount > 0 || l.sectionCount > 0 || l.departmentCount > 0)), [data.locations]);
  const [params] = useSearchParams();
  const [locationId, setLocationId] = useState(() => String((stores.find((l) => String(l.id) === params.get('store')) ?? stores[0])?.id ?? ''));
  const asked = params.get('show');
  const [view, setView] = useState<'both' | HeadScope>(asked === 'department' || asked === 'section' ? asked : 'both');
  const [search, setSearch] = useState('');
  const [heads, setHeads] = useState<Head[]>([]);
  const [roles, setRoles] = useState<HeadRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [assigning, setAssigning] = useState<{ scope: HeadScope; unit?: Unit; head?: Head } | null>(null);
  const [placing, setPlacing] = useState<number | null>(null);
  const [teamOf, setTeamOf] = useState<Head | null>(null);
  const [roleOf, setRoleOf] = useState<Head | null>(null);
  const [removing, setRemoving] = useState<Head | null>(null);
  const [offer, setOffer] = useState<OldHeadOffer | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!locationId || !perms.assign) { setLoading(false); return; }
    try {
      const res = await api.get<{ heads: Head[]; roles: HeadRole[] }>(`/store-org/heads?locationId=${locationId}`);
      setHeads(res.heads);
      setRoles(res.roles);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [locationId, perms.assign]);

  useEffect(() => { setLoading(true); void load(); }, [load]);
  useSocketEvent('org:structure-updated', () => void load());
  useSocketEvent('employees:updated', () => void load());

  const { sections, departments, groups } = useMemo(() => {
    const at = Number(locationId);
    const sectionRows = data.sections.filter((s) => s.isActive && s.locationId === at);
    const toUnit = (s: (typeof sectionRows)[number]): Unit => ({
      key: `s${s.id}`, scopeType: 'section', id: s.id, name: s.name, employees: s.employeeCount,
      detail: [s.floorName, s.departmentName].filter(Boolean).join(', '),
      heads: heads.filter((h) => h.scopeType === 'section' && h.sectionId === s.id),
    });
    const depts: Unit[] = data.departments.filter((d) => d.isActive && (d.locationId === at || (d.locationId === null && heads.some((h) => h.departmentId === d.id)))).map((d) => ({
      key: `d${d.id}`, scopeType: 'department', id: d.id, name: d.name, employees: d.employeeCount,
      detail: `${d.sectionCount} section${d.sectionCount === 1 ? '' : 's'}`,
      heads: heads.filter((h) => h.scopeType === 'department' && h.departmentId === d.id),
    }));
    const listed = new Set(depts.map((d) => d.id));
    const loose = sectionRows.filter((s) => !s.departmentId || !listed.has(s.departmentId)).map(toUnit);
    return {
      sections: sectionRows.map(toUnit), departments: depts,
      groups: [
        ...depts.map((d) => ({ key: d.key, department: d as Unit | null, sections: sectionRows.filter((s) => s.departmentId === d.id).map(toUnit) })),
        ...(loose.length > 0 ? [{ key: 'loose', department: null, sections: loose }] : []),
      ],
    };
  }, [data.sections, data.departments, heads, locationId]);
  const unitsOf = (scope: HeadScope) => (scope === 'section' ? sections : departments);
  const matches = useCallback((u: Unit) => {
    const q = search.trim().toLowerCase();
    return !q || u.name.toLowerCase().includes(q) || u.heads.some((h) => h.fullName.toLowerCase().includes(q) || h.employeeCode.toLowerCase().includes(q));
  }, [search]);
  const all = view === 'both' ? [...departments, ...sections] : unitsOf(view);
  const units = all.filter(matches);
  /** A department stays in the list when one of its sections matches, and the other way round. */
  const shownGroups = groups.flatMap((g) => {
    if (g.department && matches(g.department)) return [g];
    const own = g.sections.filter(matches);
    return own.length > 0 ? [{ ...g, sections: own }] : [];
  });
  const withoutHead = units.filter((u) => u.heads.length === 0).length;

  const placeTeam = async (h: Head) => {
    setPlacing(h.id);
    try {
      const { placed } = await api.post<{ placed: number }>(`/store-org/heads/${h.id}/place-team`, {});
      toast(`${placed} ${placed === 1 ? 'person now reports' : 'people now report'} to ${h.fullName}.`, 'success');
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setPlacing(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      const res = await api.del<{ roleRestored: boolean }>(`/store-org/heads/${removing.id}`);
      toast(`${removing.fullName} is no longer head of ${removing.unitName}.${res?.roleRestored ? ' Their earlier role is back.' : ''}`, 'success');
      setRemoving(null);
      await load();
      if (removing.scopeType === 'department' && removing.departmentId) setOffer(await findOldHeadTasks(removing.locationId, removing.departmentId, removing.unitName));
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  /** Old shared tasks can be handed over one department at a time. */
  const firstOffer = async (chosen: Unit[]): Promise<OldHeadOffer | null> => {
    for (const unit of chosen) {
      const found = await findOldHeadTasks(Number(locationId), unit.id, unit.name);
      if (found) return found;
    }
    return null;
  };

  const unitCard = (unit: Unit) => (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className={`break-words font-semibold text-ink-900 ${unit.scopeType === 'department' ? 'text-base' : 'text-sm'}`}>{unit.name}</h3>
          <p className="text-xs text-ink-600">{unit.scopeType === 'department' ? 'Department' : 'Section'}{unit.detail ? `, ${unit.detail}` : ''}, {unit.employees} employee{unit.employees === 1 ? '' : 's'}{unit.heads.length > 1 ? `, ${unit.heads.length} heads` : ''}</p>
        </div>
        <button type="button" className={`${unit.heads.length ? 'btn-secondary' : 'btn-primary'} btn-sm shrink-0 max-sm:min-h-11`} onClick={() => setAssigning({ scope: unit.scopeType, unit })}>
          {unit.heads.length ? 'Add another' : 'Assign head'}
        </button>
      </div>
        {unit.heads.map((h) => {
          const also = heads.filter((o) => o.employeeId === h.employeeId && o.scopeType === h.scopeType && o.id !== h.id).map((o) => o.unitName);
          const blocked = !h.ready.attendance || !h.ready.stock;
          return (
            <div key={h.id} className="mt-3 border-t border-ink-100 pt-3">
              <div className="flex items-center gap-2.5">
                <Avatar name={h.fullName} src={h.photoUrl} size={36} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink-900">{h.fullName}</p>
                  <p className="truncate text-xs text-ink-500">{h.employeeCode} · {h.roleName}</p>
                </div>
                {!h.isActive ? <Badge tone="danger">Inactive</Badge> : <Badge tone={blocked || !h.canSignIn ? 'warning' : 'success'}>{blocked ? 'Needs a role' : h.canSignIn ? 'Ready' : 'No login yet'}</Badge>}
              </div>
              {h.reportsTo && <p className="mt-2 text-xs text-ink-600">Reports to <span className="font-medium text-ink-800">{h.reportsTo.name}</span> · {h.reportsTo.role}</p>}
              {also.length > 0 && <p className="mt-2 text-xs text-ink-600">Also head of {also.join(', ')}</p>}
              {h.toPlace > 0 && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-ink-50 px-3 py-2 text-xs text-ink-700">
                  <span>{h.toPlace} {h.toPlace === 1 ? 'person here has' : 'people here have'} no manager of their own yet.</span>
                  <button type="button" className="btn-secondary btn-sm max-sm:min-h-11" disabled={placing !== null} onClick={() => void placeTeam(h)}>{placing === h.id ? 'Saving…' : 'Make them report to this head'}</button>
                </div>
              )}
              {h.isActive && !h.canSignIn && (
                <p className="mt-2 text-xs text-amber-800">They cannot sign in yet. Press Give access for them in <Link className="font-medium underline" to="/admin/user-access">User Access</Link>.</p>
              )}
              {blocked && (
                <p className="mt-2 text-xs text-amber-800">
                  The role "{h.roleName}" cannot {[!h.ready.attendance && 'mark attendance', !h.ready.stock && 'enter stock'].filter(Boolean).join(' or ')}. Give them a head role.
                </p>
              )}
              {!blocked && h.sopCount === 0 && <p className="mt-2 text-xs text-ink-600">No daily SOPs are set up for this role yet. Add them in Role SOPs.</p>}
              {!h.hasStockDepartment && <p className="mt-2 text-xs text-amber-800">This section has no department, so stock cannot be entered. Set one in the Sections tab.</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn-primary btn-sm max-sm:min-h-11" onClick={() => setTeamOf(h)}>Team ({h.teamCount})</button>
                <button type="button" className="btn-secondary btn-sm max-sm:min-h-11" onClick={() => setRoleOf(h)}>Change role</button>
                {unitsOf(unit.scopeType).length > 1 && <button type="button" className="btn-secondary btn-sm max-sm:min-h-11" onClick={() => setAssigning({ scope: unit.scopeType, head: h })}>More {unit.scopeType}s</button>}
                <button type="button" className="btn-ghost btn-sm max-sm:min-h-11 text-red-700" onClick={() => setRemoving(h)}>Remove</button>
              </div>
            </div>
          );
        })}
    </>
  );

  if (!perms.assign) {
    return <Card><EmptyState title="Heads are assigned by an administrator" description="Ask your HR or store administrator to change who looks after a section." /></Card>;
  }

  return (
    <div className="space-y-4">
      <Card className="card-pad space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Store">
            <select className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              {stores.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <Field label="Show">
            <select className="input" value={view} onChange={(e) => setView(e.target.value as typeof view)}>
              <option value="both">Departments with their sections</option>
              <option value="section">Sections only</option>
              <option value="department">Departments only</option>
            </select>
          </Field>
          <Field label="Search">
            <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Department, section or head" />
          </Field>
        </div>
        <p className="text-sm text-ink-600">
          A department or section can have two or three heads; they share the work and see the same people. A section head reports to the department head, who reports to the Assistant Store Manager.
          {!loading && units.length > 0 && <span className="font-medium text-ink-800"> {withoutHead === 0 ? 'Every one has a head.' : `${withoutHead} of ${units.length} still need a head.`}</span>}
        </p>
        <details className="rounded-md border border-ink-200 text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center px-3 font-medium text-ink-900">What a head can and cannot do</summary>
          <div className="grid gap-4 border-t border-ink-200 px-3 py-3 text-ink-700 sm:grid-cols-2">
            <div>
              <p className="font-medium text-ink-900">Can do, for their own people only</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                <li>Mark attendance and ask for shift changes</li>
                <li>Enter stock and parcels</li>
                <li>Do and give tasks, and tick daily SOPs</li>
                <li>Decide leave of their people; with several heads, one answer is enough</li>
                <li>As department head: check the end-of-day reports of the sections</li>
                <li>Raise issues and questions, and send the end-of-day report</li>
                <li>Ask for an employee of another department</li>
                <li>Edit employee information, add documents and photos, and ask for a resignation</li>
                <li>Add sections and rename them, and keep the checklist</li>
                <li>Make attendance reports, and ask HR, maintenance or stationery for something</li>
              </ul>
            </div>
            <div>
              <p className="font-medium text-ink-900">Closed to heads</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                <li>Other departments and other stores</li>
                <li>HR pages, salaries and travel</li>
                <li>Organisation, roles and settings</li>
                <li>Reports of the whole store and activity tracking</li>
              </ul>
              <p className="mt-2">A head reports to the Assistant Store Manager, then the Store Manager, then the Super Admin. This is set by itself when you add a head. Leave goes to the next role; employee requests and resignations go to the store managers, the Data Analyst and the Super Admin. Somebody who also has a store manager, HR or administrator role keeps that access.</p>
            </div>
          </div>
        </details>
        <div className="flex flex-wrap gap-2">
          {(view === 'both' ? (['department', 'section'] as const) : [view]).filter((k) => unitsOf(k).length > 1).map((k) => (
            <button key={k} type="button" className="btn-secondary max-sm:min-h-11 max-sm:w-full" disabled={loading} onClick={() => setAssigning({ scope: k })}>Assign one head to several {k}s</button>
          ))}
        </div>
      </Card>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
          <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {loading ? (
        <Card className="card-pad"><Skeleton lines={6} /></Card>
      ) : units.length === 0 ? (
        <Card><EmptyState title={search ? 'Nothing matches that search' : 'No departments or sections in this store yet'} description={search ? 'Try another name.' : 'Add them in the Departments and Sections tabs first.'} /></Card>
      ) : (
        view === 'both' ? (
          <div className="space-y-4">
            {shownGroups.map((g) => (
              <Card key={g.key} className="overflow-hidden">
                <div className="p-4">{g.department ? unitCard(g.department) : <h3 className="text-base font-semibold text-ink-900">Sections without a department</h3>}</div>
                {g.sections.length > 0 && (
                  <div className="grid grid-cols-1 gap-3 border-t border-ink-200 bg-ink-50 p-3 sm:p-4 lg:grid-cols-2">
                    {g.sections.map((u) => <div key={u.key} className="min-w-0 rounded-lg border border-ink-200 bg-surface p-3.5">{unitCard(u)}</div>)}
                  </div>
                )}
              </Card>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{units.map((u) => <Card key={u.key} className="p-4">{unitCard(u)}</Card>)}</div>
        )
      )}

      {assigning && <AssignModal start={assigning} scope={assigning.scope} units={unitsOf(assigning.scope)} locationId={Number(locationId)} roles={roles} heads={heads} onClose={() => setAssigning(null)}
        onDone={(chosen) => {
          const { scope } = assigning;
          setAssigning(null);
          void load();
          if (scope === 'department') void firstOffer(chosen).then(setOffer);
        }} />}
      {offer && <OldHeadTasksModal offer={offer} onClose={() => setOffer(null)} />}
      {roleOf && <RoleModal head={roleOf} roles={roles} onClose={() => setRoleOf(null)} onDone={() => { setRoleOf(null); void load(); }} />}
      {teamOf && <TeamModal head={teamOf} onClose={() => setTeamOf(null)} onChanged={() => void load()} />}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
        title={`Remove ${removing?.fullName ?? ''} as head?`}
        description={`They will stop seeing the employees of ${removing?.unitName ?? ''}. The employees stay in the ${removing?.scopeType ?? 'section'}, and those placed under this head move to the other head, or to this person's own manager.`}
        confirmLabel="Remove head"
        busy={busy}
      />
    </div>
  );
}

function AssignModal({ start, scope, units, locationId, roles, heads, onClose, onDone }: {
  start: { unit?: Unit; head?: Head }; scope: HeadScope; units: Unit[]; locationId: number; roles: HeadRole[]; heads: Head[];
  onClose: () => void; onDone: (chosen: Unit[]) => void;
}) {
  const { toast } = useToast();
  const fixed = start.head;
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(!fixed);
  const [person, setPerson] = useState<Person | null>(fixed ? { id: fixed.employeeId, fullName: fixed.fullName, employeeCode: fixed.employeeCode, designationTitle: null, roleName: fixed.roleName } : null);
  const [picked, setPicked] = useState<number[]>(start.unit ? [start.unit.id] : []);
  const [unitSearch, setUnitSearch] = useState('');
  const [roleId, setRoleId] = useState(() => (fixed ? 'keep' : suggestRole(roles, start.unit?.name ?? '', scope)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (fixed) return undefined;
    let live = true;
    setLoading(true);
    const t = window.setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ locationId: String(locationId), status: 'active', pageSize: '20', page: '1', sortBy: 'name_asc' });
        if (search.trim()) qs.set('search', search.trim());
        const res = await api.get<{ items: Person[] }>(`/employees?${qs.toString()}`);
        if (live) setPeople(res.items);
      } catch (err) {
        if (live) setError(errorMessage(err));
      } finally {
        if (live) setLoading(false);
      }
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
  }, [search, locationId, fixed]);

  const headOf = (employeeId: number) => heads.filter((h) => h.employeeId === employeeId && h.scopeType === scope);
  const held = new Set(person ? headOf(person.id).map((h) => (scope === 'section' ? h.sectionId : h.departmentId)) : []);
  const chosen = units.filter((u) => picked.includes(u.id) && !held.has(u.id));
  const q = unitSearch.trim().toLowerCase();
  // The one the screen was opened from comes first.
  const shownUnits = [...units].sort((a, b) => Number(b.id === start.unit?.id) - Number(a.id === start.unit?.id)).filter((u) => !q || u.name.toLowerCase().includes(q));

  const choose = (p: Person) => {
    setPerson(p);
    // Someone who is a head already has a working role; leave it alone unless it is changed here.
    if (headOf(p.id).length > 0) setRoleId('keep');
  };

  const save = async () => {
    if (!person || chosen.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post<{ placed: number }>('/store-org/heads', {
        employeeId: person.id, locationId, scopeType: scope, unitIds: chosen.map((u) => u.id),
        roleId: roleId === 'keep' ? null : Number(roleId), placeTeam: true,
      });
      toast(`${person.fullName} is now head of ${chosen.length === 1 ? chosen[0].name : `${chosen.length} ${scope}s`}.${res.placed ? ` ${res.placed} ${res.placed === 1 ? 'person reports' : 'people report'} to them.` : ''}`, 'success');
      onDone(chosen);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="lg"
      title={fixed ? `More ${scope}s for ${fixed.fullName}` : start.unit ? `Assign a head to ${start.unit.name}` : `Assign one head to several ${scope}s`}
      description={fixed ? `Tick the other ${scope}s this person should look after.` : `Choose the person, then tick every ${scope} they look after.`}
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={!person || chosen.length === 0 || busy} onClick={() => void save()}>{busy ? 'Saving…' : chosen.length > 1 ? `Assign to ${chosen.length} ${scope}s` : 'Assign head'}</button></>}>
      <div className="space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <div className={fixed ? '' : 'grid grid-cols-1 gap-4 md:grid-cols-2'}>
          {!fixed && (
            <div className="min-w-0 space-y-2">
              <Field label="Employee">
                <input className="input max-sm:min-h-11" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or employee ID" />
              </Field>
              <div className="max-h-64 overflow-y-auto rounded-md border border-ink-200" role="radiogroup" aria-label="Employees in this store">
                {loading ? <div className="p-3"><Skeleton lines={3} /></div> : people.length === 0 ? <p className="p-3 text-sm text-ink-500">No active employee in this store matches.</p> : people.map((p) => {
                  const already = headOf(p.id).map((h) => h.unitName);
                  return (
                    <label key={p.id} className={`flex min-h-12 cursor-pointer items-center gap-3 border-b border-ink-100 px-3 py-2 last:border-0 ${person?.id === p.id ? 'bg-brand-50' : 'hover:bg-ink-50'}`}>
                      <input type="radio" name="head" checked={person?.id === p.id} onChange={() => choose(p)} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-ink-900">{p.fullName}</span>
                        <span className="block truncate text-xs text-ink-500">{p.employeeCode} · {already.length ? `Head of ${already.join(', ')}` : p.designationTitle ?? p.roleName}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          <div className="space-y-2">
            <Field label={`${scope === 'section' ? 'Sections' : 'Departments'} (${chosen.length} chosen)`}>
              <input className="input max-sm:min-h-11" type="search" value={unitSearch} onChange={(e) => setUnitSearch(e.target.value)} placeholder={`Find a ${scope}`} />
            </Field>
            <div className="max-h-64 overflow-y-auto rounded-md border border-ink-200" role="group" aria-label={`${scope}s to look after`}>
              {shownUnits.length === 0 ? <p className="p-3 text-sm text-ink-500">Nothing matches.</p> : shownUnits.map((u) => (
                <label key={u.key} className={`flex min-h-12 items-center gap-3 border-b border-ink-100 px-3 py-2 last:border-0 ${held.has(u.id) ? 'opacity-60' : 'cursor-pointer hover:bg-ink-50'}`}>
                  <input type="checkbox" disabled={held.has(u.id)} checked={held.has(u.id) || picked.includes(u.id)}
                    onChange={() => setPicked((prev) => (prev.includes(u.id) ? prev.filter((x) => x !== u.id) : [...prev, u.id]))} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink-900">{u.name}</span>
                    <span className="block truncate text-xs text-ink-500">
                      {u.employees} employee{u.employees === 1 ? '' : 's'} · {held.has(u.id) ? 'Already looks after this' : u.heads.length ? `Head: ${u.heads.map((h) => h.fullName).join(', ')}` : 'No head yet'}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <Field label="Role" hint="Lets them mark attendance and stock, and sets which daily SOPs they get. Choose Keep for store managers and other higher roles.">
          <select className="input max-sm:min-h-11" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => <option key={r.id} value={r.id}>{roleLabel(r)}</option>)}
            <option value="keep">Keep their current role{person ? ` (${person.roleName})` : ''}</option>
          </select>
        </Field>
        <p className="rounded-md bg-ink-50 px-3 py-2 text-sm text-ink-700">Their people report to them from now on, and leave requests go to them first. The head reports to the Assistant Store Manager, then the Store Manager, then the Super Admin. A manager somebody chose by hand stays.</p>
      </div>
    </Modal>
  );
}

function RoleModal({ head, roles, onClose, onDone }: { head: Head; roles: HeadRole[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [roleId, setRoleId] = useState(() => (roles.some((r) => r.id === head.roleId) ? String(head.roleId) : suggestRole(roles, head.unitName, head.scopeType)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/store-org/heads/${head.id}/role`, { roleId: Number(roleId) });
      toast(`${head.fullName}'s role is updated.`, 'success');
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="sm" title={`Role for ${head.fullName}`} description={`Now: ${head.roleName}`}
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save role'}</button></>}>
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <Field label="Head role" hint="The daily SOPs follow this role.">
        <select className="input" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
          {roles.map((r) => <option key={r.id} value={r.id}>{roleLabel(r)}</option>)}
        </select>
      </Field>
    </Modal>
  );
}

function TeamModal({ head, onClose, onChanged }: { head: Head; onClose: () => void; onChanged: () => void }) {
  const { toast } = useToast();
  const [people, setPeople] = useState<TeamMember[] | null>(null);
  const [view, setView] = useState<'team' | 'add'>(head.teamCount === 0 ? 'add' : 'team');
  const [onlyFree, setOnlyFree] = useState(false);
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [makeManager, setMakeManager] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setPeople((await api.get<{ employees: TeamMember[] }>(`/store-org/heads/${head.id}/team`)).employees);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [head.id]);
  useEffect(() => { void load(); }, [load]);

  const team = (people ?? []).filter((p) => p.inTeam);
  const unplaced = (p: TeamMember) => !(head.scopeType === 'section' ? p.sectionName : p.departmentName);
  const q = search.trim().toLowerCase();
  const shown = (view === 'team' ? team : (people ?? []).filter((p) => !p.inTeam && (!onlyFree || unplaced(p))))
    .filter((p) => !q || p.fullName.toLowerCase().includes(q) || p.employeeCode.toLowerCase().includes(q));

  const switchTo = (v: 'team' | 'add') => { setView(v); setPicked([]); setError(''); };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      if (view === 'add') await api.post(`/store-org/heads/${head.id}/team`, { employeeIds: picked, makeManager });
      else await api.post(`/store-org/heads/${head.id}/team/remove`, { employeeIds: picked });
      toast(view === 'add' ? `${picked.length} added to ${head.fullName}'s team.` : `${picked.length} removed from the team.`, 'success');
      setPicked([]);
      setView('team');
      await load();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const allShown = shown.length > 0 && shown.every((p) => picked.includes(p.id));

  return (
    <Modal open onClose={onClose} size="lg" title={`${head.fullName}'s team`} description={`${head.unitName}, ${head.locationName}`}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          <button type="button" className={view === 'add' ? 'btn-primary' : 'btn-danger'} disabled={busy || picked.length === 0} onClick={() => void save()}>
            {busy ? 'Saving…' : view === 'add' ? `Add ${picked.length || ''} to team` : `Remove ${picked.length || ''} from team`}
          </button>
        </>
      }>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-ink-100 p-1" role="tablist" aria-label="Team or add employees">
          {([['team', `In team (${team.length})`], ['add', 'Add employees']] as const).map(([v, label]) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => switchTo(v)}
              className={`min-h-10 rounded-md px-3 text-sm font-medium ${view === v ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-600'}`}>{label}</button>
          ))}
        </div>
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <input className="input" type="search" aria-label="Search employees" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-700">
          <label className="inline-flex min-h-9 items-center gap-2">
            <input type="checkbox" checked={allShown} disabled={shown.length === 0} onChange={() => setPicked(allShown ? [] : shown.map((p) => p.id))} />
            Select all shown ({shown.length})
          </label>
          {view === 'add' && (
            <label className="inline-flex min-h-9 items-center gap-2">
              <input type="checkbox" checked={onlyFree} onChange={(e) => { setOnlyFree(e.target.checked); setPicked([]); }} />
              Only without a {head.scopeType}
            </label>
          )}
        </div>
        <div className="max-h-[42vh] overflow-y-auto rounded-md border border-ink-200">
          {people === null ? <div className="p-3"><Skeleton lines={5} /></div> : shown.length === 0 ? (
            <p className="p-4 text-sm text-ink-500">{view === 'team' && !q ? 'Nobody is in this team yet. Open Add employees to choose them.' : 'No employee matches.'}</p>
          ) : shown.map((p) => (
            <label key={p.id} className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-ink-100 px-3 py-2 last:border-0 hover:bg-ink-50">
              <input type="checkbox" checked={picked.includes(p.id)} onChange={() => setPicked((prev) => (prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id]))} />
              <Avatar name={p.fullName} src={p.photoUrl} size={30} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink-900">{p.fullName}</span>
                <span className="block truncate text-xs text-ink-500">
                  {p.employeeCode} · {[p.departmentName, p.sectionName].filter(Boolean).join(' / ') || 'Not placed yet'}
                  {view === 'add' && p.headName ? ` · with ${p.headName}` : ''}
                </span>
              </span>
            </label>
          ))}
        </div>
        {view === 'add' ? (
          <>
            <p className="text-xs text-ink-600">Adding someone moves them into {head.unitName}.</p>
            <label className="flex items-start gap-2 text-sm text-ink-700">
              <input type="checkbox" className="mt-0.5" checked={makeManager} onChange={(e) => setMakeManager(e.target.checked)} />
              <span>Also make {head.fullName} their reporting manager. Their leave requests will go to this head.</span>
            </label>
          </>
        ) : <p className="text-xs text-ink-600">Removing someone takes them out of {head.unitName}. Their account stays active.</p>}
      </div>
    </Modal>
  );
}
