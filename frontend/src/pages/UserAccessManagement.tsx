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
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      const res = await api.get<{ employees: EmployeeAccessSummary[] }>(`/user-access/employees?${params.toString()}`);
      setItems(res.employees);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      <PageHeader
        title="User-Wise Module & ID Card Access"
        description="Configure custom module permissions, Full Project Access, ID Card access, and Store/Floor access per employee."
      />

      <Card className="card-pad">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <input
            className="input max-w-md"
            placeholder="Search by employee name, email, or ID…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <span className="text-xs font-medium text-ink-500">{items.length} employee(s)</span>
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
      </Card>

      <ManageAccessModal
        employeeId={editingId}
        onClose={() => setEditingId(null)}
        onSaved={() => void load()}
      />
    </div>
  );
}
