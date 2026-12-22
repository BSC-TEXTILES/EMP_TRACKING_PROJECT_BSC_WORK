import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useSocketEvent } from '../contexts/RealtimeContext';
import { Avatar, Badge, Card, EmptyState, Field, Modal, Skeleton } from './ui';
import { Icon } from './icons';
import BulkOrgAssignmentModal, { type SingleEmployeePreset } from './BulkOrgAssignmentModal';

interface DepartmentCardItem {
  id: number;
  name: string;
  code: string;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  floorId: number | null;
  floorName: string | null;
  headEmployeeId: number | null;
  headName: string | null;
  headCode: string | null;
  description: string | null;
  isActive: boolean;
  sectionCount: number;
  employeeCount: number;
  assignedDesignations: string[];
}

interface DeptEmployeeItem {
  id: number;
  employeeCode: string;
  fullName: string;
  photoUrl: string | null;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  floorId: number | null;
  floorName: string | null;
  sectionId: number | null;
  sectionName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  departmentCode: string | null;
  designationId: number | null;
  designationTitle: string | null;
  roleId: number | null;
  roleName: string | null;
  managerId: number | null;
  managerName: string | null;
  status: string;
}

interface LocationOption {
  id: number;
  name: string;
  code: string;
}

interface FloorOption {
  id: number;
  locationId: number | null;
  name: string;
  code: string;
}

interface ManagerOption {
  id: number;
  employeeCode: string;
  fullName: string;
  locationId: number | null;
}

