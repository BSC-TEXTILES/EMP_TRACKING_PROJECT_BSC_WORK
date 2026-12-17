import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { Avatar, Badge, Card, PageHeader, Skeleton } from '../../components/ui';

interface MyOverview {
  operationalDateFormatted: string;
  userContext: {
    id: number;
    employeeCode: string;
    fullName: string;
    designation: string;
    locationName: string;
    locationCode: string;
    floorName: string | null;
    sectionName: string | null;
    roleName: string;
  };
}

interface EmployeeDetail {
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
  locationName: string | null;
  locationCode: string | null;
}

export function MyEmployeeDetails() {
  const { user } = useAuth();
  const [overview, setOverview] = useState<MyOverview | null>(null);
  const [detail, setDetail] = useState<EmployeeDetail | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user) return;
    Promise.all([
      api.get<MyOverview>('/mall/overview'),
      api.get<{ employee: EmployeeDetail }>(`/employees/${user.id}`),
    ])
      .then(([ov, det]) => {
        setOverview(ov);
        setDetail(det.employee);
      })
      .catch((err) => setError(errorMessage(err)));
  }, [user]);

  if (error) return <Card className="card-pad text-sm text-red-600">{error}</Card>;
  if (!overview || !detail) return <Card className="card-pad"><Skeleton lines={6} /></Card>;

  const ctx = overview.userContext;

  return (
    <div className="mx-auto max-w-[1000px] space-y-5">
      <PageHeader
        title="My Employee Details"
        description={`Personal employee profile · Operational Date: ${overview.operationalDateFormatted}`}
      />
      <Card className="card-pad space-y-5">
        <div className="flex flex-wrap items-center gap-4 border-b border-ink-100 pb-4">
          <Avatar name={detail.fullName} src={detail.photoUrl} size={64} />
          <div>
            <h2 className="text-xl font-bold text-brand-900">{detail.fullName}</h2>
            <p className="text-sm text-ink-600">{detail.designationTitle ?? ctx.designation} · {ctx.roleName}</p>
            <Badge tone={detail.status === 'active' ? 'success' : 'neutral'} className="mt-1">
              {detail.status === 'active' ? 'Active' : detail.status}
            </Badge>
          </div>
        </div>

        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 text-sm">
          <div><dt className="text-xs text-ink-500">Employee ID</dt><dd className="font-mono font-semibold text-brand-800">{detail.employeeCode}</dd></div>
          <div><dt className="text-xs text-ink-500">Phone Number</dt><dd className="font-medium">{detail.mobile || '—'}</dd></div>
          <div><dt className="text-xs text-ink-500">Email</dt><dd className="font-medium">{detail.email || '—'}</dd></div>
          <div><dt className="text-xs text-ink-500">Assigned Location</dt><dd className="font-medium">{ctx.locationName} ({ctx.locationCode})</dd></div>
          <div><dt className="text-xs text-ink-500">Assigned Floor</dt><dd className="font-medium">{ctx.floorName ?? 'Unassigned'}</dd></div>
          <div><dt className="text-xs text-ink-500">Assigned Section</dt><dd className="font-medium">{ctx.sectionName ?? detail.departmentName ?? 'General'}</dd></div>
          <div><dt className="text-xs text-ink-500">Joining Date</dt><dd className="font-medium">{detail.joiningDate ? formatDate(detail.joiningDate) : '—'}</dd></div>
        </dl>
      </Card>
    </div>
  );
}
