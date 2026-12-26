import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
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
  const [scope, setScope] = useState<HeadScope>(params.get('show') === 'department' ? 'department' : 'section');
  const [search, setSearch] = useState('');
  const [heads, setHeads] = useState<Head[]>([]);
  const [roles, setRoles] = useState<HeadRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [assigning, setAssigning] = useState<Unit | null>(null);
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

  const units: Unit[] = useMemo(() => {
    const at = Number(locationId);
    const list: Unit[] = scope === 'section'
      ? data.sections.filter((s) => s.isActive && s.locationId === at).map((s) => ({
          key: `s${s.id}`, scopeType: 'section', id: s.id, name: s.name, employees: s.employeeCount,
          detail: [s.floorName, s.departmentName].filter(Boolean).join(' · '),
          heads: heads.filter((h) => h.scopeType === 'section' && h.sectionId === s.id),
        }))
      : data.departments.filter((d) => d.isActive && (d.locationId === at || (d.locationId === null && heads.some((h) => h.departmentId === d.id)))).map((d) => ({
          key: `d${d.id}`, scopeType: 'department', id: d.id, name: d.name, employees: d.employeeCount,
          detail: `${d.sectionCount} section${d.sectionCount === 1 ? '' : 's'}`,
          heads: heads.filter((h) => h.scopeType === 'department' && h.departmentId === d.id),
        }));
    const q = search.trim().toLowerCase();
    return q ? list.filter((u) => u.name.toLowerCase().includes(q) || u.heads.some((h) => h.fullName.toLowerCase().includes(q))) : list;
  }, [data.sections, data.departments, heads, locationId, scope, search]);

  const withoutHead = units.filter((u) => u.heads.length === 0).length;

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
            <select className="input" value={scope} onChange={(e) => setScope(e.target.value as HeadScope)}>
              <option value="section">Sections</option>
              <option value="department">Departments</option>
            </select>
          </Field>
          <Field label="Search">
            <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`${scope === 'section' ? 'Section' : 'Department'} or head name`} />
          </Field>
        </div>
        <p className="text-sm text-ink-600">
          A head sees only the employees in their own {scope}, and marks their attendance, stock and daily SOPs from the phone.
          {!loading && units.length > 0 && <span className="font-medium text-ink-800"> {withoutHead === 0 ? 'Every one has a head.' : `${withoutHead} of ${units.length} still need a head.`}</span>}
        </p>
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
        <Card><EmptyState title={search ? 'Nothing matches that search' : `No ${scope}s in this store yet`} description={search ? 'Try another name.' : `Add ${scope}s in the ${scope === 'section' ? 'Sections' : 'Departments'} tab first.`} /></Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {units.map((unit) => (
            <Card key={unit.key} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold text-ink-900">{unit.name}</h3>
                  <p className="text-xs text-ink-500">{unit.detail || 'No floor or department set'} · {unit.employees} employee{unit.employees === 1 ? '' : 's'}</p>
                </div>
                <button type="button" className={unit.heads.length ? 'btn-secondary btn-sm max-sm:min-h-10' : 'btn-primary btn-sm max-sm:min-h-10'} onClick={() => setAssigning(unit)}>
                  {unit.heads.length ? 'Add another' : 'Assign head'}
                </button>
              </div>
              {unit.heads.map((h) => {
                const blocked = !h.ready.attendance || !h.ready.stock;
                return (
                  <div key={h.id} className="mt-3 border-t border-ink-100 pt-3">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={h.fullName} src={h.photoUrl} size={36} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink-900">{h.fullName}</p>
                        <p className="truncate text-xs text-ink-500">{h.employeeCode} · {h.roleName}</p>
                      </div>
                      {!h.isActive ? <Badge tone="danger">Inactive</Badge> : <Badge tone={blocked ? 'warning' : 'success'}>{blocked ? 'Needs a role' : 'Ready'}</Badge>}
                    </div>
                    {blocked && (
                      <p className="mt-2 text-xs text-amber-800">
                        The role "{h.roleName}" cannot {[!h.ready.attendance && 'mark attendance', !h.ready.stock && 'enter stock'].filter(Boolean).join(' or ')}. Give them a head role.
                      </p>
                    )}
                    {!blocked && h.sopCount === 0 && <p className="mt-2 text-xs text-ink-600">No daily SOPs are set up for this role yet. Add them in Role SOPs.</p>}
                    {!h.hasStockDepartment && <p className="mt-2 text-xs text-amber-800">This section has no department, so stock cannot be entered. Set one in the Sections tab.</p>}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" className="btn-primary btn-sm max-sm:min-h-10" onClick={() => setTeamOf(h)}>Team ({h.teamCount})</button>
                      <button type="button" className="btn-secondary btn-sm max-sm:min-h-10" onClick={() => setRoleOf(h)}>Change role</button>
                      <button type="button" className="btn-ghost btn-sm max-sm:min-h-10 text-red-700" onClick={() => setRemoving(h)}>Remove</button>
                    </div>
                  </div>
                );
              })}
            </Card>
          ))}
        </div>
      )}

      {assigning && <AssignModal unit={assigning} locationId={Number(locationId)} roles={roles} onClose={() => setAssigning(null)}
        onDone={() => {
          const unit = assigning;
          setAssigning(null);
          void load();
          if (unit.scopeType === 'department') void findOldHeadTasks(Number(locationId), unit.id, unit.name).then(setOffer);
        }} />}
      {offer && <OldHeadTasksModal offer={offer} onClose={() => setOffer(null)} />}
      {roleOf && <RoleModal head={roleOf} roles={roles} onClose={() => setRoleOf(null)} onDone={() => { setRoleOf(null); void load(); }} />}
      {teamOf && <TeamModal head={teamOf} onClose={() => setTeamOf(null)} onChanged={() => void load()} />}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
        title={`Remove ${removing?.fullName ?? ''} as head?`}
        description={`They will stop seeing the employees of ${removing?.unitName ?? ''}. The employees stay in the ${removing?.scopeType ?? 'section'}, and anyone reporting to this person for leave keeps doing so until you change it.`}
        confirmLabel="Remove head"
        busy={busy}
      />
    </div>
  );
}

