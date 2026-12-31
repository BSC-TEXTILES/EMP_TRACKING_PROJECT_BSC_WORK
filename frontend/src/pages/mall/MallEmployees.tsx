import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, downloadReport, errorMessage } from '../../lib/api';
import { cx, formatDate, titleize } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Badge, Card, EmptyState, Modal, PageHeader, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { RowMenu } from '../../components/RowMenu';
import ManageAccessModal from '../../components/ManageAccessModal';
import BulkOrgAssignmentModal, { type SingleEmployeePreset } from '../../components/BulkOrgAssignmentModal';
import EditEmployeeModal from '../../components/EditEmployeeModal';
import AddEmployeeModal from '../../components/AddEmployeeModal';

interface EmployeeRow {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string;
  mobile: string;
  photoUrl: string | null;
  status: string;
  joiningDate: string | null;
  departmentName: string | null;
  designationTitle: string | null;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  floorId: number | null;
  floorName: string | null;
  sectionId: number | null;
  sectionName: string | null;
  departmentId?: number | null;
  designationId?: number | null;
  roleId?: number | null;
  managerId?: number | null;
  roleName: string;
  managerName?: string | null;
}

interface FullEmployeeDetail {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string;
  mobile: string;
  photoUrl: string | null;
  status: string;
  employmentType: string;
  joiningDate: string | null;
  dateOfBirth: string | null;
  address: string | null;
  emergencyContact: string | null;
  gender: string | null;
  shiftCode: string | null;
  locationName: string | null;
  locationCode: string | null;
  departmentName: string | null;
  designationTitle: string | null;
  managerName: string | null;
  roleName: string;
}

interface StructureData {
  floors: { id: number; name: string; code: string; locationId: number | null; locationCode: string | null; sortOrder: number }[];
  sections: { id: number; name: string; code: string; floorId: number | null; locationId: number | null }[];
  designations: { id: number; title: string }[];
  locations: { id: number; code: string; name: string }[];
}

