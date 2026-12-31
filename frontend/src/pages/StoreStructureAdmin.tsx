import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useDocumentTitle } from '../lib/hooks';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, Skeleton, Tabs } from '../components/ui';

type TabKey = 'hierarchy' | 'floors' | 'departments' | 'sections' | 'roles' | 'supervisors' | 'mapping';

interface LocationItem {
  id: number;
  name: string;
  code: string;
  city: string | null;
  floorCount: number;
  departmentCount: number;
  sectionCount: number;
  activeEmployeeCount: number;
}

interface FloorItem {
  id: number;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  name: string;
  code: string;
  sortOrder: number;
  isActive: boolean;
  supervisorEmployeeId: number | null;
  supervisorName: string | null;
  employeeCount: number;
}

interface DepartmentItem {
  id: number;
  name: string;
  code: string;
  locationId: number | null;
  locationName: string | null;
  floorId: number | null;
  floorName: string | null;
  headEmployeeId: number | null;
  headName: string | null;
  description: string | null;
  isActive: boolean;
  sectionCount: number;
  employeeCount: number;
}

interface SectionItem {
  id: number;
  locationId: number | null;
  locationName: string | null;
  floorId: number | null;
  floorName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  name: string;
  code: string;
  isActive: boolean;
  supervisorEmployeeId: number | null;
  supervisorName: string | null;
  employeeCount: number;
}

interface RoleItem {
  id: number;
  name: string;
  slug: string;
  category: string;
  level: number;
  description: string | null;
  isSystem: boolean;
  employeeCount: number;
}

interface SupervisorAssignmentItem {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  employeeStatus: string;
  locationId: number;
  locationName: string;
  scopeType: 'store' | 'floor' | 'department' | 'section';
  floorId: number | null;
  floorName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  sectionId: number | null;
  sectionName: string | null;
  roleName: string | null;
  isPrimary: boolean;
}

interface EmployeeMappingItem {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string;
  status: string;
  locationId: number | null;
  locationName: string | null;
  floorId: number | null;
  floorName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  sectionId: number | null;
  sectionName: string | null;
  designationId: number | null;
  designationTitle: string | null;
  roleId: number;
  roleName: string;
  managerId: number | null;
  managerName: string | null;
  assignedSupervisorId: number | null;
  supervisorName: string | null;
}

interface DesignationItem {
  id: number;
  title: string;
  department_id?: number | null;
}

interface HierarchyResponse {
  locations: Array<
    LocationItem & {
      storeSupervisors: SupervisorAssignmentItem[];
      floors: Array<
        FloorItem & {
          supervisors: SupervisorAssignmentItem[];
          departments: Array<
            DepartmentItem & {
              supervisors: SupervisorAssignmentItem[];
              sections: Array<
                SectionItem & {
                  supervisors: SupervisorAssignmentItem[];
                  employees: EmployeeMappingItem[];
                }
              >;
            }
          >;
          unassignedSections?: Array<
            SectionItem & {
              supervisors: SupervisorAssignmentItem[];
              employees: EmployeeMappingItem[];
            }
          >;
        }
      >;
    }
  >;
}

