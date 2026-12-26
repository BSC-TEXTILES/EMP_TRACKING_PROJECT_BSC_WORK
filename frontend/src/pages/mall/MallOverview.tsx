import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { useLocationScope } from '../../contexts/LocationContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Badge, Card, Skeleton } from '../../components/ui';
import { Donut, LineChart } from '../../components/Charts';
import { Icon } from '../../components/icons';

interface OverviewResponse {
  operationalDate: string;
  operationalDateFormatted: string;
  isEmployeeOnly: boolean;
  selectedLocationId: number | null;
  availableLocations?: { id: number; code: string; name: string }[];
  userContext: {
    id: number;
    employeeCode: string;
    fullName: string;
    designation: string;
    locationId: number | null;
    locationName: string;
    locationCode: string;
    floorName: string | null;
    sectionName: string | null;
    roleName: string;
    roleSlug: string;
  };
  cards: {
    activeEmployees: number;
    attendancePresentToday: number;
    attendanceAbsentToday: number;
    attendanceNotMarkedToday: number;
    attendanceHalfDayToday?: number;
    attendanceHolidayToday?: number;
    groomingEmployees?: number;
    groomingCompliantEmployees?: number;
    groomingPendingItems?: number;
    groomingCompliancePercent?: number | null;
    todaySales: number;
    todaySalesBills: number;
    todayStockValue: number;
    lowStockCount: number;
    checklistReportsToday: number;
    checklistCompletionPercent: number;
    totalFloors: number;
    avgComplianceToday: number | null;
  };
  latestInspection: {
    id: number;
    floorName: string;
    shift: string;
    complianceScore: number;
    managerName: string | null;
    submittedAt: string;
  } | null;
  charts?: {
    byLocation: { label: string; value: number }[];
    byDepartment: { label: string; value: number }[];
    attendanceTrend: { label: string; value: number }[];
  };
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

function formatINR(value: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(value);
}

export default function MallOverview() {
  const { has, canAny, user } = useAuth();
  // Section and department heads work with their own unit, not with store sales.
  const seesSales = !(user?.isSectionHead && (user.roleLevel ?? 0) < 40) || canAny('sales.view', 'sales.manage');
  const canAudit = canAny('*', 'audit.conduct', 'audit.verify');
  const { selectedLocationId: locationId, setSelectedLocationId: setLocationId } = useLocationScope();
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const qs = locationId ? `?locationId=${encodeURIComponent(locationId)}` : '';
      const res = await api.get<OverviewResponse>(`/mall/overview${qs}`);
      setData(res);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [locationId]);

  useEffect(() => {
    void load();
  }, [load]);

  useSocketEvent('mall:updated', () => {
    void load();
  });

  useEffect(() => {
    const onRefresh = () => void load();
    window.addEventListener('app:refresh', onRefresh);
    return () => window.removeEventListener('app:refresh', onRefresh);
  }, [load]);

  if (error) {
    return (
      <Card className="card-pad border-red-200 bg-red-50 text-red-700">
        <p className="font-semibold">Unable to load operational overview</p>
        <p className="text-sm mt-1">{error}</p>
      </Card>
    );
  }

  if (!data) {
    return (
      <div className="space-y-5">
        <Skeleton lines={3} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
        </div>
      </div>
    );
  }

  const { userContext: u, cards } = data;
  const isAdminLevel = Boolean(
    user && (user.roleSlug === 'super_admin' || has('*') || (user.roleLevel ?? 0) >= 50),
  );