export default function MallEmployees() {
  const navigate = useNavigate();
  const toast = useToast();
  const { user, has } = useAuth();
  const canAssign =
    user?.roleSlug === 'super_admin' ||
    (user?.roleLevel ?? 0) >= 90 ||
    has('org.manage') ||
    has('employees.manage') ||
    has('hierarchy.manage');
  // The same rule as the server: seeing a team does not let you change its access.
  const canManageAccess =
    has('employees.manage') || has('roles.manage') || has('admin.dashboard') || (user?.roleLevel ?? 0) >= 80 ||
    ['super_admin', 'store_manager', 'location_manager', 'hr_manager', 'hr'].includes(user?.roleSlug ?? '');
  const canDelete =
    user?.roleSlug === 'super_admin' ||
    (user?.roleLevel ?? 0) >= 90 ||
    has('employees.manage');

  const [items, setItems] = useState<EmployeeRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [structure, setStructure] = useState<StructureData | null>(null);
  const [departments, setDepartments] = useState<{ id: number; name: string; code: string; locationId: number | null }[]>([]);

  const [search, setSearch] = useState('');
  const [floorId, setFloorId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [status, setStatus] = useState('');
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [moreOpen, setMoreOpen] = useState(false);

  const [selected, setSelected] = useState<EmployeeRow | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<FullEmployeeDetail | null>(null);
  const [manageAccessId, setManageAccessId] = useState<number | null>(null);
  const [editEmployeeId, setEditEmployeeId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EmployeeRow | 'bulk' | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkSingleEmp, setBulkSingleEmp] = useState<SingleEmployeePreset | null>(null);
  const [bulkEmpIds, setBulkEmpIds] = useState<number[] | undefined>(undefined);
  const [viewMode, setViewMode] = useState<'table' | 'floor_wise'>('table');
  const [sortBy, setSortBy] = useState<'name_asc' | 'name_desc' | 'code_asc' | 'code_desc' | 'floor_asc' | 'status'>('name_asc');

  // The API returns rows already sorted by `sortBy`.
  const sortedItems = items;

  // Floors are grouped per store: "Ground Floor" in BEL and DAV are different floors.
  const floorGroups = useMemo(() => {
    const map = new Map<string, { label: string; order: string; emps: EmployeeRow[] }>();
    for (const emp of sortedItems) {
      const key = emp.floorId ? `f${emp.floorId}` : `none-${emp.locationId ?? 0}`;
      const store = emp.locationCode ?? emp.locationName ?? '';
      const label = emp.floorName ? (store ? `${store} · ${emp.floorName}` : emp.floorName) : store ? `${store} · No floor assigned` : 'No floor assigned';
      const group = map.get(key) ?? { label, order: `${store}|${emp.floorName ? '0' : '1'}|${emp.floorName ?? ''}`, emps: [] };
      group.emps.push(emp);
      map.set(key, group);
    }
    return Array.from(map.values()).sort((a, b) => a.order.localeCompare(b.order));
  }, [sortedItems]);

  const loadStructure = useCallback(() => {
    api.get<StructureData>('/mall/structure').then(setStructure).catch(() => {});
    api.get<{ departments: { id: number; name: string; code: string; locationId: number | null }[] }>('/store-org/departments')
      .then((res) => setDepartments(res.departments))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadStructure();
  }, [loadStructure]);

  // New or edited floors/sections appear in the filters without a page reload.
  useSocketEvent('org:structure-updated', loadStructure);
  useEffect(() => {
    window.addEventListener('org:synced', loadStructure);
    window.addEventListener('focus', loadStructure);
    return () => {
      window.removeEventListener('org:synced', loadStructure);
      window.removeEventListener('focus', loadStructure);
    };
  }, [loadStructure]);

  const multiLocation = (structure?.locations.length ?? 0) > 1;
  const floorOptions = useMemo(
    () => (structure?.floors ?? []).filter((f) => !locationId || String(f.locationId) === locationId),
    [structure, locationId],
  );
  const sectionOptions = useMemo(
    () =>
      (structure?.sections ?? []).filter(
        (s) => (!locationId || String(s.locationId) === locationId) && (!floorId || String(s.floorId) === floorId),
      ),
    [structure, locationId, floorId],
  );
  const floorById = useMemo(() => new Map((structure?.floors ?? []).map((f) => [f.id, f])), [structure]);

  // A filter can point at a floor/section that was just deactivated or no longer fits the location.
  useEffect(() => {
    if (!structure) return;
    if (floorId && !floorOptions.some((f) => String(f.id) === floorId)) setFloorId('');
    if (sectionId && !sectionOptions.some((s) => String(s.id) === sectionId)) setSectionId('');
  }, [structure, floorOptions, sectionOptions, floorId, sectionId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        sortBy,
      });
      if (search.trim()) params.set('search', search.trim());
      if (floorId) params.set('floorId', floorId);
      if (sectionId) params.set('sectionId', sectionId);
      if (departmentId) params.set('departmentId', departmentId);
      if (designationId) params.set('designationId', designationId);
      if (status) params.set('status', status);
      if (locationId) params.set('locationId', locationId);

      const res = await api.get<{ items: EmployeeRow[]; total: number }>(`/employees?${params.toString()}`);
      setItems(res.items);
      setTotal(res.total);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [search, floorId, sectionId, departmentId, designationId, status, locationId, page, pageSize, sortBy]);

  useSocketEvent('employees:updated', () => void load());
  useSocketEvent('departments:updated', () => void load());
  useEffect(() => {
    const handler = () => void load();
    window.addEventListener('org:synced', handler);
    return () => window.removeEventListener('org:synced', handler);
  }, [load]);

  useEffect(() => {
    if (!selected) {
      setSelectedDetail(null);
      return;
    }
    api.get<FullEmployeeDetail>(`/employees/${selected.id}`).then(setSelectedDetail).catch(() => setSelectedDetail(null));
  }, [selected]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(timer);
  }, [load]);

  const clearFilters = () => {
    setSearch('');
    setFloorId('');
    setSectionId('');
    setDepartmentId('');
    setDesignationId('');
    setStatus('');
    setLocationId('');
    setSortBy('name_asc');
    setPage(1);
  };

  const clearAll = () => { setDepartmentId(''); clearFilters(); };
  const moreCount = [floorId, sectionId, designationId].filter(Boolean).length;
  const anyFilter = Boolean(search || locationId || departmentId || status) || moreCount > 0;
  const allOnPage = sortedItems.length > 0 && sortedItems.every((e) => selectedIds.includes(e.id));
  const toggleOne = (id: number) => setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const togglePage = () => {
    const pageIds = new Set(sortedItems.map((e) => e.id));
    setSelectedIds((prev) => (allOnPage ? prev.filter((id) => !pageIds.has(id)) : [...new Set([...prev, ...pageIds])]));
  };
  const openBulk = (ids?: number[]) => { setBulkSingleEmp(null); setBulkEmpIds(ids); setBulkOpen(true); };
  const openAssign = (emp: EmployeeRow) => {
    setBulkEmpIds(undefined);
    setBulkSingleEmp({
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
    });
    setBulkOpen(true);
  };
  const exportList = () => downloadReport({
    type: 'employees',
    format: 'xlsx',
    ...(locationId ? { locationId } : {}),
    ...(departmentId ? { departmentId } : {}),
    ...(floorId ? { floorId } : {}),
    ...(sectionId ? { sectionId } : {}),
    ...(designationId ? { designationId } : {}),
    ...(status ? { status } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
  });
  /** Edit is the everyday action and stays in sight; the others are one tap away. */
  const rowActions = (emp: EmployeeRow) => (
    <div className="inline-flex items-center gap-1">
      {canAssign && <button type="button" className="btn-secondary btn-sm" aria-label={`Edit ${emp.fullName}`} onClick={() => setEditEmployeeId(emp.id)}>Edit</button>}
      <RowMenu label={`More actions for ${emp.fullName}`} actions={[
        { label: 'View profile', icon: 'user', onSelect: () => setSelected(emp) },
        ...(canAssign ? [{ label: 'Assign place', icon: 'mapPin', onSelect: () => openAssign(emp) }] : []),
        ...(canManageAccess ? [{ label: 'Manage access', icon: 'shield', onSelect: () => setManageAccessId(emp.id) }] : []),
        ...(canDelete ? [{ label: 'Delete', icon: 'trash', danger: true, onSelect: () => setDeleteTarget(emp) }] : []),
      ]} />
    </div>
  );
  const statusBadge = (emp: EmployeeRow) => <Badge tone={emp.status === 'active' ? 'success' : 'neutral'}>{emp.status === 'active' ? 'Active' : titleize(emp.status)}</Badge>;
  const notSet = (text: string) => <span className="text-ink-500">{text}</span>;
  const place = (emp: EmployeeRow) => [emp.floorName, emp.sectionName].filter(Boolean).join(' · ');

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title="Employees"
        description="Find a person, see where they work and change their details."
        actions={
          <>
            <button type="button" className="btn-secondary" onClick={exportList}><Icon name="download" size={16} /> Export</button>
            {canAssign && <button type="button" className="btn-secondary" onClick={() => navigate('/mall/employee-records?tab=import')}><Icon name="upload" size={16} /> Bulk import</button>}
            {canAssign && <button type="button" className="btn-secondary" onClick={() => openBulk(selectedIds.length > 0 ? selectedIds : undefined)}><Icon name="users" size={16} /> {selectedIds.length > 0 ? `Bulk assign (${selectedIds.length})` : 'Bulk assign'}</button>}
            {canAssign && <button type="button" className="btn-primary" onClick={() => setAddOpen(true)}><Icon name="plus" size={16} /> Add employee</button>}
          </>
        }
      />

      {/* The filters used every day; the rest open with a tap. */}
      <Card className="card-pad space-y-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end">
          <label className="col-span-2 block lg:col-span-1">
            <span className="label">Find a person</span>
            <span className="relative block">
              <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500" />
              <input type="search" className="input pl-9" placeholder="Name, employee ID or mobile number" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </span>
          </label>
          {structure && structure.locations.length > 1 && (
            <label className="block">
              <span className="label">Store</span>
              <select className="input" value={locationId} onChange={(e) => { setLocationId(e.target.value); setDepartmentId(''); setFloorId(''); setSectionId(''); setPage(1); }}>
                <option value="">All stores</option>
                {structure.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
              </select>
            </label>
          )}
          <label className="block">
            <span className="label">Department</span>
            <select className="input" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setPage(1); }}>
              <option value="">All departments</option>
              {departments
                .filter((d) => !locationId || d.locationId === null || String(d.locationId) === locationId)
                .map((d) => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
            </select>
          </label>
          <label className="block">
            <span className="label">Status</span>
            <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">Everyone</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
          <button type="button" className="btn-secondary self-end" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
            <Icon name="filter" size={14} /> {moreOpen ? 'Fewer filters' : `More filters${moreCount ? ` (${moreCount})` : ''}`}
          </button>
        </div>
        {moreOpen && (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="label">Floor</span>
              <select className="input" value={floorId} onChange={(e) => { setFloorId(e.target.value); setSectionId(''); setPage(1); }}>
                <option value="">All floors</option>
                {floorOptions.map((f) => (
                  <option key={f.id} value={f.id}>
                    {multiLocation && !locationId && f.locationCode ? `${f.locationCode} · ${f.name}` : f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Section</span>
              <select className="input" value={sectionId} onChange={(e) => { setSectionId(e.target.value); setPage(1); }}>
                <option value="">All sections</option>
                {sectionOptions.map((s) => {
                  const floor = s.floorId ? floorById.get(s.floorId) : undefined;
                  const prefix = floorId ? '' : [multiLocation && !locationId ? floor?.locationCode : null, floor?.name].filter(Boolean).join(' · ');
                  return <option key={s.id} value={s.id}>{prefix ? `${prefix} · ${s.name}` : s.name}</option>;
                })}
              </select>
            </label>
            <label className="block">
              <span className="label">Designation</span>
              <select className="input" value={designationId} onChange={(e) => { setDesignationId(e.target.value); setPage(1); }}>
                <option value="">All designations</option>
                {structure?.designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
              </select>
            </label>
          </div>
        )}
      </Card>

      {canAssign && selectedIds.length > 0 && (
        <div className="sticky top-16 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-brand-300 bg-brand-50 px-4 py-2.5 shadow-sm">
          <span className="mr-auto text-sm font-semibold text-brand-900">{selectedIds.length} selected</span>
          <button type="button" className="btn-primary btn-sm" onClick={() => openBulk(selectedIds)}>Bulk assign</button>
          {canDelete && <button type="button" className="btn-danger btn-sm" onClick={() => setDeleteTarget('bulk')}>Delete</button>}
          <button type="button" className="btn-ghost btn-sm" onClick={() => setSelectedIds([])}>Clear selection</button>
        </div>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-200 px-4 py-2.5">
          <p className="mr-auto text-sm text-ink-700"><strong className="font-semibold tabular-nums text-ink-900">{total.toLocaleString('en-IN')}</strong> {total === 1 ? 'person' : 'people'}{anyFilter && ' found'}
            {anyFilter && <button type="button" className="btn-ghost btn-sm ml-2" onClick={clearAll}>Clear filters</button>}</p>
          <div className="inline-flex rounded-md border border-ink-300 p-0.5" role="group" aria-label="How to show the list">
            {([['table', 'list', 'List'], ['floor_wise', 'building', 'By floor']] as const).map(([mode, icon, label]) => (
              <button key={mode} type="button" aria-pressed={viewMode === mode} onClick={() => setViewMode(mode)}
                className={cx('inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-sm font-medium', viewMode === mode ? 'bg-brand-700 text-white' : 'text-ink-700 hover:bg-ink-100')}><Icon name={icon} size={14} /> {label}</button>
            ))}
          </div>
          <select aria-label="Sort employees" className="input w-auto" value={sortBy} onChange={(e) => { setSortBy(e.target.value as typeof sortBy); setPage(1); }}>
            <option value="name_asc">Name, A to Z</option>
            <option value="name_desc">Name, Z to A</option>
            <option value="code_asc">Employee ID, low to high</option>
            <option value="code_desc">Employee ID, high to low</option>
            <option value="floor_asc">Floor</option>
            <option value="status">Status</option>
          </select>
        </div>
        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-5">
            <p className="text-sm text-red-700">{error}</p>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>Try again</button>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="p-5"><Skeleton lines={8} /></div>
        ) : items.length === 0 ? (
          <EmptyState
            title="Nobody found"
            description={anyFilter ? 'Change the search or the filters.' : 'Employees appear here once they are added.'}
            action={anyFilter ? <button type="button" className="btn-secondary btn-sm" onClick={clearAll}>Clear filters</button> : undefined}
          />
        ) : viewMode === 'floor_wise' ? (
          <div className="space-y-5 p-4">
            {floorGroups.map(({ label: floorLabel, emps: groupEmps }) => (
              <section key={floorLabel}>
                <h2 className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-ink-900">{floorLabel} <span className="font-normal tabular-nums text-ink-600">{groupEmps.length} {groupEmps.length === 1 ? 'person' : 'people'}</span></h2>
                <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {groupEmps.map((emp) => (
                    <li key={emp.id} className="flex items-center justify-between gap-2 rounded-lg border border-ink-200 bg-surface p-2.5 hover:border-brand-400">
                      <button type="button" onClick={() => setSelected(emp)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                        <Avatar name={emp.fullName} src={emp.photoUrl} size={36} />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-ink-900">{emp.fullName}</span>
                          <span className="block truncate text-xs text-ink-600">{emp.employeeCode} · {emp.sectionName ?? 'No section'}</span>
                        </span>
                      </button>
                      {rowActions(emp)}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <div className={cx(loading && 'opacity-60')} aria-busy={loading}>
            <ul className="divide-y divide-ink-100 lg:hidden">
              {sortedItems.map((emp) => (
                <li key={emp.id} className="space-y-2 p-3.5">
                  <div className="flex items-start gap-3">
                    {canAssign && <input type="checkbox" className="mt-3 h-5 w-5 shrink-0" aria-label={`Select ${emp.fullName}`} checked={selectedIds.includes(emp.id)} onChange={() => toggleOne(emp.id)} />}
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => setSelected(emp)}>
                      <Avatar name={emp.fullName} src={emp.photoUrl} size={42} />
                      <span className="min-w-0">
                        <span className="block truncate text-base font-semibold text-ink-900">{emp.fullName}</span>
                        <span className="block truncate text-sm text-ink-600">{[emp.employeeCode, emp.designationTitle ?? emp.roleName].filter(Boolean).join(' · ')}</span>
                      </span>
                    </button>
                    {statusBadge(emp)}
                  </div>
                  <div className="flex items-end justify-between gap-3">
                    <p className="min-w-0 text-sm text-ink-700">
                      <span className="block truncate">{[emp.locationCode, emp.departmentName ?? 'No department'].filter(Boolean).join(' · ')}</span>
                      <span className="block truncate text-ink-600">{place(emp) || 'No floor or section'}</span>
                      {emp.mobile && <a className="font-medium text-brand-700" href={`tel:${emp.mobile}`}>{emp.mobile}</a>}
                    </p>
                    {rowActions(emp)}
                  </div>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto lg:block">
              <table className="table-base">
                <thead>
                  <tr>
                    {canAssign && <th className="w-8"><input type="checkbox" aria-label="Select all on page" checked={allOnPage} onChange={togglePage} /></th>}
                    <th>Employee</th>
                    <th>Work</th>
                    <th>Store and place</th>
                    <th>Phone</th>
                    <th>Status</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {sortedItems.map((emp) => (
                    <tr key={emp.id} className="cursor-pointer" onClick={() => setSelected(emp)}>
                      {canAssign && (
                        <td onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" aria-label={`Select ${emp.fullName}`} checked={selectedIds.includes(emp.id)} onChange={() => toggleOne(emp.id)} />
                        </td>
                      )}
                      <td>
                        <div className="flex items-center gap-3">
                          <Avatar name={emp.fullName} src={emp.photoUrl} size={38} />
                          <div className="min-w-0">
                            <p className="font-semibold text-ink-900">{emp.fullName}</p>
                            <p className="text-xs text-ink-600">{emp.employeeCode} · {emp.roleName}</p>
                          </div>
                        </div>
                      </td>
                      <td>
                        <p className="font-medium">{emp.designationTitle ?? notSet('No designation')}</p>
                        <p className="text-xs text-ink-600">{emp.departmentName ?? 'No department'}</p>
                      </td>
                      <td>
                        <p className="font-medium">{emp.locationName ?? notSet('No store')}{emp.locationCode && <span className="ml-1.5 text-xs font-normal text-ink-600">{emp.locationCode}</span>}</p>
                        <p className="text-xs text-ink-600">{place(emp) || 'No floor or section'}</p>
                      </td>
                      <td className="whitespace-nowrap">{emp.mobile || notSet('Not given')}</td>
                      <td>{statusBadge(emp)}</td>
                      <td className="text-right" onClick={(e) => e.stopPropagation()}>{rowActions(emp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-200 px-4 py-2.5 text-sm text-ink-700">
            <span className="tabular-nums">{((page - 1) * pageSize) + 1} to {Math.min(page * pageSize, total)} of {total}</span>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Show employees per page" className="input w-auto" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                {[25, 50, 100, 200, 500, 1000].map((n) => <option key={n} value={n}>{n} per page</option>)}
                <option value={2000}>All (up to 2000)</option>
              </select>
              {total > pageSize && (
                <>
                  <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
                  <span className="tabular-nums">Page {page} of {Math.ceil(total / pageSize)}</span>
                  <button type="button" className="btn-secondary btn-sm" disabled={page * pageSize >= total} onClick={() => setPage((p) => p + 1)}>Next</button>
                </>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* Employee Profile Modal */}
      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `Employee Profile · ${selected.employeeCode}` : 'Employee Profile'}
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex items-center gap-4 border-b border-ink-100 pb-4">
              <Avatar name={selected.fullName} src={selected.photoUrl} size={56} />
              <div>
                <h3 className="text-lg font-bold text-brand-900">{selected.fullName}</h3>
                <p className="text-sm text-ink-600">{selected.designationTitle ? `${selected.designationTitle} · ` : ''}{selected.roleName}</p>
                <Badge tone={selected.status === 'active' ? 'success' : 'neutral'} className="mt-1">
                  {selected.status}
                </Badge>
              </div>
            </div>
            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
              <div><dt className="text-xs text-ink-500">Employee ID</dt><dd className="font-mono font-semibold">{selected.employeeCode}</dd></div>
              <div><dt className="text-xs text-ink-500">Store Location</dt><dd className="font-semibold text-brand-800">{selected.locationName ? `${selected.locationCode ?? ''} – ${selected.locationName}` : '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Department</dt><dd className="font-medium">{selectedDetail?.departmentName ?? selected.departmentName ?? 'Unassigned'}</dd></div>
              <div><dt className="text-xs text-ink-500">Floor</dt><dd className="font-medium">{selected.floorName ?? 'Unassigned'}</dd></div>
              <div><dt className="text-xs text-ink-500">Section</dt><dd className="font-medium">{selected.sectionName ?? 'Unassigned'}</dd></div>
              <div><dt className="text-xs text-ink-500">Designation</dt><dd className="font-medium">{selectedDetail?.designationTitle ?? selected.designationTitle ?? '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Reporting Manager</dt><dd className="font-medium">{selectedDetail?.managerName ?? '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Phone</dt><dd className="font-medium">{selectedDetail?.mobile || selected.mobile || '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Email</dt><dd className="font-medium truncate">{selectedDetail?.email || selected.email || '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Gender / Shift</dt><dd className="font-medium capitalize">{selectedDetail?.gender ?? '—'} {selectedDetail?.shiftCode ? `(${selectedDetail.shiftCode})` : ''}</dd></div>
              <div><dt className="text-xs text-ink-500">Joining Date</dt><dd className="font-medium">{selectedDetail?.joiningDate ? formatDate(selectedDetail.joiningDate) : (selected.joiningDate ? formatDate(selected.joiningDate) : '—')}</dd></div>
              <div><dt className="text-xs text-ink-500">Employment Type</dt><dd className="font-medium capitalize">{(selectedDetail?.employmentType ?? 'full_time').replace('_', ' ')}</dd></div>
              <div><dt className="text-xs text-ink-500">Date of Birth</dt><dd className="font-medium">{selectedDetail?.dateOfBirth ? formatDate(selectedDetail.dateOfBirth) : '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Emergency Contact</dt><dd className="font-medium">{selectedDetail?.emergencyContact || '—'}</dd></div>
              <div className="col-span-2 sm:col-span-3"><dt className="text-xs text-ink-500">Address</dt><dd className="font-medium">{selectedDetail?.address || '—'}</dd></div>
            </dl>
            {canAssign && (
              <div className="flex justify-end pt-2 border-t border-ink-100">
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  onClick={() => {
                    const id = selected.id;
                    setSelected(null);
                    setEditEmployeeId(id);
                  }}
                >
                  Edit Full Details
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>

      <EditEmployeeModal
        employeeId={editEmployeeId}
        onClose={() => setEditEmployeeId(null)}
        onSaved={() => void load()}
      />

      <AddEmployeeModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={() => void load()}
      />

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title={
          deleteTarget === 'bulk'
            ? `Delete ${selectedIds.length} Selected Employee(s)`
            : deleteTarget
              ? `Delete Employee — ${deleteTarget.fullName} (${deleteTarget.employeeCode})`
              : 'Delete Employee'
        }
        footer={
          <>
            <button type="button" className="btn-secondary btn-sm" disabled={deleting} onClick={() => setDeleteTarget(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-danger btn-sm"
              disabled={deleting}
              onClick={async () => {
                if (!deleteTarget) return;
                setDeleting(true);
                try {
                  if (deleteTarget === 'bulk') {
                    const res = await api.post<{ deletedCount: number }>('/employees/bulk-delete', { employeeIds: selectedIds });
                    toast.success(`Deleted ${res.deletedCount} employee(s).`);
                    setSelectedIds([]);
                  } else {
                    await api.del(`/employees/${deleteTarget.id}`);
                    toast.success(`Deleted ${deleteTarget.fullName} (${deleteTarget.employeeCode}).`);
                  }
                  setDeleteTarget(null);
                  window.dispatchEvent(new CustomEvent('org:synced'));
                  void load();
                } catch (err) {
                  toast.error(errorMessage(err));
                } finally {
                  setDeleting(false);
                }
              }}
            >
              {deleting ? 'Deleting…' : 'Confirm Delete'}
            </button>
          </>
        }
      >
        <p className="text-sm text-ink-700">
          {deleteTarget === 'bulk'
            ? `Are you sure you want to remove ${selectedIds.length} selected employee(s) from active lists? Historical attendance, payroll, and audit records will be preserved.`
            : deleteTarget
              ? `Are you sure you want to delete ${deleteTarget.fullName} (${deleteTarget.employeeCode})? Historical attendance, payroll, and audit records will be preserved.`
              : ''}
        </p>
      </Modal>

      <ManageAccessModal
        employeeId={manageAccessId}
        onClose={() => setManageAccessId(null)}
        onSaved={() => void load()}
      />

      <BulkOrgAssignmentModal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onSuccess={() => {
          setSelectedIds([]);
          void load();
        }}
        initialEmployeeIds={bulkEmpIds}
        initialSingleEmployee={bulkSingleEmp}
        initialFilter={
          !bulkEmpIds && !bulkSingleEmp
            ? {
                locationId: locationId ? Number(locationId) : undefined,
                departmentId: departmentId ? Number(departmentId) : undefined,
                floorId: floorId ? Number(floorId) : undefined,
                sectionId: sectionId ? Number(sectionId) : undefined,
                designationId: designationId ? Number(designationId) : undefined,
                status: status || undefined,
              }
            : undefined
        }
      />
    </div>
  );
}