export default function StoreStructureAdmin() {
  useDocumentTitle('Store Structure & Role Mapping');
  const { has } = useAuth();
  const { toast: showToast } = useToast();

  const canManageOrg = has('org.manage') || has('locations.manage') || has('hierarchy.manage');
  const canManageMapping = canManageOrg || has('employees.manage');
  const canManageRoles = has('roles.manage') || has('org.manage');

  const [tab, setTab] = useState<TabKey>('hierarchy');
  const [selectedLocationId, setSelectedLocationId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [floors, setFloors] = useState<FloorItem[]>([]);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [sections, setSections] = useState<SectionItem[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [supervisors, setSupervisors] = useState<SupervisorAssignmentItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeMappingItem[]>([]);
  const [designations, setDesignations] = useState<DesignationItem[]>([]);
  const [hierarchy, setHierarchy] = useState<HierarchyResponse>({ locations: [] });

  const [empSearch, setEmpSearch] = useState('');
  const [editingEmp, setEditingEmp] = useState<EmployeeMappingItem | null>(null);
  const [empForm, setEmpForm] = useState<{
    locationId: string;
    floorId: string;
    departmentId: string;
    sectionId: string;
    designationId: string;
    roleId: string;
    managerId: string;
    assignedSupervisorId: string;
    status: 'active' | 'inactive';
  }>({
    locationId: '',
    floorId: '',
    departmentId: '',
    sectionId: '',
    designationId: '',
    roleId: '',
    managerId: '',
    assignedSupervisorId: '',
    status: 'active',
  });

  const [supScopeType, setSupScopeType] = useState<'store' | 'floor' | 'department' | 'section'>('section');
  const [supLocationId, setSupLocationId] = useState('');
  const [supFloorId, setSupFloorId] = useState('');
  const [supDeptId, setSupDeptId] = useState('');
  const [supSectionId, setSupSectionId] = useState('');

  // Edit modals for Floor, Department, Section, Role
  const [editingFloor, setEditingFloor] = useState<FloorItem | null>(null);
  const [floorForm, setFloorForm] = useState({ name: '', code: '', sortOrder: '1', supervisorEmployeeId: '', locationId: '' });

  const [editingDept, setEditingDept] = useState<DepartmentItem | null>(null);
  const [deptForm, setDeptForm] = useState({ name: '', code: '', locationId: '', floorId: '', headEmployeeId: '', description: '' });

  const [editingSection, setEditingSection] = useState<SectionItem | null>(null);
  const [sectionForm, setSectionForm] = useState({ name: '', code: '', floorId: '', departmentId: '', supervisorEmployeeId: '' });

  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const [roleForm, setRoleForm] = useState({ name: '', slug: '', level: '30', description: '' });

  // Unified Delete confirmation modal for Floor, Department, Section, Role
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: 'floor' | 'department' | 'section' | 'role';
    id: number;
    name: string;
    count: number;
  } | null>(null);
  const [forceDelete, setForceDelete] = useState(false);
  const [moveToRoleId, setMoveToRoleId] = useState('');

  const locQuery = selectedLocationId ? `?locationId=${selectedLocationId}` : '';

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [locRes, floorRes, deptRes, secRes, roleRes, supRes, empRes, hierRes, structRes] = await Promise.all([
        api.get<{ locations: LocationItem[] }>('/store-org/locations'),
        api.get<{ floors: FloorItem[] }>(`/store-org/floors${locQuery}`),
        api.get<{ departments: DepartmentItem[] }>(`/store-org/departments${locQuery}`),
        api.get<{ sections: SectionItem[] }>(`/store-org/sections${locQuery}`),
        api.get<{ roles: RoleItem[] }>('/store-org/roles'),
        api.get<{ supervisors: SupervisorAssignmentItem[] }>(`/store-org/supervisors${locQuery}`),
        api.get<{ employees: EmployeeMappingItem[] }>(`/store-org/employees${locQuery}`),
        api.get<HierarchyResponse>(`/store-org/hierarchy${locQuery}`),
        api.get<{ designations: DesignationItem[] }>('/employees/structure'),
      ]);
      setLocations(locRes.locations);
      setFloors(floorRes.floors);
      setDepartments(deptRes.departments);
      setSections(secRes.sections);
      setRoles(roleRes.roles);
      setSupervisors(supRes.supervisors);
      setEmployees(empRes.employees);
      setHierarchy(hierRes);
      setDesignations(structRes.designations ?? []);
      if (!supLocationId && locRes.locations.length > 0) {
        setSupLocationId(String(locRes.locations[0].id));
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [locQuery, supLocationId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeEmployees = useMemo(() => employees.filter((e) => e.status === 'active'), [employees]);

  const filteredEmployees = useMemo(() => {
    const q = empSearch.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(
      (e) =>
        e.fullName.toLowerCase().includes(q) ||
        e.employeeCode.toLowerCase().includes(q) ||
        (e.departmentName ?? '').toLowerCase().includes(q) ||
        (e.sectionName ?? '').toLowerCase().includes(q),
    );
  }, [employees, empSearch]);

  const openEditEmployee = (emp: EmployeeMappingItem) => {
    setEditingEmp(emp);
    setEmpForm({
      locationId: emp.locationId ? String(emp.locationId) : locations[0] ? String(locations[0].id) : '',
      floorId: emp.floorId ? String(emp.floorId) : '',
      departmentId: emp.departmentId ? String(emp.departmentId) : '',
      sectionId: emp.sectionId ? String(emp.sectionId) : '',
      designationId: emp.designationId ? String(emp.designationId) : '',
      roleId: String(emp.roleId),
      managerId: emp.managerId ? String(emp.managerId) : '',
      assignedSupervisorId: emp.assignedSupervisorId ? String(emp.assignedSupervisorId) : '',
      status: emp.status === 'inactive' ? 'inactive' : 'active',
    });
  };

  const handleSaveEmployeeMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmp) return;
    setBusy(true);
    try {
      await api.put(`/store-org/employees/${editingEmp.id}/mapping`, {
        locationId: Number(empForm.locationId),
        floorId: empForm.floorId ? Number(empForm.floorId) : null,
        departmentId: empForm.departmentId ? Number(empForm.departmentId) : null,
        sectionId: empForm.sectionId ? Number(empForm.sectionId) : null,
        designationId: empForm.designationId ? Number(empForm.designationId) : null,
        roleId: empForm.roleId ? Number(empForm.roleId) : undefined,
        managerId: empForm.managerId ? Number(empForm.managerId) : null,
        assignedSupervisorId: empForm.assignedSupervisorId ? Number(empForm.assignedSupervisorId) : null,
        status: empForm.status,
      });
      showToast('Employee mapping updated.', 'success');
      setEditingEmp(null);
      await loadAll();
    } catch (err) {
      showToast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const tabItems = [
    { value: 'hierarchy', label: 'Hierarchy View' },
    { value: 'floors', label: 'Floors', count: floors.length },
    { value: 'departments', label: 'Departments', count: departments.length },
    { value: 'sections', label: 'Sections', count: sections.length },
    { value: 'roles', label: 'Roles', count: roles.length },
    { value: 'supervisors', label: 'Supervisors', count: supervisors.length },
    { value: 'mapping', label: 'Employee Mapping', count: employees.length },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Store Structure & Role Mapping"
        description="Configure Davanagere, Shivamogga & Belagavi floors, departments, sections, operational roles, supervisors, and employee mappings."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by store location"
              className="input w-48"
              value={selectedLocationId}
              onChange={(e) => setSelectedLocationId(e.target.value)}
            >
              <option value="">All Authorized Stores</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name} ({loc.code})
                </option>
              ))}
            </select>
            <button type="button" className="btn-secondary" onClick={() => void loadAll()} disabled={loading}>
              Refresh
            </button>
          </div>
        }
      />

      {error && (
        <div role="alert">
          <Card className="card-pad border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>
        </div>
      )}

      {/* Store Summary Cards */}
      <div className="grid gap-3 sm:grid-cols-3">
        {locations.map((loc) => (
          <Card key={loc.id} className="card-pad">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-ink-500">{loc.code}</p>
                <h3 className="text-base font-semibold text-ink-900">{loc.name}</h3>
              </div>
              <Badge tone="brand">{loc.activeEmployeeCount} Active Staff</Badge>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs text-ink-600">
              <div className="rounded bg-ink-50 p-2">
                <div className="font-semibold text-ink-900">{loc.floorCount}</div>
                <div>Floors</div>
              </div>
              <div className="rounded bg-ink-50 p-2">
                <div className="font-semibold text-ink-900">{loc.departmentCount}</div>
                <div>Depts</div>
              </div>
              <div className="rounded bg-ink-50 p-2">
                <div className="font-semibold text-ink-900">{loc.sectionCount}</div>
                <div>Sections</div>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Tabs tabs={tabItems} value={tab} onChange={(val) => setTab(val as TabKey)} />

      {loading ? (
        <Card className="card-pad space-y-3">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-24 w-full" />
        </Card>
      ) : (
        <>
          {/* 1. Organizational Hierarchy View */}
          {tab === 'hierarchy' && (
            <div className="space-y-4">
              {hierarchy.locations.length === 0 ? (
                <Card className="card-pad text-sm text-ink-500">No store hierarchy records visible in your current scope.</Card>
              ) : (
                hierarchy.locations.map((loc) => (
                  <Card key={loc.id} className="card-pad space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 pb-3">
                      <div>
                        <h3 className="text-lg font-semibold text-ink-900">
                          {loc.name} ({loc.code})
                        </h3>
                        <p className="text-xs text-ink-500">
                          Store Supervisors:{' '}
                          {loc.storeSupervisors.length > 0
                            ? loc.storeSupervisors.map((s) => `${s.employeeName} (${s.roleName ?? 'Manager'})`).join(', ')
                            : 'None assigned'}
                        </p>
                      </div>
                      <Badge tone="neutral">{loc.floors.length} Floors</Badge>
                    </div>

                    <div className="space-y-3">
                      {loc.floors.map((floor) => (
                        <div key={floor.id} className="rounded-lg border border-ink-200 p-3 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-semibold text-ink-900">
                              {floor.name} <span className="text-xs text-ink-500">({floor.code})</span>
                            </div>
                            <div className="text-xs text-ink-600">
                              Floor Supervisor: {floor.supervisorName ?? floor.supervisors[0]?.employeeName ?? 'Unassigned'}
                            </div>
                          </div>

                          <div className="grid gap-3 md:grid-cols-2">
                            {floor.departments.map((dept) => (
                              <div key={dept.id} className="rounded bg-ink-50 p-3 space-y-2">
                                <div className="flex items-center justify-between">
                                  <span className="font-medium text-ink-900">{dept.name}</span>
                                  <span className="text-xs text-ink-500">Head: {dept.headName ?? 'Unassigned'}</span>
                                </div>
                                {dept.sections.length === 0 ? (
                                  <p className="text-xs text-ink-500">No sections mapped on this floor.</p>
                                ) : (
                                  <div className="space-y-1.5">
                                    {dept.sections.map((sec) => (
                                      <div key={sec.id} className="rounded border border-ink-200 bg-white p-2 text-xs">
                                        <div className="flex items-center justify-between font-medium text-ink-800">
                                          <span>
                                            {sec.name} ({sec.code})
                                          </span>
                                          <Badge tone="neutral">{sec.employees.length} staff</Badge>
                                        </div>
                                        <div className="text-ink-500 mt-0.5">
                                          Supervisor: {sec.supervisorName ?? sec.supervisors[0]?.employeeName ?? 'Unassigned'}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                            {(floor.unassignedSections?.length ?? 0) > 0 && (
                              <div className="rounded bg-ink-50 p-3 space-y-2">
                                <span className="font-medium text-ink-900">Sections without a department</span>
                                <div className="space-y-1.5">
                                  {floor.unassignedSections!.map((sec) => (
                                    <div key={sec.id} className="rounded border border-ink-200 bg-white p-2 text-xs">
                                      <div className="flex items-center justify-between font-medium text-ink-800">
                                        <span>{sec.name} ({sec.code})</span>
                                        <Badge tone="neutral">{sec.employees.length} staff</Badge>
                                      </div>
                                      <div className="text-ink-500 mt-0.5">
                                        Supervisor: {sec.supervisorName ?? sec.supervisors[0]?.employeeName ?? 'Unassigned'}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </Card>
                ))
              )}
            </div>
          )}

          {/* 2. Floor Management */}
          {tab === 'floors' && (
            <div className="space-y-4">
              {canManageOrg && (
                <Card className="card-pad">
                  <h3 className="mb-3 text-sm font-semibold text-ink-900">Add Store Floor</h3>
                  <form
                    className="grid items-end gap-3 sm:grid-cols-4"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const fd = new FormData(form);
                      setBusy(true);
                      try {
                        await api.post('/store-org/floors', {
                          locationId: Number(fd.get('locationId')),
                          name: String(fd.get('name')),
                          code: String(fd.get('code')),
                          sortOrder: Number(fd.get('sortOrder') || 1),
                        });
                        form.reset();
                        showToast('Floor created.', 'success');
                        await loadAll();
                      } catch (err) {
                        showToast(errorMessage(err), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Field label="Store Location" required>
                      <select name="locationId" className="input" required defaultValue={selectedLocationId || ''}>
                        <option value="" disabled>
                          Select store
                        </option>
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Floor Name" required>
                      <input name="name" className="input" placeholder="e.g. Second Floor" required minLength={2} />
                    </Field>
                    <Field label="Floor Code" required>
                      <input name="code" className="input" placeholder="e.g. SF" required maxLength={24} />
                    </Field>
                    <div className="flex gap-2">
                      <Field label="Order">
                        <input name="sortOrder" type="number" className="input w-20" defaultValue={1} min={0} />
                      </Field>
                      <button type="submit" className="btn-primary self-end" disabled={busy}>
                        Add Floor
                      </button>
                    </div>
                  </form>
                </Card>
              )}

              <Card className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Store</th>
                      <th>Floor</th>
                      <th>Code</th>
                      <th>Supervisor</th>
                      <th>Active Staff</th>
                      {canManageOrg && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {floors.map((f) => (
                      <tr key={f.id}>
                        <td>{f.locationName ?? <span className="badge bg-amber-50 text-amber-800" title="Edit the floor to choose its store">All stores</span>}</td>
                        <td className="font-medium">{f.name}</td>
                        <td>{f.code}</td>
                        <td>{f.supervisorName ?? '—'}</td>
                        <td>{f.employeeCount}</td>
                        {canManageOrg && (
                          <td>
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setEditingFloor(f);
                                  setFloorForm({
                                    name: f.name,
                                    code: f.code,
                                    sortOrder: String(f.sortOrder ?? 1),
                                    supervisorEmployeeId: f.supervisorEmployeeId ? String(f.supervisorEmployeeId) : '',
                                    locationId: f.locationId ? String(f.locationId) : '',
                                  });
                                }}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="btn-danger btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setForceDelete(false);
                                  setDeleteTarget({ kind: 'floor', id: f.id, name: f.name, count: f.employeeCount });
                                }}
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {floors.length === 0 && <p className="p-4 text-sm text-ink-500">No floors found.</p>}
              </Card>
            </div>
          )}

          {/* 3. Department Management */}
          {tab === 'departments' && (
            <div className="space-y-4">
              {canManageOrg && (
                <Card className="card-pad">
                  <h3 className="mb-3 text-sm font-semibold text-ink-900">Add Store Department</h3>
                  <form
                    className="grid items-end gap-3 sm:grid-cols-5"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const fd = new FormData(form);
                      setBusy(true);
                      try {
                        await api.post('/store-org/departments', {
                          locationId: fd.get('locationId') ? Number(fd.get('locationId')) : null,
                          floorId: fd.get('floorId') ? Number(fd.get('floorId')) : null,
                          name: String(fd.get('name')),
                          code: String(fd.get('code')),
                          description: String(fd.get('description') || '') || null,
                        });
                        form.reset();
                        showToast('Department created.', 'success');
                        await loadAll();
                      } catch (err) {
                        showToast(errorMessage(err), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Field label="Store Location">
                      <select name="locationId" className="input" defaultValue={selectedLocationId || ''}>
                        <option value="">All / Global</option>
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Floor">
                      <select name="floorId" className="input" defaultValue="">
                        <option value="">Optional floor</option>
                        {floors.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.locationName ? `${f.locationName} - ` : ''}
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Department Name" required>
                      <input name="name" className="input" placeholder="e.g. Bridal Sarees" required minLength={2} />
                    </Field>
                    <Field label="Code" required>
                      <input name="code" className="input" placeholder="e.g. DAV-BRIDAL" required minLength={2} />
                    </Field>
                    <button type="submit" className="btn-primary" disabled={busy}>
                      Add Department
                    </button>
                  </form>
                </Card>
              )}

              <Card className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Store</th>
                      <th>Floor</th>
                      <th>Department</th>
                      <th>Code</th>
                      <th>Department Head</th>
                      <th>Sections</th>
                      <th>Staff</th>
                      {canManageOrg && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {departments.map((d) => (
                      <tr key={d.id}>
                        <td>{d.locationName ?? 'All stores'}</td>
                        <td>{d.floorName ?? '—'}</td>
                        <td className="font-medium">{d.name}</td>
                        <td>{d.code}</td>
                        <td>{d.headName ?? '—'}</td>
                        <td>{d.sectionCount}</td>
                        <td>{d.employeeCount}</td>
                        {canManageOrg && (
                          <td>
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setEditingDept(d);
                                  setDeptForm({
                                    name: d.name,
                                    code: d.code,
                                    locationId: d.locationId ? String(d.locationId) : '',
                                    floorId: d.floorId ? String(d.floorId) : '',
                                    headEmployeeId: d.headEmployeeId ? String(d.headEmployeeId) : '',
                                    description: d.description ?? '',
                                  });
                                }}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="btn-danger btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setForceDelete(false);
                                  setDeleteTarget({ kind: 'department', id: d.id, name: d.name, count: d.employeeCount });
                                }}
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {departments.length === 0 && <p className="p-4 text-sm text-ink-500">No departments found.</p>}
              </Card>
            </div>
          )}

          {/* 4. Section Management */}
          {tab === 'sections' && (
            <div className="space-y-4">
              {canManageOrg && (
                <Card className="card-pad">
                  <h3 className="mb-3 text-sm font-semibold text-ink-900">Add Section</h3>
                  <form
                    className="grid items-end gap-3 sm:grid-cols-5"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const fd = new FormData(form);
                      setBusy(true);
                      try {
                        await api.post('/store-org/sections', {
                          floorId: Number(fd.get('floorId')),
                          departmentId: fd.get('departmentId') ? Number(fd.get('departmentId')) : null,
                          name: String(fd.get('name')),
                          code: String(fd.get('code')),
                        });
                        form.reset();
                        showToast('Section created.', 'success');
                        await loadAll();
                      } catch (err) {
                        showToast(errorMessage(err), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Field label="Floor" required>
                      <select name="floorId" className="input" required defaultValue="">
                        <option value="" disabled>
                          Select floor
                        </option>
                        {floors.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.locationName ? `${f.locationName} - ` : ''}
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Department">
                      <select name="departmentId" className="input" defaultValue="">
                        <option value="">Optional department</option>
                        {departments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.locationName ? `${d.locationName} - ` : ''}
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Section Name" required>
                      <input name="name" className="input" placeholder="e.g. Kanjivaram Silk" required minLength={2} />
                    </Field>
                    <Field label="Code" required>
                      <input name="code" className="input" placeholder="e.g. DAV-SEC-KANJI" required />
                    </Field>
                    <button type="submit" className="btn-primary" disabled={busy}>
                      Add Section
                    </button>
                  </form>
                </Card>
              )}

              <Card className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Store</th>
                      <th>Floor</th>
                      <th>Department</th>
                      <th>Section</th>
                      <th>Code</th>
                      <th>Supervisor</th>
                      <th>Staff</th>
                      {canManageOrg && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {sections.map((s) => (
                      <tr key={s.id}>
                        <td>{s.locationName ?? '—'}</td>
                        <td>{s.floorName ?? '—'}</td>
                        <td>{s.departmentName ?? '—'}</td>
                        <td className="font-medium">{s.name}</td>
                        <td>{s.code}</td>
                        <td>{s.supervisorName ?? '—'}</td>
                        <td>{s.employeeCount}</td>
                        {canManageOrg && (
                          <td>
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setEditingSection(s);
                                  setSectionForm({
                                    name: s.name,
                                    code: s.code,
                                    floorId: s.floorId ? String(s.floorId) : '',
                                    departmentId: s.departmentId ? String(s.departmentId) : '',
                                    supervisorEmployeeId: s.supervisorEmployeeId ? String(s.supervisorEmployeeId) : '',
                                  });
                                }}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="btn-danger btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setForceDelete(false);
                                  setDeleteTarget({ kind: 'section', id: s.id, name: s.name, count: s.employeeCount });
                                }}
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {sections.length === 0 && <p className="p-4 text-sm text-ink-500">No sections found.</p>}
              </Card>
            </div>
          )}

          {/* 5. Role Management */}
          {tab === 'roles' && (
            <div className="space-y-4">
              {canManageRoles && (
                <Card className="card-pad">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-ink-900">Create Operational Role</h3>
                    <Link to="/admin/roles" className="text-xs font-medium text-brand-700 hover:underline">
                      Open Full Permission Matrix →
                    </Link>
                  </div>
                  <form
                    className="grid items-end gap-3 sm:grid-cols-5"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const fd = new FormData(form);
                      setBusy(true);
                      try {
                        await api.post('/store-org/roles', {
                          name: String(fd.get('name')),
                          slug: String(fd.get('slug')).toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                          category: String(fd.get('category') || 'retail'),
                          level: Number(fd.get('level') || 30),
                          description: String(fd.get('description') || '') || undefined,
                        });
                        form.reset();
                        showToast('Role created.', 'success');
                        await loadAll();
                      } catch (err) {
                        showToast(errorMessage(err), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Field label="Role Name" required>
                      <input name="name" className="input" placeholder="e.g. Ethnic Section Supervisor" required />
                    </Field>
                    <Field label="Slug" required>
                      <input name="slug" className="input" placeholder="e.g. ethnic_section_supervisor" required />
                    </Field>
                    <Field label="Category">
                      <select name="category" className="input" defaultValue="retail">
                        <option value="retail">Retail / Store</option>
                        <option value="management">Management</option>
                        <option value="hr">HR</option>
                        <option value="general">General</option>
                      </select>
                    </Field>
                    <Field label="Level (1–99)">
                      <input name="level" type="number" className="input" defaultValue={32} min={1} max={99} />
                    </Field>
                    <button type="submit" className="btn-primary" disabled={busy}>
                      Create Role
                    </button>
                  </form>
                </Card>
              )}

              <Card className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Role Name</th>
                      <th>Slug</th>
                      <th>Category</th>
                      <th>Level</th>
                      <th>Active Users</th>
                      <th>Description</th>
                      {canManageRoles && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {roles.map((r) => (
                      <tr key={r.id}>
                        <td className="font-medium">{r.name}</td>
                        <td className="font-mono text-xs">{r.slug}</td>
                        <td>
                          <Badge tone={r.category === 'retail' ? 'brand' : 'neutral'}>{r.category}</Badge>
                        </td>
                        <td>{r.level}</td>
                        <td>{r.employeeCount}</td>
                        <td className="text-xs text-ink-600">{r.description ?? '—'}</td>
                        {canManageRoles && (
                          <td>
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                disabled={busy}
                                onClick={() => {
                                  setEditingRole(r);
                                  setRoleForm({
                                    name: r.name,
                                    slug: r.slug,
                                    level: String(r.level),
                                    description: r.description ?? '',
                                  });
                                }}
                              >
                                Edit
                              </button>
                              {!r.isSystem && (
                                <button
                                  type="button"
                                  className="btn-danger btn-sm"
                                  disabled={busy}
                                  onClick={() => {
                                    setMoveToRoleId('');
                                    setDeleteTarget({ kind: 'role', id: r.id, name: r.name, count: r.employeeCount });
                                  }}
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          )}

          {/* 6. Supervisor Assignment */}
          {tab === 'supervisors' && (
            <div className="space-y-4">
              {canManageMapping && (
                <Card className="card-pad">
                  <h3 className="mb-3 text-sm font-semibold text-ink-900">Assign Supervisor</h3>
                  <form
                    className="grid items-end gap-3 sm:grid-cols-3 lg:grid-cols-6"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const fd = new FormData(form);
                      setBusy(true);
                      try {
                        await api.post('/store-org/supervisors', {
                          employeeId: Number(fd.get('employeeId')),
                          locationId: Number(supLocationId),
                          scopeType: supScopeType,
                          floorId: supScopeType === 'floor' || supScopeType === 'section' ? (supFloorId ? Number(supFloorId) : null) : null,
                          departmentId: supScopeType === 'department' || supScopeType === 'section' ? (supDeptId ? Number(supDeptId) : null) : null,
                          sectionId: supScopeType === 'section' ? (supSectionId ? Number(supSectionId) : null) : null,
                          isPrimary: true,
                        });
                        showToast('Supervisor assigned.', 'success');
                        await loadAll();
                      } catch (err) {
                        showToast(errorMessage(err), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Field label="Store" required>
                      <select
                        className="input"
                        value={supLocationId}
                        onChange={(e) => {
                          setSupLocationId(e.target.value);
                          setSupFloorId('');
                          setSupDeptId('');
                          setSupSectionId('');
                        }}
                        required
                      >
                        <option value="" disabled>
                          Select store
                        </option>
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Scope Type" required>
                      <select
                        className="input"
                        value={supScopeType}
                        onChange={(e) => setSupScopeType(e.target.value as 'store' | 'floor' | 'department' | 'section')}
                      >
                        <option value="store">Store</option>
                        <option value="floor">Floor</option>
                        <option value="department">Department</option>
                        <option value="section">Section</option>
                      </select>
                    </Field>

                    {(supScopeType === 'floor' || supScopeType === 'section') && (
                      <Field label="Floor" required={supScopeType === 'floor'}>
                        <select className="input" value={supFloorId} onChange={(e) => setSupFloorId(e.target.value)} required={supScopeType === 'floor'}>
                          <option value="">Select floor</option>
                          {floors
                            .filter((f) => !supLocationId || String(f.locationId) === supLocationId)
                            .map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                        </select>
                      </Field>
                    )}

                    {(supScopeType === 'department' || supScopeType === 'section') && (
                      <Field label="Department" required={supScopeType === 'department'}>
                        <select className="input" value={supDeptId} onChange={(e) => setSupDeptId(e.target.value)} required={supScopeType === 'department'}>
                          <option value="">Select department</option>
                          {departments
                            .filter((d) => !supLocationId || d.locationId === null || String(d.locationId) === supLocationId)
                            .map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                        </select>
                      </Field>
                    )}

                    {supScopeType === 'section' && (
                      <Field label="Section" required>
                        <select className="input" value={supSectionId} onChange={(e) => setSupSectionId(e.target.value)} required>
                          <option value="">Select section</option>
                          {sections
                            .filter((s) => (!supLocationId || String(s.locationId) === supLocationId) && (!supFloorId || String(s.floorId) === supFloorId))
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                        </select>
                      </Field>
                    )}

                    <Field label="Active Employee" required>
                      <select name="employeeId" className="input" required defaultValue="">
                        <option value="" disabled>
                          Select employee
                        </option>
                        {activeEmployees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.fullName} ({emp.employeeCode})
                          </option>
                        ))}
                      </select>
                    </Field>

                    <button type="submit" className="btn-primary" disabled={busy}>
                      Assign Supervisor
                    </button>
                  </form>
                </Card>
              )}

              <Card className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Store</th>
                      <th>Scope</th>
                      <th>Target</th>
                      <th>Role</th>
                      {canManageMapping && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {supervisors.map((s) => (
                      <tr key={s.id}>
                        <td className="font-medium">
                          {s.employeeName} <span className="text-xs text-ink-500">({s.employeeCode})</span>
                        </td>
                        <td>{s.locationName}</td>
                        <td>
                          <Badge tone="brand">{s.scopeType}</Badge>
                        </td>
                        <td>{s.sectionName ?? s.departmentName ?? s.floorName ?? 'Entire Store'}</td>
                        <td>{s.roleName ?? '—'}</td>
                        {canManageMapping && (
                          <td>
                            <button
                              type="button"
                              className="text-xs text-red-600 hover:underline"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  await api.del(`/store-org/supervisors/${s.id}`);
                                  showToast('Supervisor assignment removed.', 'success');
                                  await loadAll();
                                } catch (err) {
                                  showToast(errorMessage(err), 'error');
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              Remove
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {supervisors.length === 0 && <p className="p-4 text-sm text-ink-500">No supervisor assignments found.</p>}
              </Card>
            </div>
          )}

          {/* 7. Employee Department Mapping */}
          {tab === 'mapping' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="search"
                  className="input w-full sm:w-80"
                  placeholder="Search employee name, code, department, section..."
                  value={empSearch}
                  onChange={(e) => setEmpSearch(e.target.value)}
                />
                <span className="text-xs text-ink-500">{filteredEmployees.length} employees</span>
              </div>

              <Card className="overflow-x-auto">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Store</th>
                      <th>Floor</th>
                      <th>Department</th>
                      <th>Section</th>
                      <th>Designation / Role</th>
                      <th>Manager / Supervisor</th>
                      <th>Status</th>
                      {canManageMapping && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEmployees.map((emp) => (
                      <tr key={emp.id}>
                        <td className="font-medium">
                          {emp.fullName}
                          <div className="text-xs text-ink-500">{emp.employeeCode}</div>
                        </td>
                        <td>{emp.locationName ?? '—'}</td>
                        <td>{emp.floorName ?? '—'}</td>
                        <td>{emp.departmentName ?? '—'}</td>
                        <td>{emp.sectionName ?? '—'}</td>
                        <td>
                          <div>{emp.designationTitle ?? '—'}</div>
                          <div className="text-xs text-ink-500">{emp.roleName}</div>
                        </td>
                        <td>
                          <div className="text-xs">Mgr: {emp.managerName ?? '—'}</div>
                          <div className="text-xs text-ink-500">Sup: {emp.supervisorName ?? '—'}</div>
                        </td>
                        <td>
                          <Badge tone={emp.status === 'active' ? 'success' : 'neutral'}>{emp.status}</Badge>
                        </td>
                        {canManageMapping && (
                          <td>
                            <button type="button" className="btn-secondary text-xs" onClick={() => openEditEmployee(emp)}>
                              Map
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredEmployees.length === 0 && <p className="p-4 text-sm text-ink-500">No employees match your filter.</p>}
              </Card>
            </div>
          )}
        </>
      )}

      {/* Employee Mapping Modal */}
      <Modal open={Boolean(editingEmp)} onClose={() => setEditingEmp(null)} title={editingEmp ? `Map ${editingEmp.fullName}` : ''}>
        <form onSubmit={handleSaveEmployeeMapping} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Store Location" required>
              <select
                className="input"
                value={empForm.locationId}
                onChange={(e) => setEmpForm((p) => ({ ...p, locationId: e.target.value, floorId: '', sectionId: '' }))}
                required
              >
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Floor">
              <select
                className="input"
                value={empForm.floorId}
                onChange={(e) => setEmpForm((p) => ({ ...p, floorId: e.target.value, sectionId: '' }))}
              >
                <option value="">Unassigned</option>
                {floors
                  .filter((f) => String(f.locationId) === empForm.locationId)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Department">
              <select
                className="input"
                value={empForm.departmentId}
                onChange={(e) => setEmpForm((p) => ({ ...p, departmentId: e.target.value, sectionId: '' }))}
              >
                <option value="">Unassigned</option>
                {departments
                  .filter((d) => d.locationId === null || String(d.locationId) === empForm.locationId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Section">
              <select
                className="input"
                value={empForm.sectionId}
                onChange={(e) => setEmpForm((p) => ({ ...p, sectionId: e.target.value }))}
              >
                <option value="">Unassigned</option>
                {sections
                  .filter(
                    (s) =>
                      String(s.locationId) === empForm.locationId &&
                      (!empForm.floorId || String(s.floorId) === empForm.floorId) &&
                      (!empForm.departmentId || String(s.departmentId) === empForm.departmentId),
                  )
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Designation">
              <select
                className="input"
                value={empForm.designationId}
                onChange={(e) => setEmpForm((p) => ({ ...p, designationId: e.target.value }))}
              >
                <option value="">Unassigned</option>
                {designations.map((dg) => (
                  <option key={dg.id} value={dg.id}>
                    {dg.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Role" required>
              <select
                className="input"
                value={empForm.roleId}
                onChange={(e) => setEmpForm((p) => ({ ...p, roleId: e.target.value }))}
                required
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Reporting Manager">
              <select
                className="input"
                value={empForm.managerId}
                onChange={(e) => setEmpForm((p) => ({ ...p, managerId: e.target.value }))}
              >
                <option value="">None</option>
                {activeEmployees
                  .filter((a) => a.id !== editingEmp?.id)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.fullName} ({a.employeeCode})
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Assigned Supervisor">
              <select
                className="input"
                value={empForm.assignedSupervisorId}
                onChange={(e) => setEmpForm((p) => ({ ...p, assignedSupervisorId: e.target.value }))}
              >
                <option value="">None</option>
                {activeEmployees
                  .filter((a) => a.id !== editingEmp?.id)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.fullName} ({a.employeeCode})
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Status">
              <select
                className="input"
                value={empForm.status}
                onChange={(e) => setEmpForm((p) => ({ ...p, status: e.target.value as 'active' | 'inactive' }))}
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setEditingEmp(null)}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save Mapping'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Floor Modal */}
      <Modal open={Boolean(editingFloor)} onClose={() => !busy && setEditingFloor(null)} title={`Edit Floor — ${editingFloor?.name ?? ''}`}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editingFloor) return;
            setBusy(true);
            try {
              const moved = floorForm.locationId !== '' && Number(floorForm.locationId) !== editingFloor.locationId;
              const saved = await api.patch<{ copies?: unknown[] }>(`/store-org/floors/${editingFloor.id}`, {
                name: floorForm.name.trim(),
                code: floorForm.code.trim(),
                sortOrder: Number(floorForm.sortOrder || 0),
                supervisorEmployeeId: floorForm.supervisorEmployeeId ? Number(floorForm.supervisorEmployeeId) : null,
                ...(moved ? { locationId: Number(floorForm.locationId) } : {}),
              });
              showToast(!moved ? 'Floor updated.' : saved.copies?.length ? `Floor updated. ${saved.copies.length} other store${saved.copies.length === 1 ? ' keeps' : 's keep'} an own floor with this name.` : 'Floor updated. It now belongs to the chosen store.', 'success');
              setEditingFloor(null);
              await loadAll();
            } catch (err) {
              showToast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Store Location" required
            hint={editingFloor && !editingFloor.locationId ? 'This floor is shared by all stores now. Choose the store it belongs to. Other stores that use it keep an own floor with the same name.' : 'It can move to another store when no people, sections or departments of this store are left on it.'}>
            <select className="input" required={Boolean(editingFloor?.locationId)} value={floorForm.locationId} onChange={(e) => setFloorForm((f) => ({ ...f, locationId: e.target.value, supervisorEmployeeId: activeEmployees.some((p) => String(p.id) === f.supervisorEmployeeId && String(p.locationId) === e.target.value) ? f.supervisorEmployeeId : '' }))}>
              {!editingFloor?.locationId && <option value="">All stores (not chosen yet)</option>}
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <Field label="Floor Name" required>
            <input className="input" value={floorForm.name} onChange={(e) => setFloorForm((f) => ({ ...f, name: e.target.value }))} required minLength={2} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Floor Code" required>
              <input className="input" value={floorForm.code} onChange={(e) => setFloorForm((f) => ({ ...f, code: e.target.value }))} required maxLength={24} />
            </Field>
            <Field label="Sort Order">
              <input type="number" className="input" value={floorForm.sortOrder} onChange={(e) => setFloorForm((f) => ({ ...f, sortOrder: e.target.value }))} min={0} max={999} />
            </Field>
          </div>
          <Field label="Floor Supervisor">
            <select className="input" value={floorForm.supervisorEmployeeId} onChange={(e) => setFloorForm((f) => ({ ...f, supervisorEmployeeId: e.target.value }))}>
              <option value="">None</option>
              {activeEmployees.filter((emp) => !floorForm.locationId || String(emp.locationId) === floorForm.locationId || String(emp.id) === floorForm.supervisorEmployeeId).map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.fullName} ({emp.employeeCode})
                </option>
              ))}
            </select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditingFloor(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </form>
      </Modal>

      {/* Edit Department Modal */}
      <Modal open={Boolean(editingDept)} onClose={() => !busy && setEditingDept(null)} title={`Edit Department — ${editingDept?.name ?? ''}`}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editingDept) return;
            setBusy(true);
            try {
              await api.patch(`/store-org/departments/${editingDept.id}`, {
                name: deptForm.name.trim(),
                code: deptForm.code.trim(),
                locationId: deptForm.locationId ? Number(deptForm.locationId) : null,
                floorId: deptForm.floorId ? Number(deptForm.floorId) : null,
                headEmployeeId: deptForm.headEmployeeId ? Number(deptForm.headEmployeeId) : null,
                description: deptForm.description.trim() || null,
              });
              showToast('Department updated.', 'success');
              setEditingDept(null);
              await loadAll();
            } catch (err) {
              showToast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="Department Name" required>
              <input className="input" value={deptForm.name} onChange={(e) => setDeptForm((f) => ({ ...f, name: e.target.value }))} required minLength={2} />
            </Field>
            <Field label="Department Code" required>
              <input className="input" value={deptForm.code} onChange={(e) => setDeptForm((f) => ({ ...f, code: e.target.value }))} required minLength={2} maxLength={24} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Store Location">
              <select className="input" value={deptForm.locationId} onChange={(e) => setDeptForm((f) => ({ ...f, locationId: e.target.value, floorId: '' }))}>
                <option value="">All / Global</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Floor">
              <select className="input" value={deptForm.floorId} onChange={(e) => setDeptForm((f) => ({ ...f, floorId: e.target.value }))}>
                <option value="">Optional floor</option>
                {floors
                  .filter((fl) => !deptForm.locationId || String(fl.locationId) === deptForm.locationId)
                  .map((fl) => (
                    <option key={fl.id} value={fl.id}>{fl.name}</option>
                  ))}
              </select>
            </Field>
          </div>
          <Field label="Department Head">
            <select className="input" value={deptForm.headEmployeeId} onChange={(e) => setDeptForm((f) => ({ ...f, headEmployeeId: e.target.value }))}>
              <option value="">None</option>
              {activeEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>{emp.fullName} ({emp.employeeCode})</option>
              ))}
            </select>
          </Field>
          <Field label="Description">
            <input className="input" value={deptForm.description} onChange={(e) => setDeptForm((f) => ({ ...f, description: e.target.value }))} maxLength={255} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditingDept(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </form>
      </Modal>

      {/* Edit Section Modal */}
      <Modal open={Boolean(editingSection)} onClose={() => !busy && setEditingSection(null)} title={`Edit Section — ${editingSection?.name ?? ''}`}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editingSection) return;
            setBusy(true);
            try {
              await api.patch(`/store-org/sections/${editingSection.id}`, {
                name: sectionForm.name.trim(),
                code: sectionForm.code.trim(),
                floorId: sectionForm.floorId ? Number(sectionForm.floorId) : undefined,
                departmentId: sectionForm.departmentId ? Number(sectionForm.departmentId) : null,
                supervisorEmployeeId: sectionForm.supervisorEmployeeId ? Number(sectionForm.supervisorEmployeeId) : null,
              });
              showToast('Section updated.', 'success');
              setEditingSection(null);
              await loadAll();
            } catch (err) {
              showToast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="Section Name" required>
              <input className="input" value={sectionForm.name} onChange={(e) => setSectionForm((f) => ({ ...f, name: e.target.value }))} required minLength={2} />
            </Field>
            <Field label="Section Code" required>
              <input className="input" value={sectionForm.code} onChange={(e) => setSectionForm((f) => ({ ...f, code: e.target.value }))} required maxLength={24} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Floor" required>
              <select className="input" value={sectionForm.floorId} onChange={(e) => setSectionForm((f) => ({ ...f, floorId: e.target.value }))} required>
                <option value="" disabled>Select floor</option>
                {floors.map((fl) => (
                  <option key={fl.id} value={fl.id}>{fl.locationName ? `${fl.locationName} - ` : ''}{fl.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Department">
              <select className="input" value={sectionForm.departmentId} onChange={(e) => setSectionForm((f) => ({ ...f, departmentId: e.target.value }))}>
                <option value="">Optional department</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.locationName ? `${d.locationName} - ` : ''}{d.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Section Supervisor">
            <select className="input" value={sectionForm.supervisorEmployeeId} onChange={(e) => setSectionForm((f) => ({ ...f, supervisorEmployeeId: e.target.value }))}>
              <option value="">None</option>
              {activeEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>{emp.fullName} ({emp.employeeCode})</option>
              ))}
            </select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditingSection(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </form>
      </Modal>

      {/* Edit Role Modal */}
      <Modal open={Boolean(editingRole)} onClose={() => !busy && setEditingRole(null)} title={`Edit Role — ${editingRole?.name ?? ''}`}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editingRole) return;
            setBusy(true);
            try {
              await api.patch(`/employees/roles/${editingRole.id}`, {
                name: roleForm.name.trim(),
                slug: roleForm.slug.trim(),
                level: Number(roleForm.level || 30),
                description: roleForm.description.trim() || undefined,
              });
              showToast('Role updated.', 'success');
              setEditingRole(null);
              await loadAll();
            } catch (err) {
              showToast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="Role Name" required>
              <input className="input" value={roleForm.name} onChange={(e) => setRoleForm((f) => ({ ...f, name: e.target.value }))} required minLength={2} />
            </Field>
            <Field label="Role Slug" required>
              <input className="input font-mono" value={roleForm.slug} onChange={(e) => setRoleForm((f) => ({ ...f, slug: e.target.value }))} required minLength={2} />
            </Field>
          </div>
          <Field label="Level (1–99)">
            <input type="number" className="input" value={roleForm.level} onChange={(e) => setRoleForm((f) => ({ ...f, level: e.target.value }))} min={1} max={99} />
          </Field>
          <Field label="Description">
            <input className="input" value={roleForm.description} onChange={(e) => setRoleForm((f) => ({ ...f, description: e.target.value }))} maxLength={255} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditingRole(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !busy && setDeleteTarget(null)}
        title={deleteTarget ? `Delete ${deleteTarget.kind} — ${deleteTarget.name}` : 'Confirm Delete'}
        footer={
          <>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button
              type="button"
              className="btn-danger"
              disabled={busy || (deleteTarget?.kind === 'role' && (deleteTarget?.count ?? 0) > 0 && !moveToRoleId)}
              onClick={async () => {
                if (!deleteTarget) return;
                setBusy(true);
                try {
                  if (deleteTarget.kind === 'role') {
                    const qs = moveToRoleId ? `?moveTo=${moveToRoleId}` : '';
                    await api.del(`/employees/roles/${deleteTarget.id}${qs}`);
                  } else {
                    const endpoint =
                      deleteTarget.kind === 'floor'
                        ? `/store-org/floors/${deleteTarget.id}`
                        : deleteTarget.kind === 'department'
                          ? `/store-org/departments/${deleteTarget.id}`
                          : `/store-org/sections/${deleteTarget.id}`;
                    await api.del(`${endpoint}${forceDelete ? '?force=true' : ''}`);
                  }
                  showToast(`${deleteTarget.name} deleted.`, 'success');
                  setDeleteTarget(null);
                  await loadAll();
                } catch (err) {
                  showToast(errorMessage(err), 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? 'Deleting…' : 'Confirm Delete'}
            </button>
          </>
        }
      >
        {deleteTarget && (
          <div className="space-y-3 text-sm text-ink-700">
            <p>
              Are you sure you want to delete <strong>{deleteTarget.name}</strong>?
            </p>
            {deleteTarget.count > 0 && deleteTarget.kind !== 'role' && (
              <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={forceDelete}
                  onChange={(e) => setForceDelete(e.target.checked)}
                />
                <span>
                  This {deleteTarget.kind} currently has <strong>{deleteTarget.count}</strong> active employee(s). Check this box to unassign them and proceed with deletion.
                </span>
              </label>
            )}
            {deleteTarget.kind === 'role' && deleteTarget.count > 0 && (
              <Field label={`Reassign ${deleteTarget.count} employee(s) to replacement role`} required>
                <select className="input" value={moveToRoleId} onChange={(e) => setMoveToRoleId(e.target.value)} required>
                  <option value="">Select replacement role…</option>
                  {roles
                    .filter((r) => r.id !== deleteTarget.id)
                    .map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                </select>
              </Field>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
