import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { Avatar, Badge, Card, EmptyState, Modal, PageHeader, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import ManageAccessModal from '../../components/ManageAccessModal';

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
  roleName: string;
}

interface StructureData {
  floors: { id: number; name: string; code: string }[];
  sections: { id: number; name: string; code: string; floorId: number | null }[];
  designations: { id: number; title: string }[];
  locations: { id: number; code: string; name: string }[];
}

export default function MallEmployees() {
  const [items, setItems] = useState<EmployeeRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [structure, setStructure] = useState<StructureData | null>(null);

  const [search, setSearch] = useState('');
  const [floorId, setFloorId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [status, setStatus] = useState('');
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);

  const [selected, setSelected] = useState<EmployeeRow | null>(null);
  const [manageAccessId, setManageAccessId] = useState<number | null>(null);

  useEffect(() => {
    api.get<StructureData>('/mall/structure').then(setStructure).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: '25' });
      if (search.trim()) params.set('search', search.trim());
      if (floorId) params.set('floorId', floorId);
      if (sectionId) params.set('sectionId', sectionId);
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
  }, [search, floorId, sectionId, designationId, status, locationId, page]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(timer);
  }, [load]);

  const clearFilters = () => {
    setSearch('');
    setFloorId('');
    setSectionId('');
    setDesignationId('');
    setStatus('');
    setLocationId('');
    setPage(1);
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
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
            <select className="input" value={floorId} onChange={(e) => { setFloorId(e.target.value); setPage(1); }}>
              <option value="">All Floors</option>
              {structure?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Section</label>
            <select className="input" value={sectionId} onChange={(e) => { setSectionId(e.target.value); setPage(1); }}>
              <option value="">All Sections</option>
              {structure?.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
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
          <div className="flex items-center gap-3">
            {structure && structure.locations.length > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-ink-600">Location:</span>
                <select className="input h-8 w-auto py-0 text-xs" value={locationId} onChange={(e) => { setLocationId(e.target.value); setPage(1); }}>
                  <option value="">All Permitted Locations</option>
                  {structure.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                </select>
              </div>
            )}
            <span className="text-xs text-ink-500">{total} employee(s) found</span>
          </div>
          <button type="button" className="btn-secondary btn-sm" onClick={clearFilters}>
            Clear Filters
          </button>
        </div>
      </Card>

      {/* Master Table */}
      <Card>
        {error ? (
          <p role="alert" className="p-5 text-sm text-red-600">{error}</p>
        ) : loading ? (
          <div className="p-5"><Skeleton lines={6} /></div>
        ) : items.length === 0 ? (
          <EmptyState title="No matching employees" description="Try adjusting your search or filter criteria." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Employee ID</th>
                  <th>Name</th>
                  <th>Phone</th>
                  <th>Floor</th>
                  <th>Section</th>
                  <th>Designation</th>
                  <th>Status</th>
                  <th className="text-right">Access</th>
                </tr>
              </thead>
              <tbody>
                {items.map((emp) => (
                  <tr key={emp.id} className="cursor-pointer" onClick={() => setSelected(emp)}>
                    <td className="font-mono font-semibold text-brand-800">{emp.employeeCode}</td>
                    <td>
                      <div className="flex items-center gap-2.5">
                        <Avatar name={emp.fullName} src={emp.photoUrl} size={32} />
                        <div>
                          <p className="font-semibold text-ink-900">{emp.fullName}</p>
                          <p className="text-xs text-ink-500">{emp.locationCode ?? '—'}</p>
                        </div>
                      </div>
                    </td>
                    <td>{emp.mobile || '—'}</td>
                    <td>{emp.floorName ?? 'Unassigned'}</td>
                    <td>{emp.sectionName ?? emp.departmentName ?? 'General'}</td>
                    <td>{emp.designationTitle ?? 'Staff'}</td>
                    <td>
                      <Badge tone={emp.status === 'active' ? 'success' : 'neutral'}>
                        {emp.status === 'active' ? 'Active' : emp.status}
                      </Badge>
                    </td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => setManageAccessId(emp.id)}
                      >
                        Manage Access
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {total > 25 && (
          <div className="flex items-center justify-between border-t border-ink-100 px-4 py-3 text-xs text-ink-600">
            <span>Page {page} of {Math.ceil(total / 25)}</span>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <button type="button" className="btn-secondary btn-sm" disabled={page * 25 >= total} onClick={() => setPage((p) => p + 1)}>Next</button>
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
                <p className="text-sm text-ink-600">{selected.designationTitle ?? 'Staff'} · {selected.roleName}</p>
                <Badge tone={selected.status === 'active' ? 'success' : 'neutral'} className="mt-1">
                  {selected.status}
                </Badge>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-xs text-ink-500">Employee ID</dt><dd className="font-mono font-semibold">{selected.employeeCode}</dd></div>
              <div><dt className="text-xs text-ink-500">Phone</dt><dd className="font-medium">{selected.mobile || '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Location</dt><dd className="font-medium">{selected.locationName ? `${selected.locationName} (${selected.locationCode})` : '—'}</dd></div>
              <div><dt className="text-xs text-ink-500">Floor</dt><dd className="font-medium">{selected.floorName ?? 'Unassigned'}</dd></div>
              <div><dt className="text-xs text-ink-500">Section / Department</dt><dd className="font-medium">{selected.sectionName ?? selected.departmentName ?? 'General'}</dd></div>
              <div><dt className="text-xs text-ink-500">Joining Date</dt><dd className="font-medium">{selected.joiningDate ? formatDate(selected.joiningDate) : '—'}</dd></div>
            </dl>
          </div>
        )}
      </Modal>

      <ManageAccessModal
        employeeId={manageAccessId}
        onClose={() => setManageAccessId(null)}
        onSaved={() => void load()}
      />
    </div>
  );
}