  const kpiCards = [
    {
      title: 'Active Employees',
      value: String(cards.activeEmployees),
      sub: 'Active staff across permitted scope',
      icon: 'users' as const,
      tone: 'text-brand-700 bg-brand-50',
      to: '/mall/employees',
    },
    {
      title: "Today's Attendance",
      value: `${cards.activeEmployees - cards.attendanceNotMarkedToday} / ${cards.activeEmployees}`,
      sub: 'Employees with attendance recorded today',
      icon: 'clock' as const,
      tone: 'text-brand-700 bg-brand-50',
      to: '/mall/attendance',
    },
    {
      title: 'Present Employees',
      value: String(cards.attendancePresentToday),
      sub: 'Marked present today',
      icon: 'check' as const,
      tone: 'text-emerald-700 bg-emerald-50',
      to: '/mall/attendance',
    },
    {
      title: 'Absent Employees',
      value: String(cards.attendanceAbsentToday),
      sub: 'Marked absent today',
      icon: 'user' as const,
      tone: 'text-red-600 bg-red-50',
      to: '/mall/attendance',
    },
    {
      title: 'Attendance Not Marked',
      value: String(cards.attendanceNotMarkedToday),
      sub: 'Pending attendance entry today',
      icon: 'clock' as const,
      tone: 'text-amber-700 bg-amber-50',
      to: '/mall/attendance',
    },
    {
      title: 'Half Day',
      value: String(cards.attendanceHalfDayToday ?? 0),
      sub: `${cards.attendanceHolidayToday ?? 0} on government holiday today`,
      icon: 'clock' as const,
      tone: 'text-brand-700 bg-brand-50',
      to: '/mall/attendance',
    },
    {
      title: 'Grooming Compliance',
      value: cards.groomingCompliancePercent != null ? `${cards.groomingCompliancePercent}%` : '—',
      sub: `${cards.groomingCompliantEmployees ?? 0}/${cards.groomingEmployees ?? 0} fully compliant · ${cards.groomingPendingItems ?? 0} item(s) pending`,
      icon: 'check' as const,
      tone: 'text-emerald-700 bg-emerald-50',
      to: canAudit ? '/mall/checklist?tab=grooming' : '/mall/grooming',
    },
    ...(seesSales ? [{
      title: "Today's Sales",
      value: formatINR(cards.todaySales),
      sub: `${cards.todaySalesBills} bill(s) recorded today`,
      icon: 'wallet' as const,
      tone: 'text-brand-700 bg-brand-50',
      to: '/mall/sales',
    }] : []),
    {
      title: "Today's Stock Value",
      value: formatINR(cards.todayStockValue),
      sub: cards.lowStockCount > 0 ? `${cards.lowStockCount} item(s) at low stock` : 'All stock levels healthy',
      icon: 'project' as const,
      tone: cards.lowStockCount > 0 ? 'text-amber-700 bg-amber-50' : 'text-brand-700 bg-brand-50',
      to: '/mall/stock',
    },
    ...(canAudit ? [{
      title: 'Checklist Completion',
      value: `${cards.checklistCompletionPercent}%`,
      sub: `${cards.checklistReportsToday} audit(s) submitted today`,
      icon: 'tasks' as const,
      tone: 'text-brand-700 bg-brand-50',
      to: '/mall/checklist',
    },
    {
      title: 'Compliance Score',
      value: cards.avgComplianceToday != null ? `${cards.avgComplianceToday}%` : '—',
      sub: data.latestInspection
        ? `Latest: ${data.latestInspection.floorName} (${data.latestInspection.shift}) · ${data.latestInspection.complianceScore}%`
        : 'No inspections submitted yet',
      icon: 'shield' as const,
      tone: 'text-brand-700 bg-brand-50',
      to: '/mall/audit-issues',
    }] : []),
  ];

  const operationalModules = [
    {
      to: '/mall/employees',
      label: 'Employees',
      desc: 'Employee master, floor mapping & profiles',
      icon: 'users' as const,
      visible: isAdminLevel || canAny('employees.view.team', 'employees.view.all', 'employees.manage'),
    },
    {
      to: '/mall/attendance',
      label: 'Attendance',
      desc: 'Daily attendance register & shift logs',
      icon: 'clock' as const,
      visible: true,
    },
    {
      to: '/mall/checklist',
      label: 'Store Audit (SOP)',
      desc: 'Morning & Night Floor SOP audit',
      icon: 'tasks' as const,
      visible: canAudit,
    },
    {
      to: '/mall/stock',
      label: 'Stock',
      desc: 'Inventory valuation & low-stock alerts',
      icon: 'project' as const,
      visible: isAdminLevel || canAny('stock.view', 'stock.manage', 'admin.dashboard'),
    },
    {
      to: '/mall/sales',
      label: 'Sales',
      desc: 'Daily bills & store sales summary',
      icon: 'wallet' as const,
      visible: seesSales && (isAdminLevel || canAny('sales.view', 'sales.manage', 'admin.dashboard')),
    },
    {
      to: '/mall/reports',
      label: 'Reports',
      desc: 'CSV, Excel & PDF operational exports',
      icon: 'report' as const,
      visible: isAdminLevel || canAny('mall.reports.view', 'reports.view.all', 'admin.dashboard'),
    },
  ].filter((m) => m.visible);

