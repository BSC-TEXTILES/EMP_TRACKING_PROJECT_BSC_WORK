import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, downloadReport, errorMessage } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, Badge, Card, EmptyState, Modal, PageHeader, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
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

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title="Employee Master"
        description="Search and filter employees across permitted locations, floors, sections, and designations."
      />

      {/* Search & Combined Filters */}
      <Card className="card-pad space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label className="label">Search Employee</label>
            <input
              className="input"
              placeholder="Name, Employee ID, code, or mobile…"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <div>
            <label className="label">Floor</label>
            <select className="input" value={floorId} onChange={(e) => { setFloorId(e.target.value); setSectionId(''); setPage(1); }}>
              <option value="">All Floors</option>
              {floorOptions.map((f) => (
                <option key={f.id} value={f.id}>
                  {multiLocation && !locationId && f.locationCode ? `${f.locationCode} · ${f.name}` : f.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Section</label>
            <select className="input" value={sectionId} onChange={(e) => { setSectionId(e.target.value); setPage(1); }}>
              <option value="">All Sections</option>
              {sectionOptions.map((s) => {
                const floor = s.floorId ? floorById.get(s.floorId) : undefined;
                const prefix = floorId ? '' : [multiLocation && !locationId ? floor?.locationCode : null, floor?.name].filter(Boolean).join(' · ');
                return (
                  <option key={s.id} value={s.id}>
                    {prefix ? `${prefix} · ${s.name}` : s.name}
                  </option>
                );
              })}
            </select>
          </div>
          <div>
            <label className="label">Designation</label>
            <select className="input" value={designationId} onChange={(e) => { setDesignationId(e.target.value); setPage(1); }}>
              <option value="">All Designations</option>
              {structure?.designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Status</label>
            <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            {structure && structure.locations.length > 1 && (
              <div className="flex min-w-0 max-w-full items-center gap-2">
                <span className="text-xs font-semibold text-ink-600">Location:</span>
                <select aria-label="Filter by location" className="input h-8 w-auto min-w-0 max-w-full py-0 text-xs" value={locationId} onChange={(e) => { setLocationId(e.target.value); setDepartmentId(''); setFloorId(''); setSectionId(''); setPage(1); }}>
                  <option value="">All Permitted Locations</option>
                  {structure.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                </select>
              </div>
            )}
            <select
              aria-label="Filter by department"
              className="input h-8 w-auto min-w-0 max-w-full py-0 text-xs"
              value={departmentId}
              onChange={(e) => { setDepartmentId(e.target.value); setPage(1); }}
            >
              <option value="">All Departments</option>
              {departments
                .filter((d) => !locationId || d.locationId === null || String(d.locationId) === locationId)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.code})
                  </option>
                ))}
            </select>
            <span className="text-xs text-ink-500">{total} employee(s) found</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-secondary btn-sm inline-flex items-center gap-1.5"
              onClick={() =>
                downloadReport({
                  type: 'employees',
                  format: 'xlsx',
                  ...(locationId ? { locationId } : {}),
                  ...(departmentId ? { departmentId } : {}),
                  ...(floorId ? { floorId } : {}),
                  ...(sectionId ? { sectionId } : {}),
                  ...(designationId ? { designationId } : {}),
                  ...(status ? { status } : {}),
                  ...(search.trim() ? { search: search.trim() } : {}),
                })
              }
            >
              <Icon name="download" size={14} />
              <span>Export</span>
            </button>
            {canAssign && (
              <button
                type="button"
                className="btn-primary btn-sm inline-flex items-center gap-1.5"
                onClick={() => setAddOpen(true)}
              >
                <Icon name="plus" size={14} />
                <span>Add Employee</span>
              </button>
            )}
            {canAssign && (
              <button
                type="button"
                className="btn-secondary btn-sm inline-flex items-center gap-1.5"
                onClick={() => navigate('/mall/employee-records?tab=import')}
              >
                <Icon name="file" size={14} />
                <span>Bulk Import</span>
              </button>
            )}
            {canAssign && (
              <button
                type="button"
                className="btn-primary btn-sm inline-flex items-center gap-1.5"
                onClick={() => {
                  setBulkSingleEmp(null);
                  setBulkEmpIds(selectedIds.length > 0 ? selectedIds : undefined);
                  setBulkOpen(true);
                }}
              >
                <Icon name="users" size={14} />
                <span>{selectedIds.length > 0 ? `Bulk Assign (${selectedIds.length})` : 'Bulk Assign'}</span>
              </button>
            )}
            <div className="inline-flex rounded-md border border-ink-300 bg-ink-50 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                  viewMode === 'table' ? 'bg-brand-700 text-white' : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                Table View
              </button>
              <button
                type="button"
                onClick={() => setViewMode('floor_wise')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                  viewMode === 'floor_wise' ? 'bg-brand-700 text-white' : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                Floor-wise View
              </button>
            </div>
            <select
              aria-label="Sort employees"
              className="input h-8 w-auto min-w-0 max-w-full py-0 text-xs"
              value={sortBy}
              onChange={(e) => { setSortBy(e.target.value as 'name_asc' | 'name_desc' | 'code_asc' | 'code_desc' | 'floor_asc' | 'status'); setPage(1); }}
            >
              <option value="name_asc">Sort: Name (A–Z)</option>
              <option value="name_desc">Sort: Name (Z–A)</option>
              <option value="code_asc">Sort: Employee ID (Low–High)</option>
              <option value="code_desc">Sort: Employee ID (High–Low)</option>
              <option value="floor_asc">Sort: Floor</option>
              <option value="status">Sort: Status</option>
            </select>
            <select
              aria-label="Show employees per page"
              className="input h-8 w-auto min-w-0 max-w-full py-0 text-xs"
              value={pageSize}
              onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
            >
              <option value={25}>Show: 25</option>
              <option value={50}>Show: 50</option>
              <option value={100}>Show: 100</option>
              <option value={200}>Show: 200</option>
              <option value={500}>Show: 500</option>
              <option value={1000}>Show: 1000</option>
              <option value={2000}>Show: All (up to 2000)</option>
            </select>
            <button type="button" className="btn-secondary btn-sm" onClick={() => { setDepartmentId(''); clearFilters(); }}>
              Clear Filters
            </button>
          </div>
        </div>

        {canAssign && selectedIds.length > 0 && (
          <div className="mt-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-brand-900">
              {selectedIds.length} employee(s) selected
            </span>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-secondary btn-xs" onClick={() => setSelectedIds([])}>
                Clear Selection
              </button>
              <button
                type="button"
                className="btn-primary btn-xs"
                onClick={() => {
                  setBulkSingleEmp(null);
                  setBulkEmpIds(selectedIds);
                  setBulkOpen(true);
                }}
              >
                Bulk Assign ({selectedIds.length})
              </button>
              {canDelete && (
                <button
                  type="button"
                  className="btn-danger btn-xs"
                  onClick={() => setDeleteTarget('bulk')}
                >
                  Bulk Delete ({selectedIds.length})
                </button>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* Master Table */}
      <Card>
        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-5">
            <p className="text-sm text-red-700">{error}</p>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void load()}>Try again</button>
          </div>
        ) : loading ? (
          <div className="p-5"><Skeleton lines={6} /></div>
        ) : items.length === 0 ? (
          <EmptyState
            title="No matching employees"
            description="Try adjusting your search or filter criteria."
            action={<button type="button" className="btn-secondary btn-sm" onClick={() => { setDepartmentId(''); clearFilters(); }}>Clear filters</button>}
          />
        ) : viewMode === 'floor_wise' ? (
          <div className="space-y-4 p-4">
            {floorGroups.map(({ label: floorLabel, emps: groupEmps }) => (
              <div key={floorLabel} className="rounded-lg border border-ink-200 bg-ink-50/40 p-3.5">
                <div className="mb-2.5 flex items-center justify-between border-b border-ink-200 pb-2">
                  <h3 className="text-sm font-semibold text-brand-900">{floorLabel}</h3>
                  <Badge tone="neutral">{groupEmps.length} employee(s)</Badge>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {groupEmps.map((emp) => (
                    <div
                      key={emp.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-ink-200 bg-white p-3 transition hover:border-brand-400"
                    >
                      <button
                        type="button"
                        onClick={() => setSelected(emp)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <Avatar name={emp.fullName} src={emp.photoUrl} size={32} />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink-900">{emp.fullName}</p>
                          <p className="truncate text-xs text-ink-500">
                            {emp.employeeCode} · {emp.sectionName ?? 'No section'}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm shrink-0"
                        onClick={() => setManageAccessId(emp.id)}
                      >
                        Access
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  {canAssign && (
                    <th className="w-8">
                      <input
                        type="checkbox"
                        aria-label="Select all on page"
                        checked={sortedItems.length > 0 && sortedItems.every((e) => selectedIds.includes(e.id))}
                        onChange={() => {
                          const allSelected = sortedItems.every((e) => selectedIds.includes(e.id));
                          const pageIds = new Set(sortedItems.map((e) => e.id));
                          setSelectedIds((prev) =>
                            allSelected
                              ? prev.filter((id) => !pageIds.has(id))
                              : [...new Set([...prev, ...sortedItems.map((e) => e.id)])],
                          );
                        }}
                      />
                    </th>
                  )}
                  <th>Employee ID</th>
                  <th>Name</th>
                  <th>Location</th>
                  <th>Phone</th>
                  <th>Department</th>
                  <th>Floor</th>
                  <th>Section</th>
                  <th>Designation</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {sortedItems.map((emp) => (
                  <tr key={emp.id} className="cursor-pointer" onClick={() => setSelected(emp)}>
                    {canAssign && (
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${emp.fullName}`}
                          checked={selectedIds.includes(emp.id)}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              prev.includes(emp.id) ? prev.filter((x) => x !== emp.id) : [...prev, emp.id],
                            )
                          }
                        />
                      </td>
                    )}
                    <td className="font-mono font-semibold text-brand-800">{emp.employeeCode}</td>
                    <td>
                      <div className="flex items-center gap-2.5">
                        <Avatar name={emp.fullName} src={emp.photoUrl} size={32} />
                        <div>
                          <p className="font-semibold text-ink-900">{emp.fullName}</p>
                          <p className="text-xs text-ink-500">{emp.roleName}</p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-xs font-medium text-ink-700">
                      {emp.locationCode ? `${emp.locationCode} – ${emp.locationName ?? ''}` : (emp.locationName ?? '—')}
                    </td>
                    <td>{emp.mobile || '—'}</td>
                    <td>{emp.departmentName ?? 'Unassigned'}</td>
                    <td>{emp.floorName ?? 'Unassigned'}</td>
                    <td>{emp.sectionName ?? 'Unassigned'}</td>
                    <td>{emp.designationTitle ?? '—'}</td>
                    <td>
                      <Badge tone={emp.status === 'active' ? 'success' : 'neutral'}>
                        {emp.status === 'active' ? 'Active' : emp.status}
                      </Badge>
                    </td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        {canAssign && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => setEditEmployeeId(emp.id)}
                          >
                            Edit
                          </button>
                        )}
                        {canAssign && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => {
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
                            }}
                          >
                            Assign
                          </button>
                        )}
                        {canManageAccess && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => setManageAccessId(emp.id)}
                          >
                            Manage Access
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            className="btn-danger btn-sm"
                            onClick={() => setDeleteTarget(emp)}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-100 px-4 py-3 text-xs text-ink-600">
            <span>
              Showing {((page - 1) * pageSize) + 1}–{Math.min(page * pageSize, total)} of {total} employees (Page {page} of {Math.max(1, Math.ceil(total / pageSize))})
            </span>
            {total > pageSize && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
                {Array.from({ length: Math.min(7, Math.ceil(total / pageSize)) }, (_, idx) => {
                  const totalPages = Math.ceil(total / pageSize);
                  let pageNum = idx + 1;
                  if (totalPages > 7) {
                    const start = Math.max(1, Math.min(page - 3, totalPages - 6));
                    pageNum = start + idx;
                  }
                  return (
                    <button
                      key={pageNum}
                      type="button"
                      className={pageNum === page ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                      onClick={() => setPage(pageNum)}
                    >
                      {pageNum}
                    </button>
                  );
                })}
                <button type="button" className="btn-secondary btn-sm" disabled={page * pageSize >= total} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            )}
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
