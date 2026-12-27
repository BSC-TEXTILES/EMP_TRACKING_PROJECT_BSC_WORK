import { useMemo, useState } from 'react';

/** One employee as the assignment window needs them (from /store-org/employees). */
export interface AssignPerson {
  id: number;
  employeeCode: string;
  fullName: string;
  status: string;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  departmentId: number | null;
  departmentName: string | null;
  floorId: number | null;
  floorName: string | null;
  sectionId: number | null;
  sectionName: string | null;
  designationId: number | null;
  designationTitle: string | null;
  roleId: number | null;
  roleName: string | null;
}

/** Filter value for people who have nothing in that field. */
const NONE = 'none';

export interface PeopleFilter {
  search: string;
  locationId: string;
  /** Titles in lower case, or NONE. The same title can exist under several departments. */
  designations: string[];
  departmentId: string;
  floorId: string;
  sectionId: string;
  roleId: string;
  status: string;
}

export const EMPTY_FILTER: PeopleFilter = { search: '', locationId: '', designations: [], departmentId: '', floorId: '', sectionId: '', roleId: '', status: 'active' };

export const titleKey = (title: string | null) => title?.trim().toLowerCase() || NONE;
const same = (value: string, own: number | null) => !value || (value === NONE ? !own : Number(value) === own);

const CHECKS: Record<keyof PeopleFilter, (p: AssignPerson, f: PeopleFilter) => boolean> = {
  search: (p, f) => {
    const q = f.search.trim().toLowerCase();
    return !q || p.fullName.toLowerCase().includes(q) || p.employeeCode.toLowerCase().includes(q);
  },
  locationId: (p, f) => same(f.locationId, p.locationId),
  designations: (p, f) => f.designations.length === 0 || f.designations.includes(titleKey(p.designationTitle)),
  departmentId: (p, f) => same(f.departmentId, p.departmentId),
  floorId: (p, f) => same(f.floorId, p.floorId),
  sectionId: (p, f) => same(f.sectionId, p.sectionId),
  roleId: (p, f) => same(f.roleId, p.roleId),
  status: (p, f) => f.status === 'all' || p.status === f.status,
};

/** Everyone who meets every filter, except the ones named in `skip`. */
export const matching = (people: AssignPerson[], f: PeopleFilter, ...skip: (keyof PeopleFilter)[]) => {
  const checks = (Object.keys(CHECKS) as (keyof PeopleFilter)[]).filter((k) => !skip.includes(k)).map((k) => CHECKS[k]);
  return people.filter((p) => checks.every((check) => check(p, f)));
};

/** True when a filter describes a group, so its people can be ticked straight away. */
const isGroup = (f: PeopleFilter) => Boolean(f.designations.length || f.departmentId || f.floorId || f.sectionId || f.roleId);
export const tickedFor = (people: AssignPerson[], f: PeopleFilter) => (isGroup(f) ? matching(people, f, 'search').map((p) => p.id) : []);

interface Choice { value: string; label: string; count: number }

/** The values found among these people, with how many people have each. */
function choices(people: AssignPerson[], read: (p: AssignPerson) => [string | number | null, string | null], none: string): Choice[] {
  const found = new Map<string, Choice>();
  for (const p of people) {
    const [id, name] = read(p);
    const value = id === null ? NONE : String(id);
    const row = found.get(value) ?? { value, label: id === null ? none : name ?? value, count: 0 };
    row.count += 1;
    found.set(value, row);
  }
  return [...found.values()].sort((a, b) => Number(a.value === NONE) - Number(b.value === NONE) || a.label.localeCompare(b.label));
}

const SHOWN = 200;

