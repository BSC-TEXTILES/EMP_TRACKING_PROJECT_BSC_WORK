import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { Badge, Card, EmptyState, PageHeader, Skeleton } from '../components/ui';
import ManageAccessModal from '../components/ManageAccessModal';

interface EmployeeAccessSummary {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string;
  status: string;
  roleName: string;
  roleSlug: string;
  designationTitle: string;
  locationCode: string | null;
  locationName: string | null;
  permissionMode: 'role_default' | 'custom' | 'full_access';
  fullProjectAccess: boolean;
  idCardMode: string;
  assignedModuleCount: number;
}

export default function UserAccessManagement() {
  const [items, setItems] = useState<EmployeeAccessSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'name_asc' | 'name_desc' | 'code_asc' | 'code_desc' | 'role_asc' | 'status'>('code_asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        sortBy,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (search.trim()) params.set('search', search.trim());
      const res = await api.get<{ employees: EmployeeAccessSummary[]; total?: number }>(`/user-access/employees?${params.toString()}`);
      setItems(res.employees);
      setTotal(res.total ?? res.employees.length);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [search, sortBy, page, pageSize]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title="User-Wise Module & ID Card Access"
        description="Configure custom module permissions, Full Project Access, and ID Card access per employee."
      />

      <Card className="card-pad">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <input
            className="input max-w-md"
            placeholder="Search by employee name, email, or ID…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Sort employees"
              className="input h-9 w-auto py-0 text-xs"
              value={sortBy}
              onChange={(e) => { setSortBy(e.target.value as typeof sortBy); setPage(1); }}
            >
              <option value="code_asc">Sort: Employee ID (Low–High)</option>
              <option value="code_desc">Sort: Employee ID (High–Low)</option>
              <option value="name_asc">Sort: Name (A–Z)</option>
              <option value="name_desc">Sort: Name (Z–A)</option>
              <option value="role_asc">Sort: Role</option>
              <option value="status">Sort: Access Status</option>
            </select>
            <select
              aria-label="Show employees per page"
              className="input h-9 w-auto py-0 text-xs"
              value={pageSize}
              onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
            >
              <option value={25}>Show: 25</option>
              <option value={50}>Show: 50</option>
              <option value={100}>Show: 100</option>
              <option value={200}>Show: 200</option>
              <option value={500}>Show: 500</option>
            </select>
            <span className="text-xs font-medium text-ink-500">{total} employee(s)</span>
          </div>
        </div>
      </Card>

      <Card>
        {error ? (
          <p role="alert" className="p-5 text-sm text-red-600">{error}</p>
        ) : loading ? (
          <div className="p-5"><Skeleton lines={6} /></div>
        ) : items.length === 0 ? (
          <EmptyState title="No employees found" description="Try another search query." />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Employee ID</th>
                  <th>Designation &amp; Role</th>
                  <th>Store / Location</th>
                  <th>Access Status</th>
                  <th className="text-right">Modules</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((emp) => (
                  <tr key={emp.id}>
                    <td>
                      <p className="font-semibold text-ink-900">{emp.fullName}</p>
                      <p className="text-xs text-ink-500">{emp.email}</p>
                    </td>
                    <td className="font-mono font-semibold text-brand-800">{emp.employeeCode}</td>
                    <td>
                      <p className="text-sm font-medium text-ink-800">{emp.designationTitle}</p>
                      <p className="text-xs text-ink-500">{emp.roleName}</p>
                    </td>
                    <td>{emp.locationName ? `${emp.locationName} (${emp.locationCode})` : '—'}</td>
                    <td>
                      {emp.fullProjectAccess ? (
                        <Badge tone="warning">Full Project Access</Badge>
                      ) : emp.permissionMode === 'custom' ? (
                        <Badge tone="success">Custom Permissions</Badge>
                      ) : (
                        <Badge tone="neutral">Role Default</Badge>
                      )}
                    </td>
                    <td className="text-right font-semibold">{emp.assignedModuleCount}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        onClick={() => setEditingId(emp.id)}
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
        {total > pageSize && (
          <div className="flex items-center justify-between border-t border-ink-100 px-4 py-3 text-xs text-ink-600">
            <span>Page {page} of {Math.ceil(total / pageSize)} ({total} total)</span>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <button type="button" className="btn-secondary btn-sm" disabled={page * pageSize >= total} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          </div>
        )}
      </Card>

      <ManageAccessModal
        employeeId={editingId}
        onClose={() => setEditingId(null)}
        onSaved={() => void load()}
      />
    </div>
  );
}
