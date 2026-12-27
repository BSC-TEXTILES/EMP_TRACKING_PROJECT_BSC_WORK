import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Card, EmptyState, Pagination, Skeleton } from '../../components/ui';
import BulkOrgAssignmentModal, { type SingleEmployeePreset } from '../../components/BulkOrgAssignmentModal';
import { StatusPill } from './DataTable';
import type { MasterData, Permissions } from './types';

interface EmployeeRow {
  id: number;
  employeeCode: string;
  fullName: string;
  photoUrl: string | null;
  status: string;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  floorId: number | null;
  floorName: string | null;
  sectionId: number | null;
  sectionName: string | null;
  departmentId?: number | null;
  departmentName: string | null;
  designationId?: number | null;
  designationTitle: string | null;
  roleId?: number | null;
  managerId?: number | null;
  roleName: string;
}

export type Unassigned = '' | 'floor' | 'section';

const PAGE_SIZE = 25;

function Missing({ children }: { children: string }) {
  return <span className="badge bg-amber-100 text-amber-800">{children}</span>;
}

export function AssignmentTab({ data, perms, initialUnassigned }: { data: MasterData; perms: Permissions; initialUnassigned: Unassigned }) {
  const [rows, setRows] = useState<EmployeeRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [locationId, setLocationId] = useState('');
  const [floorId, setFloorId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [status, setStatus] = useState('active');
  const [unassigned, setUnassigned] = useState<Unassigned>(initialUnassigned);
  const [sortBy, setSortBy] = useState('name_asc');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number[]>([]);
  const [modal, setModal] = useState<null | { ids?: number[]; single?: SingleEmployeePreset; filter?: boolean }>(null);

  useEffect(() => setUnassigned(initialUnassigned), [initialUnassigned]);

  // Typing pauses for 300 ms before the list reloads.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const floors = useMemo(
    () => data.floors.filter((f) => f.isActive && (!locationId || f.locationId === null || String(f.locationId) === locationId)),
    [data.floors, locationId],
  );
  const sections = useMemo(
    () =>
      data.sections.filter(
        (s) => s.isActive && (!locationId || String(s.locationId) === locationId) && (!floorId || String(s.floorId) === floorId),
      ),
    [data.sections, locationId, floorId],
  );
  const departments = useMemo(
    () => data.departments.filter((d) => d.isActive && (!locationId || d.locationId === null || String(d.locationId) === locationId)),
    [data.departments, locationId],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sortBy });
      if (search) params.set('search', search);
      if (locationId) params.set('locationId', locationId);
      if (floorId) params.set('floorId', floorId);
      if (sectionId) params.set('sectionId', sectionId);
      if (departmentId) params.set('departmentId', departmentId);
      if (designationId) params.set('designationId', designationId);
      if (status) params.set('status', status);
      if (unassigned) params.set('unassigned', unassigned);
      const res = await api.get<{ items: EmployeeRow[]; total: number }>(`/employees?${params.toString()}`);
      setRows(res.items);
      setTotal(res.total);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, sortBy, search, locationId, floorId, sectionId, departmentId, designationId, status, unassigned]);

  useEffect(() => {
    void load();
  }, [load]);
  useSocketEvent('employees:updated', () => void load());

  const resetPage = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setPage(1);
  };
  const clearFilters = () => {
    setSearchInput('');
    setLocationId('');
    setFloorId('');
    setSectionId('');
    setDepartmentId('');
    setDesignationId('');
    setStatus('active');
    setUnassigned('');
    setPage(1);
  };

  const allOnPage = rows.length > 0 && rows.every((r) => selected.includes(r.id));
  const toggleAll = () => {
    const ids = new Set(rows.map((r) => r.id));
    setSelected((prev) => (allOnPage ? prev.filter((id) => !ids.has(id)) : [...new Set([...prev, ...ids])]));
  };

  return (
    <div className="space-y-4">
      <Card>
        <div className="grid gap-3 border-b border-ink-200 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block sm:col-span-2">
            <span className="label">Search employee</span>
            <input className="input" type="search" placeholder="Name, employee ID or mobile" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} />
          </label>
          <label className="block">
            <span className="label">Location</span>
            <select
              className="input"
              value={locationId}
              onChange={(e) => {
                setLocationId(e.target.value);
                setFloorId('');
                setSectionId('');
                setDepartmentId('');
                setPage(1);
              }}
            >
              <option value="">All permitted locations</option>
              {data.locations.filter((l) => l.isActive).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} – {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Floor</span>
            <select
              className="input"
              value={floorId}
              onChange={(e) => {
                setFloorId(e.target.value);
                setSectionId('');
                setPage(1);
              }}
            >
              <option value="">All floors</option>
              {floors.map((f) => (
                <option key={f.id} value={f.id}>
                  {locationId ? f.name : `${f.locationCode ?? '—'} · ${f.name}`}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Section</span>
            <select className="input" value={sectionId} onChange={(e) => resetPage(setSectionId)(e.target.value)}>
              <option value="">All sections</option>
              {sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {floorId ? s.name : `${s.locationCode ?? '—'} · ${s.floorName ?? '—'} · ${s.name}`}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Department</span>
            <select className="input" value={departmentId} onChange={(e) => resetPage(setDepartmentId)(e.target.value)}>
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.locationCode && !locationId ? ` (${d.locationCode})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Designation</span>
            <select className="input" value={designationId} onChange={(e) => resetPage(setDesignationId)(e.target.value)}>
              <option value="">All designations</option>
              {data.designations.filter((d) => d.isActive).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Assignment</span>
            <select className="input" value={unassigned} onChange={(e) => resetPage(setUnassigned)(e.target.value as Unassigned)}>
              <option value="">Everyone</option>
              <option value="floor">Without a floor</option>
              <option value="section">Without a section</option>
            </select>
          </label>
          <label className="block">
            <span className="label">Status</span>
            <select className="input" value={status} onChange={(e) => resetPage(setStatus)(e.target.value)}>
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <p className="text-sm text-ink-600" aria-live="polite">
            {loading ? 'Loading employees…' : `${total.toLocaleString('en-IN')} employee${total === 1 ? '' : 's'} found`}
            {selected.length > 0 && <span className="ml-2 font-medium text-brand-800">· {selected.length} selected</span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Sort employees" className="input w-auto" value={sortBy} onChange={(e) => resetPage(setSortBy)(e.target.value)}>
              <option value="name_asc">Name (A–Z)</option>
              <option value="name_desc">Name (Z–A)</option>
              <option value="code_asc">Employee ID (low–high)</option>
              <option value="code_desc">Employee ID (high–low)</option>
              <option value="floor_asc">Floor</option>
            </select>
            <button type="button" className="btn-secondary" onClick={clearFilters}>
              Clear filters
            </button>
            {perms.assign && selected.length > 0 && (
              <>
                <button type="button" className="btn-ghost" onClick={() => setSelected([])}>
                  Clear selection
                </button>
                <button type="button" className="btn-primary" onClick={() => setModal({ ids: selected })}>
                  Assign {selected.length} selected
                </button>
              </>
            )}
            {/* The assignment dialog matches by location/floor/section/department/designation/status only,
                so "all matching" is offered only when no search or unassigned filter narrows the list. */}
            {perms.assign && selected.length === 0 && total > 0 && !search && !unassigned && (
              <button type="button" className="btn-primary" onClick={() => setModal({ filter: true })}>
                Assign all {total.toLocaleString('en-IN')} matching
              </button>
            )}
          </div>
        </div>

        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-100 px-4 py-4">
            <p className="text-sm text-red-700">{error}</p>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>
              Try again
            </button>
          </div>
        ) : loading && rows.length === 0 ? (
          <div className="border-t border-ink-100 p-4">
            <Skeleton lines={6} />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            title={unassigned ? 'Everyone here is assigned' : 'No employees match these filters'}
            description={unassigned ? `No ${status || ''} employees are missing a ${unassigned} with these filters.` : 'Clear a filter or try a different search.'}
            action={
              <button type="button" className="btn-secondary btn-sm" onClick={clearFilters}>
                Clear filters
              </button>
            }
          />
        ) : (
          <div className={`max-h-[65vh] overflow-auto border-t border-ink-100 ${loading ? 'opacity-60' : ''}`}>
            <table className="table-base">
              <caption className="sr-only">Employees and their location, floor and section assignments</caption>
              <thead className="sticky top-0 z-[1]">
                <tr>
                  {perms.assign && (
                    <th className="w-10">
                      <input type="checkbox" aria-label="Select all employees on this page" checked={allOnPage} onChange={toggleAll} />
                    </th>
                  )}
                  <th scope="col">Employee</th>
                  <th scope="col">Location</th>
                  <th scope="col">Floor</th>
                  <th scope="col">Section</th>
                  <th scope="col">Department</th>
                  <th scope="col">Designation</th>
                  <th scope="col">Status</th>
                  {perms.assign && <th scope="col" className="text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((emp) => (
                  <tr key={emp.id}>
                    {perms.assign && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${emp.fullName}`}
                          checked={selected.includes(emp.id)}
                          onChange={() => setSelected((prev) => (prev.includes(emp.id) ? prev.filter((x) => x !== emp.id) : [...prev, emp.id]))}
                        />
                      </td>
                    )}
                    <td>
                      <div className="flex items-center gap-2.5">
                        <Avatar name={emp.fullName} src={emp.photoUrl} size={32} />
                        <div className="min-w-0">
                          <p className="font-medium text-ink-900">{emp.fullName}</p>
                          <p className="font-mono text-xs text-ink-500">{emp.employeeCode}</p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-xs">{emp.locationCode ? `${emp.locationCode} – ${emp.locationName}` : <Missing>No location</Missing>}</td>
                    <td className="whitespace-nowrap">{emp.floorName ?? <Missing>No floor</Missing>}</td>
                    <td className="whitespace-nowrap">{emp.sectionName ?? <Missing>No section</Missing>}</td>
                    <td>{emp.departmentName ?? <span className="text-ink-400">—</span>}</td>
                    <td>{emp.designationTitle ?? <span className="text-ink-400">—</span>}</td>
                    <td>
                      <StatusPill active={emp.status === 'active'} />
                    </td>
                    {perms.assign && (
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() =>
                            setModal({
                              single: {
                                id: emp.id,
                                employeeCode: emp.employeeCode,
                                fullName: emp.fullName,
                                locationId: emp.locationId,
                                locationName: emp.locationName,
                                locationCode: emp.locationCode,
                                departmentId: emp.departmentId ?? null,
                                departmentName: emp.departmentName,
                                floorId: emp.floorId,
                                sectionId: emp.sectionId,
                                designationId: emp.designationId ?? null,
                                designationTitle: emp.designationTitle,
                                roleId: emp.roleId ?? null,
                                managerId: emp.managerId ?? null,
                                status: emp.status,
                              },
                            })
                          }
                        >
                          Assign / transfer
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t border-ink-100">
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />
        </div>
      </Card>

      <BulkOrgAssignmentModal
        open={modal !== null}
        onClose={() => setModal(null)}
        onSuccess={() => {
          setSelected([]);
          void load();
        }}
        initialEmployeeIds={modal?.ids}
        initialSingleEmployee={modal?.single ?? null}
        initialFilter={
          modal?.filter
            ? {
                locationId: locationId ? Number(locationId) : undefined,
                floorId: floorId ? Number(floorId) : undefined,
                sectionId: sectionId ? Number(sectionId) : undefined,
                departmentId: departmentId ? Number(departmentId) : undefined,
                designationId: designationId ? Number(designationId) : undefined,
                status: status || undefined,
                everyone: true,
              }
            : undefined
        }
      />
    </div>
  );
}