export default function AssignPeoplePicker({ people, filter, onFilter, picked, onPicked, fixed }: {
  people: AssignPerson[];
  filter: PeopleFilter;
  onFilter: (f: PeopleFilter) => void;
  picked: number[];
  onPicked: (ids: number[]) => void;
  /** The people were chosen before the window opened: only the names are shown, without filters. */
  fixed?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const [sort, setSort] = useState<'fullName' | 'employeeCode'>('fullName');

  const change = (patch: Partial<PeopleFilter>) => {
    const next = { ...filter, ...patch };
    onFilter(next);
    setShowAll(false);
    // Typing a name only looks someone up. Every other filter describes a new group.
    if (!('search' in patch)) onPicked(tickedFor(people, next));
  };

  const shown = useMemo(
    () => (fixed ? people : matching(people, filter)).slice().sort((a, b) => a[sort].localeCompare(b[sort], undefined, { numeric: true })),
    [people, filter, fixed, sort],
  );
  const ticked = useMemo(() => new Set(picked), [picked]);
  const tickedShown = shown.filter((p) => ticked.has(p.id)).length;
  const hidden = picked.length - tickedShown;

  const lists = useMemo(() => {
    const byId = (key: 'departmentId' | 'floorId' | 'sectionId' | 'roleId', name: 'departmentName' | 'floorName' | 'sectionName' | 'roleName', none: string) =>
      choices(matching(people, filter, key, 'search'), (p) => [p[key], p[name]], none);
    return {
      stores: choices(matching(people, filter, 'locationId', 'departmentId', 'floorId', 'sectionId', 'designations', 'search'), (p) => [p.locationId, `${p.locationCode} – ${p.locationName}`], 'No store'),
      designations: choices(matching(people, filter, 'designations', 'search'), (p) => [p.designationTitle?.trim() ? titleKey(p.designationTitle) : null, p.designationTitle], 'No designation'),
      departments: byId('departmentId', 'departmentName', 'No department'),
      floors: byId('floorId', 'floorName', 'No floor'),
      sections: byId('sectionId', 'sectionName', 'No section'),
      roles: byId('roleId', 'roleName', 'No role'),
    };
  }, [people, filter]);

  const select = (label: string, value: string, all: string, options: Choice[], onChange: (v: string) => void) => (
    <label className="block min-w-0">
      <span className="label">{label}</span>
      <select className="input w-full" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{all}</option>
        {value && !options.some((o) => o.value === value) && <option value={value}>Chosen before (0)</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label} ({o.count})</option>)}
      </select>
    </label>
  );
  const labelOf = (key: string) => lists.designations.find((d) => d.value === key)?.label ?? (key === NONE ? 'No designation' : key);
  const toggle = (id: number) => onPicked(ticked.has(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const allTicked = shown.length > 0 && tickedShown === shown.length;

  return (
    <div className="space-y-3">
      {!fixed && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {select('Store', filter.locationId, 'All stores', lists.stores, (v) => change({ locationId: v, departmentId: '', floorId: '', sectionId: '' }))}
            <label className="block min-w-0">
              <span className="label">Designation</span>
              <select className="input w-full" value="" onChange={(e) => e.target.value && change({ designations: [...filter.designations, e.target.value] })}>
                <option value="">{filter.designations.length ? 'Add another designation' : 'All designations'}</option>
                {lists.designations.filter((d) => !filter.designations.includes(d.value)).map((d) => <option key={d.value} value={d.value}>{d.label} ({d.count})</option>)}
              </select>
            </label>
            {select('Department now', filter.departmentId, 'All departments', lists.departments, (v) => change({ departmentId: v }))}
            {select('Floor now', filter.floorId, 'All floors', lists.floors, (v) => change({ floorId: v }))}
            {select('Section now', filter.sectionId, 'All sections', lists.sections, (v) => change({ sectionId: v }))}
            {select('Role in the app', filter.roleId, 'All roles', lists.roles, (v) => change({ roleId: v }))}
            <label className="block min-w-0">
              <span className="label">Status</span>
              <select className="input w-full" value={filter.status} onChange={(e) => change({ status: e.target.value })}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                {!['active', 'inactive', 'all'].includes(filter.status) && <option value={filter.status}>{filter.status}</option>}
                <option value="all">All statuses</option>
              </select>
            </label>
            <label className="block min-w-0">
              <span className="label">Find a name or ID</span>
              <input type="search" className="input w-full" placeholder="Name or employee ID" value={filter.search} onChange={(e) => change({ search: e.target.value })} />
            </label>
          </div>
          {filter.designations.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {filter.designations.map((key) => (
                <button key={key} type="button" className="btn-secondary btn-sm" aria-label={`Remove ${labelOf(key)}`} onClick={() => change({ designations: filter.designations.filter((d) => d !== key) })}>
                  {labelOf(key)} <span aria-hidden>×</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <div className="rounded-lg border border-ink-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-3 py-2">
          <p className="text-sm text-ink-700" aria-live="polite">
            <strong className="text-ink-900">{picked.length} chosen</strong> · {shown.length} in this list
            {hidden > 0 && <span className="block text-xs text-ink-600">{hidden} chosen {hidden === 1 ? 'person is' : 'people are'} not in this list, but will be included.</span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Sort people" className="input w-auto" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="fullName">By name</option>
              <option value="employeeCode">By employee ID</option>
            </select>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={shown.length === 0}
              onClick={() => {
                const ids = new Set(shown.map((p) => p.id));
                onPicked(allTicked ? picked.filter((id) => !ids.has(id)) : [...new Set([...picked, ...ids])]);
              }}
            >
              {allTicked ? 'Untick all' : `Tick all ${shown.length}`}
            </button>
          </div>
        </div>
        <ul className="max-h-64 divide-y divide-ink-100 overflow-y-auto">
          {(showAll ? shown : shown.slice(0, SHOWN)).map((p) => (
            <li key={p.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-ink-50">
                <input type="checkbox" className="shrink-0" checked={ticked.has(p.id)} onChange={() => toggle(p.id)} />
                <span className="min-w-0 flex-1 sm:flex sm:items-center sm:justify-between sm:gap-3">
                  <span className="block min-w-0 text-sm font-medium text-ink-900">
                    {p.fullName} <span className="font-mono text-xs font-normal text-ink-500">{p.employeeCode}</span>
                  </span>
                  <span className="block text-xs text-ink-600 sm:text-right">
                    {p.designationTitle ?? 'No designation'} · {p.departmentName ?? 'No department'}
                    {!filter.locationId && p.locationCode ? ` · ${p.locationCode}` : ''}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {shown.length === 0 && <p className="px-3 py-5 text-center text-sm text-ink-600">Nobody matches these filters.</p>}
        {!showAll && shown.length > SHOWN && (
          <button type="button" className="btn-ghost w-full" onClick={() => setShowAll(true)}>Showing {SHOWN} of {shown.length}. Show all</button>
        )}
      </div>
    </div>
  );
}