function AssignModal({ unit, locationId, roles, onClose, onDone }: { unit: Unit; locationId: number; roles: HeadRole[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [person, setPerson] = useState<Person | null>(null);
  const [roleId, setRoleId] = useState(() => suggestRole(roles, unit.name, unit.scopeType));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = window.setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ locationId: String(locationId), status: 'active', pageSize: '20', page: '1', sortBy: 'name_asc' });
        if (search.trim()) qs.set('search', search.trim());
        const res = await api.get<{ items: Person[] }>(`/employees?${qs.toString()}`);
        if (live) setPeople(res.items.filter((p) => !unit.heads.some((h) => h.employeeId === p.id)));
      } catch (err) {
        if (live) setError(errorMessage(err));
      } finally {
        if (live) setLoading(false);
      }
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
  }, [search, locationId, unit.heads]);

  const save = async () => {
    if (!person) return;
    setBusy(true);
    setError('');
    try {
      await api.post('/store-org/heads', {
        employeeId: person.id, locationId, scopeType: unit.scopeType,
        [unit.scopeType === 'section' ? 'sectionId' : 'departmentId']: unit.id,
        roleId: roleId === 'keep' ? null : Number(roleId),
      });
      toast(`${person.fullName} is now head of ${unit.name}.`, 'success');
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Assign a head to ${unit.name}`} description="Choose the person, then the role that decides their daily SOPs."
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={!person || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Assign head'}</button></>}>
      <div className="space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <Field label="Find employee">
          <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or employee ID" />
        </Field>
        <div className="max-h-60 overflow-y-auto rounded-md border border-ink-200" role="radiogroup" aria-label="Employees in this store">
          {loading ? <div className="p-3"><Skeleton lines={3} /></div> : people.length === 0 ? <p className="p-3 text-sm text-ink-500">No active employee in this store matches.</p> : people.map((p) => (
            <label key={p.id} className={`flex min-h-12 cursor-pointer items-center gap-3 border-b border-ink-100 px-3 py-2 last:border-0 ${person?.id === p.id ? 'bg-brand-50' : 'hover:bg-ink-50'}`}>
              <input type="radio" name="head" checked={person?.id === p.id} onChange={() => setPerson(p)} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-ink-900">{p.fullName}</span>
                <span className="block truncate text-xs text-ink-500">{p.employeeCode} · {p.designationTitle ?? p.roleName}</span>
              </span>
            </label>
          ))}
        </div>
        <Field label="Role" hint="Lets them mark attendance and stock, and sets which daily SOPs they get. Choose Keep for store managers and other higher roles.">
          <select className="input" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => <option key={r.id} value={r.id}>{roleLabel(r)}</option>)}
            <option value="keep">Keep their current role{person ? ` (${person.roleName})` : ''}</option>
          </select>
        </Field>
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