  return (
    <div className="touch w-full space-y-5">
      {/* Welcome & Operational Context Header */}
      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-ink-500">
              BSC Textiles · Mall Operations
            </p>
            <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-ink-900">
              {getGreeting()}, {u.fullName}
            </h1>
            <p className="mt-0.5 text-xs text-ink-500">
              {u.designation} · {u.locationName} ({u.locationCode})
              {u.floorName ? ` · ${u.floorName}` : ''} · {u.roleName}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {(data.availableLocations?.length ?? 0) > 1 && (
              <select
                aria-label="Filter dashboard by store location"
                className="input h-9 w-auto py-0 text-xs font-medium"
                value={locationId}
                onChange={(e) => setLocationId(e.target.value)}
              >
                <option value="">All Permitted Stores</option>
                {data.availableLocations?.map((loc) => (
                  <option key={loc.id} value={loc.id}>{loc.code} · {loc.name}</option>
                ))}
              </select>
            )}
            <div className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-1.5">
              <p className="text-[11px] font-medium text-ink-500">Operational Date</p>
              <p className="text-sm font-semibold tabular-nums text-ink-900">{data.operationalDateFormatted}</p>
            </div>
            <div className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-1.5">
              <p className="text-[11px] font-medium text-ink-500">Role</p>
              <p className="text-sm font-semibold text-brand-700">{u.roleName}</p>
            </div>
          </div>
        </div>
      </Card>

      {/* 9 Live KPI Cards (clickable drill-down) */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {kpiCards.map((card) => (
          <Link key={card.title} to={card.to} className="group block">
            <Card className="p-4 transition-all group-hover:border-brand-600 group-hover:shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-ink-500">{card.title}</span>
                  <p className="mt-1.5 text-2xl font-semibold tabular-nums text-ink-900">{card.value}</p>
                  <p className="mt-1 truncate text-xs text-ink-500">{card.sub}</p>
                </div>
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${card.tone}`}>
                  <Icon name={card.icon} size={17} />
                </div>
              </div>
            </Card>
          </Link>
        ))}
      </div>

      {/* Live Workforce & Store Analytics Charts */}
      {data.charts && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-ink-900">7-Day Attendance Trend</h2>
                <p className="text-xs text-ink-500">Present staff count per day</p>
              </div>
              <Badge tone="brand">Live</Badge>
            </div>
            <LineChart
              data={data.charts.attendanceTrend}
              height={168}
              stroke="#176B4A"
              fill="rgba(23,107,74,0.12)"
              emptyLabel="No attendance trend recorded"
            />
          </Card>

          <Card className="p-4 sm:p-5">
            <div className="mb-3">
              <h2 className="text-sm font-semibold text-ink-900">Employees by Store</h2>
              <p className="text-xs text-ink-500">Active headcount distribution</p>
            </div>
            <Donut
              segments={data.charts.byLocation.map((seg, i) => ({
                ...seg,
                color: ['#176B4A', '#25835C', '#D98B20', '#4CA17C', '#68756F'][i % 5],
              }))}
              centerValue={String(cards.activeEmployees)}
              centerLabel="Active Staff"
            />
          </Card>

          <Card className="p-4 sm:p-5">
            <div className="mb-3">
              <h2 className="text-sm font-semibold text-ink-900">Employees by Department</h2>
              <p className="text-xs text-ink-500">Top active departments</p>
            </div>
            <Donut
              segments={data.charts.byDepartment.map((seg, i) => ({
                ...seg,
                color: ['#103D2D', '#176B4A', '#25835C', '#4CA17C', '#D98B20', '#83C2A6'][i % 6],
              }))}
              centerValue={String(cards.activeEmployees)}
              centerLabel="Departments"
            />
          </Card>
        </div>
      )}

      {/* Operational Modules */}
      <Card className="p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink-900">Operational Modules</h2>
            <p className="text-xs text-ink-500">Direct access to active store workflows</p>
          </div>
          {canAudit && (
            <span className="text-xs tabular-nums text-ink-500">
              {cards.checklistReportsToday} audit(s) today
              {cards.avgComplianceToday != null ? ` · Avg ${cards.avgComplianceToday}%` : ''}
            </span>
          )}
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {operationalModules.map((action) => (
            <Link
              key={action.to}
              to={action.to}
              className="group flex min-w-0 items-center gap-3 rounded-xl border border-ink-200 bg-surface px-3.5 py-3 transition hover:border-brand-600 hover:bg-ink-50"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 group-hover:bg-brand-700 group-hover:text-white">
                <Icon name={action.icon} size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium text-ink-900">{action.label}</p>
                  <Badge tone="success">Active</Badge>
                </div>
                <p className="truncate text-xs text-ink-500">{action.desc}</p>
              </div>
              <Icon name="chevronRight" size={15} className="text-ink-400 group-hover:text-brand-700" />
            </Link>
          ))}
        </div>
      </Card>
    </div>
  );
}