export default function DepartmentManagementTab({ onSynced }: { onSynced?: () => void }) {
  const toast = useToast();
  const { user, has } = useAuth();

  const canManageDepts =
    user?.roleSlug === 'super_admin' ||
    (user?.roleLevel ?? 0) >= 90 ||
    has('org.manage') ||
    has('locations.manage') ||
    has('hierarchy.manage');

  const canAssign =
    canManageDepts ||
    has('employees.manage');

  const [departments, setDepartments] = useState<DepartmentCardItem[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [floors, setFloors] = useState<FloorOption[]>([]);
  const [employeesForHead, setEmployeesForHead] = useState<ManagerOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [locationFilter, setLocationFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'all' | 'inactive'>('active');

  // Create / Edit Department Modal
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<DepartmentCardItem | null>(null);
  const [deptForm, setDeptForm] = useState({
    name: '',
    code: '',
    locationId: '',
    floorId: '',
    headEmployeeId: '',
    description: '',
  });
  const [deptSaving, setDeptSaving] = useState(false);

  // Department Employees Modal
  const [viewingDept, setViewingDept] = useState<DepartmentCardItem | null>(null);
  const [deptEmps, setDeptEmps] = useState<DeptEmployeeItem[]>([]);
  const [deptEmpsTotal, setDeptEmpsTotal] = useState(0);
  const [deptEmpsLoading, setDeptEmpsLoading] = useState(false);
  const [empSearch, setEmpSearch] = useState('');
  const [empLocFilter, setEmpLocFilter] = useState('');
  const [empStatusFilter, setEmpStatusFilter] = useState('active');
  const [empSort, setEmpSort] = useState('name_asc');
  const [empPage, setEmpPage] = useState(1);
  const [selectedEmpIds, setSelectedEmpIds] = useState<number[]>([]);

  // Bulk Assignment Modal
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkEmployeeIds, setBulkEmployeeIds] = useState<number[] | undefined>(undefined);
  const [bulkSingleEmployee, setBulkSingleEmployee] = useState<SingleEmployeePreset | null>(null);
  const [bulkFilterPreset, setBulkFilterPreset] = useState<{ locationId?: number; departmentId?: number } | undefined>(undefined);

  const loadDepartments = useCallback(async () => {
    setLoading(true);
    try {
      const [deptRes, locRes, floorRes] = await Promise.all([
        api.get<{ departments: DepartmentCardItem[] }>('/store-org/departments?includeInactive=true'),
        api.get<{ locations: LocationOption[] }>('/store-org/locations'),
        api.get<{ floors: FloorOption[] }>('/store-org/floors'),
      ]);
      setDepartments(deptRes.departments);
      setLocations(locRes.locations);
      setFloors(floorRes.floors);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadDepartments();
  }, [loadDepartments]);

  const loadDeptEmployees = useCallback(async () => {
    if (!viewingDept) return;
    setDeptEmpsLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(empPage),
        pageSize: '25',
        sortBy: empSort,
      });
      if (empSearch.trim()) qs.set('search', empSearch.trim());
      if (empLocFilter) qs.set('locationId', empLocFilter);
      if (empStatusFilter && empStatusFilter !== 'all') qs.set('status', empStatusFilter);

      const res = await api.get<{ items: DeptEmployeeItem[]; total: number }>(
        `/store-org/departments/${viewingDept.id}/employees?${qs.toString()}`,
      );
      setDeptEmps(res.items);
      setDeptEmpsTotal(res.total);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDeptEmpsLoading(false);
    }
  }, [viewingDept, empPage, empSort, empSearch, empLocFilter, empStatusFilter, toast]);

  useEffect(() => {
    if (viewingDept) void loadDeptEmployees();
  }, [viewingDept, loadDeptEmployees]);

  // Real-time sync listeners
  useSocketEvent('departments:updated', () => {
    void loadDepartments();
    if (viewingDept) void loadDeptEmployees();
  });
  useSocketEvent('employees:updated', () => {
    void loadDepartments();
    if (viewingDept) void loadDeptEmployees();
  });
  useEffect(() => {
    const handler = () => {
      void loadDepartments();
      if (viewingDept) void loadDeptEmployees();
    };
    window.addEventListener('org:synced', handler);
    return () => window.removeEventListener('org:synced', handler);
  }, [loadDepartments, loadDeptEmployees, viewingDept]);

  const filteredDepartments = useMemo(() => {
    return departments.filter((d) => {
      if (statusFilter === 'active' && !d.isActive) return false;
      if (statusFilter === 'inactive' && d.isActive) return false;
      if (locationFilter === 'shared' && d.locationId !== null) return false;
      if (locationFilter !== 'all' && locationFilter !== 'shared' && String(d.locationId ?? '') !== locationFilter) {
        return false;
      }
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          d.name.toLowerCase().includes(q) ||
          d.code.toLowerCase().includes(q) ||
          (d.locationName ?? '').toLowerCase().includes(q) ||
          (d.headName ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [departments, statusFilter, locationFilter, search]);

  const openCreateModal = () => {
    setEditingDept(null);
    setDeptForm({
      name: '',
      code: '',
      locationId: locationFilter !== 'all' && locationFilter !== 'shared' ? locationFilter : '',
      floorId: '',
      headEmployeeId: '',
      description: '',
    });
    api.get<{ employees: ManagerOption[] }>('/store-org/employees?status=active')
      .then((res) => setEmployeesForHead(res.employees))
      .catch(() => {});
    setDeptModalOpen(true);
  };

  const openEditModal = (dept: DepartmentCardItem) => {
    setEditingDept(dept);
    setDeptForm({
      name: dept.name,
      code: dept.code,
      locationId: dept.locationId ? String(dept.locationId) : '',
      floorId: dept.floorId ? String(dept.floorId) : '',
      headEmployeeId: dept.headEmployeeId ? String(dept.headEmployeeId) : '',
      description: dept.description ?? '',
    });
    api.get<{ employees: ManagerOption[] }>('/store-org/employees?status=active')
      .then((res) => setEmployeesForHead(res.employees))
      .catch(() => {});
    setDeptModalOpen(true);
  };

  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptForm.name.trim() || !deptForm.code.trim()) {
      toast.error('Department name and code are required.');
      return;
    }
    setDeptSaving(true);
    try {
      const payload = {
        name: deptForm.name.trim(),
        code: deptForm.code.trim().toUpperCase(),
        locationId: deptForm.locationId ? Number(deptForm.locationId) : null,
        floorId: deptForm.floorId ? Number(deptForm.floorId) : null,
        headEmployeeId: deptForm.headEmployeeId ? Number(deptForm.headEmployeeId) : null,
        description: deptForm.description.trim() || null,
      };
      if (editingDept) {
        await api.patch(`/store-org/departments/${editingDept.id}`, payload);
        toast.success('Department updated.');
      } else {
        await api.post('/store-org/departments', payload);
        toast.success('Department created.');
      }
      setDeptModalOpen(false);
      await loadDepartments();
      window.dispatchEvent(new CustomEvent('org:synced'));
      onSynced?.();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDeptSaving(false);
    }
  };

  const handleToggleActive = async (dept: DepartmentCardItem) => {
    try {
      if (dept.isActive) {
        await api.del(`/store-org/departments/${dept.id}`);
        toast.success(`${dept.name} deactivated.`);
      } else {
        await api.patch(`/store-org/departments/${dept.id}`, { isActive: true });
        toast.success(`${dept.name} activated.`);
      }
      await loadDepartments();
      window.dispatchEvent(new CustomEvent('org:synced'));
      onSynced?.();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const toggleSelectEmp = (id: number) => {
    setSelectedEmpIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const allPageSelected = deptEmps.length > 0 && deptEmps.every((e) => selectedEmpIds.includes(e.id));
  const toggleSelectAllPage = () => {
    if (allPageSelected) {
      const pageIds = new Set(deptEmps.map((e) => e.id));
      setSelectedEmpIds((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      setSelectedEmpIds((prev) => [...new Set([...prev, ...deptEmps.map((e) => e.id)])]);
    }
  };

  const modalFloors = useMemo(() => {
    if (!deptForm.locationId) return floors;
    return floors.filter((f) => String(f.locationId ?? '') === deptForm.locationId);
  }, [floors, deptForm.locationId]);

  const modalHeads = useMemo(() => {
    if (!deptForm.locationId) return employeesForHead;
    return employeesForHead.filter((e) => String(e.locationId ?? '') === deptForm.locationId);
  }, [employeesForHead, deptForm.locationId]);

  if (loading) {
    return (
      <Card className="card-pad">
        <Skeleton lines={8} />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-ink-100 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <input
              type="search"
              className="input py-1.5 pl-8 pr-3 text-sm w-60"
              placeholder="Search department, code, head…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400">
              <Icon name="search" size={14} />
            </span>
          </div>
          <select
            className="input py-1.5 text-sm"
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
          >
            <option value="all">All Locations</option>
            <option value="shared">Shared / All Stores</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} – {l.name}
              </option>
            ))}
          </select>
          <select
            className="input py-1.5 text-sm"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'active' | 'all' | 'inactive')}
          >
            <option value="active">Active Only</option>
            <option value="inactive">Inactive Only</option>
            <option value="all">All Statuses</option>
          </select>
          <span className="text-xs font-semibold text-ink-500">
            {filteredDepartments.length} {filteredDepartments.length === 1 ? 'Department' : 'Departments'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canAssign && (
            <button
              type="button"
              className="btn-secondary btn-sm inline-flex items-center gap-1.5 cursor-pointer"
              onClick={() => {
                setBulkEmployeeIds(undefined);
                setBulkSingleEmployee(null);
                setBulkFilterPreset(
                  locationFilter !== 'all' && locationFilter !== 'shared'
                    ? { locationId: Number(locationFilter) }
                    : undefined,
                );
                setBulkOpen(true);
              }}
            >
              <Icon name="users" size={14} />
              <span>Bulk Assign Employees</span>
            </button>
          )}
          {canManageDepts && (
            <button
              type="button"
              className="btn-primary btn-sm inline-flex items-center gap-1.5 !bg-brand-600 hover:!bg-brand-700 !text-white cursor-pointer"
              onClick={openCreateModal}
            >
              <Icon name="plus" size={14} />
              <span>Add Department</span>
            </button>
          )}
        </div>
      </div>

      {/* Department Cards Grid */}
      {filteredDepartments.length === 0 ? (
        <EmptyState
          title="No departments found"
          description="Try adjusting your location or search filters, or create a new department."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filteredDepartments.map((dept) => (
            <Card
              key={dept.id}
              className={`card-pad flex flex-col justify-between transition hover:shadow-sm ${
                !dept.isActive ? 'opacity-70 bg-ink-50/50' : ''
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <button
                      type="button"
                      className="text-left text-sm font-bold text-ink-900 hover:text-brand-700 transition cursor-pointer truncate block"
                      onClick={() => {
                        setViewingDept(dept);
                        setEmpPage(1);
                        setSelectedEmpIds([]);
                        setEmpLocFilter(dept.locationId ? String(dept.locationId) : '');
                      }}
                    >
                      {dept.name}
                    </button>
                    <p className="text-xs text-ink-400 font-mono">{dept.code}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Badge tone={dept.isActive ? 'brand' : 'neutral'}>{dept.employeeCount} staff</Badge>
                    {!dept.isActive && <Badge tone="danger">Inactive</Badge>}
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded-md bg-ink-100 px-2 py-0.5 font-medium text-ink-700">
                    {dept.locationCode ? `${dept.locationCode} – ${dept.locationName}` : 'Shared / All Stores'}
                  </span>
                  {dept.floorName && (
                    <span className="rounded-md bg-ink-100 px-2 py-0.5 text-ink-600">{dept.floorName}</span>
                  )}
                </div>

                <p className="mt-2 text-xs text-ink-500">
                  Head: <span className="font-medium text-ink-700">{dept.headName ?? 'Unassigned'}</span>
                </p>

                {dept.assignedDesignations.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {dept.assignedDesignations.slice(0, 6).map((title) => (
                      <span
                        key={title}
                        className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] text-ink-600"
                      >
                        {title}
                      </span>
                    ))}
                    {dept.assignedDesignations.length > 6 && (
                      <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] text-ink-500">
                        +{dept.assignedDesignations.length - 6} more
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-ink-100 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  className="text-xs font-semibold text-brand-700 hover:text-brand-800 cursor-pointer"
                  onClick={() => {
                    setViewingDept(dept);
                    setEmpPage(1);
                    setSelectedEmpIds([]);
                    setEmpLocFilter(dept.locationId ? String(dept.locationId) : '');
                  }}
                >
                  View Employees ({dept.employeeCount})
                </button>

                <div className="flex items-center gap-1.5">
                  {canAssign && (
                    <button
                      type="button"
                      className="btn-secondary btn-xs cursor-pointer"
                      onClick={() => {
                        setBulkEmployeeIds(undefined);
                        setBulkSingleEmployee(null);
                        setBulkFilterPreset({
                          locationId: dept.locationId ?? undefined,
                          departmentId: dept.id,
                        });
                        setBulkOpen(true);
                      }}
                    >
                      Manage Assignments
                    </button>
                  )}
                  {canManageDepts && (
                    <>
                      <button
                        type="button"
                        className="btn-secondary btn-xs cursor-pointer"
                        onClick={() => openEditModal(dept)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-xs cursor-pointer"
                        onClick={() => void handleToggleActive(dept)}
                      >
                        {dept.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Create / Edit Department Modal */}
      <Modal
        open={deptModalOpen}
        onClose={() => setDeptModalOpen(false)}
        title={editingDept ? `Edit Department — ${editingDept.name}` : 'Create Department'}
      >
        <form onSubmit={(e) => void handleSaveDepartment(e)} className="space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Department Name" required>
              <input
                type="text"
                className="input w-full text-sm"
                placeholder="e.g. 1F – SAREES"
                value={deptForm.name}
                onChange={(e) => setDeptForm((p) => ({ ...p, name: e.target.value }))}
              />
            </Field>
            <Field label="Department Code" required>
              <input
                type="text"
                className="input w-full text-sm uppercase"
                placeholder="e.g. SHI-SAREE"
                value={deptForm.code}
                onChange={(e) => setDeptForm((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Store Location">
              <select
                className="input w-full text-sm"
                value={deptForm.locationId}
                onChange={(e) => setDeptForm((p) => ({ ...p, locationId: e.target.value, floorId: '', headEmployeeId: '' }))}
              >
                <option value="">Shared / All Stores</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} – {l.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Floor">
              <select
                className="input w-full text-sm"
                value={deptForm.floorId}
                onChange={(e) => setDeptForm((p) => ({ ...p, floorId: e.target.value }))}
              >
                <option value="">Unassigned</option>
                {modalFloors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({f.code})
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <Field label="Department Head">
            <select
              className="input w-full text-sm"
              value={deptForm.headEmployeeId}
              onChange={(e) => setDeptForm((p) => ({ ...p, headEmployeeId: e.target.value }))}
            >
              <option value="">Unassigned</option>
              {modalHeads.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.fullName} ({h.employeeCode})
                </option>
              ))}
            </select>
          </Field>

          <Field label="Description">
            <input
              type="text"
              className="input w-full text-sm"
              value={deptForm.description}
              onChange={(e) => setDeptForm((p) => ({ ...p, description: e.target.value }))}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2 border-t border-ink-100">
            <button type="button" className="btn-secondary btn-sm" onClick={() => setDeptModalOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn-primary btn-sm" disabled={deptSaving}>
              {deptSaving ? 'Saving…' : editingDept ? 'Save Changes' : 'Create Department'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Department Employees Modal */}
      <Modal
        open={Boolean(viewingDept)}
        onClose={() => setViewingDept(null)}
        title={viewingDept ? `${viewingDept.name} (${viewingDept.code}) — Employees` : 'Department Employees'}
        size="xl"
      >
        {viewingDept && (
          <div className="space-y-3">
            {/* Filters & Export */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  className="input py-1 text-xs w-52"
                  placeholder="Search ID, name, designation…"
                  value={empSearch}
                  onChange={(e) => {
                    setEmpSearch(e.target.value);
                    setEmpPage(1);
                  }}
                />
                <select
                  className="input py-1 text-xs"
                  value={empLocFilter}
                  onChange={(e) => {
                    setEmpLocFilter(e.target.value);
                    setEmpPage(1);
                  }}
                >
                  <option value="">All Locations</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} – {l.name}
                    </option>
                  ))}
                </select>
                <select
                  className="input py-1 text-xs"
                  value={empStatusFilter}
                  onChange={(e) => {
                    setEmpStatusFilter(e.target.value);
                    setEmpPage(1);
                  }}
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="all">All Statuses</option>
                </select>
                <select
                  className="input py-1 text-xs"
                  value={empSort}
                  onChange={(e) => setEmpSort(e.target.value)}
                >
                  <option value="name_asc">Name (A–Z)</option>
                  <option value="name_desc">Name (Z–A)</option>
                  <option value="code_asc">ID (Asc)</option>
                  <option value="location_asc">Location</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn-secondary btn-xs cursor-pointer"
                  onClick={() => {
                    const qs = new URLSearchParams({ export: 'csv', sortBy: empSort });
                    if (empSearch.trim()) qs.set('search', empSearch.trim());
                    if (empLocFilter) qs.set('locationId', empLocFilter);
                    if (empStatusFilter && empStatusFilter !== 'all') qs.set('status', empStatusFilter);
                    window.open(`/api/store-org/departments/${viewingDept.id}/employees?${qs.toString()}`, '_blank');
                  }}
                >
                  Export CSV
                </button>
              </div>
            </div>

            {/* Bulk Selection Toolbar */}
            {canAssign && selectedEmpIds.length > 0 && (
              <div className="rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-brand-900">
                  {selectedEmpIds.length} employee(s) selected
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary btn-xs cursor-pointer"
                    onClick={() => setSelectedEmpIds([])}
                  >
                    Clear Selection
                  </button>
                  <button
                    type="button"
                    className="btn-primary btn-xs cursor-pointer"
                    onClick={() => {
                      setBulkEmployeeIds(selectedEmpIds);
                      setBulkSingleEmployee(null);
                      setBulkFilterPreset({
                        locationId: empLocFilter ? Number(empLocFilter) : (viewingDept.locationId ?? undefined),
                      });
                      setBulkOpen(true);
                    }}
                  >
                    Bulk Assign ({selectedEmpIds.length})
                  </button>
                </div>
              </div>
            )}

            {/* Table */}
            <div className="max-h-96 overflow-auto rounded-xl border border-ink-200">
              {deptEmpsLoading ? (
                <div className="p-4">
                  <Skeleton lines={6} />
                </div>
              ) : deptEmps.length === 0 ? (
                <div className="p-6 text-center text-xs text-ink-500">
                  No employees found in this department for the selected filters.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-ink-50 text-ink-600 sticky top-0">
                    <tr>
                      {canAssign && (
                        <th className="px-2.5 py-2 w-8">
                          <input type="checkbox" checked={allPageSelected} onChange={toggleSelectAllPage} />
                        </th>
                      )}
                      <th className="px-2.5 py-2 font-semibold">Employee</th>
                      <th className="px-2.5 py-2 font-semibold">Location</th>
                      <th className="px-2.5 py-2 font-semibold">Floor / Section</th>
                      <th className="px-2.5 py-2 font-semibold">Designation</th>
                      <th className="px-2.5 py-2 font-semibold">Manager</th>
                      <th className="px-2.5 py-2 font-semibold">Status</th>
                      {canAssign && <th className="px-2.5 py-2 font-semibold text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink-100">
                    {deptEmps.map((emp) => (
                      <tr key={emp.id} className="hover:bg-ink-50/50">
                        {canAssign && (
                          <td className="px-2.5 py-2">
                            <input
                              type="checkbox"
                              checked={selectedEmpIds.includes(emp.id)}
                              onChange={() => toggleSelectEmp(emp.id)}
                            />
                          </td>
                        )}
                        <td className="px-2.5 py-2">
                          <div className="flex items-center gap-2">
                            <Avatar name={emp.fullName} src={emp.photoUrl} size={32} />
                            <div>
                              <p className="font-semibold text-ink-900">{emp.fullName}</p>
                              <p className="text-[11px] text-ink-500 font-mono">{emp.employeeCode}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-2.5 py-2">{emp.locationCode ? `${emp.locationCode} – ${emp.locationName}` : '—'}</td>
                        <td className="px-2.5 py-2">
                          <span>{emp.floorName ?? 'Unassigned'}</span>
                          {emp.sectionName && <span className="text-ink-400"> · {emp.sectionName}</span>}
                        </td>
                        <td className="px-2.5 py-2">{emp.designationTitle ?? '—'}</td>
                        <td className="px-2.5 py-2">{emp.managerName ?? '—'}</td>
                        <td className="px-2.5 py-2">
                          <Badge tone={emp.status === 'active' ? 'success' : 'neutral'}>{emp.status}</Badge>
                        </td>
                        {canAssign && (
                          <td className="px-2.5 py-2 text-right">
                            <button
                              type="button"
                              className="btn-secondary btn-xs cursor-pointer"
                              onClick={() => {
                                setBulkEmployeeIds(undefined);
                                setBulkFilterPreset(undefined);
                                setBulkSingleEmployee(emp);
                                setBulkOpen(true);
                              }}
                            >
                              Assign
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between text-xs text-ink-500">
              <span>Total: {deptEmpsTotal} employee(s)</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={empPage <= 1}
                  onClick={() => setEmpPage((p) => Math.max(1, p - 1))}
                >
                  Prev
                </button>
                <span>Page {empPage}</span>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={empPage * 25 >= deptEmpsTotal}
                  onClick={() => setEmpPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Bulk / Single Assignment Modal */}
      <BulkOrgAssignmentModal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onSuccess={() => {
          setSelectedEmpIds([]);
          void loadDepartments();
          if (viewingDept) void loadDeptEmployees();
          onSynced?.();
        }}
        initialEmployeeIds={bulkEmployeeIds}
        initialSingleEmployee={bulkSingleEmployee}
        initialFilter={bulkFilterPreset}
      />
    </div>
  );
}
