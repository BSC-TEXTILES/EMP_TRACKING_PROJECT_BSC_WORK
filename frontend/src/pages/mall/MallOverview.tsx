import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Card, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';

interface OverviewResponse {
  operationalDate: string;
  operationalDateFormatted: string;
  isEmployeeOnly: boolean;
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
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.get<OverviewResponse>('/mall/overview');
      setData(res);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useSocketEvent('mall:updated', () => {
    void load();
  });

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
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
          <Card className="card-pad"><Skeleton lines={3} /></Card>
        </div>
      </div>
    );
  }

  const { userContext: u, cards } = data;

  const quickActions = [
    { to: '/mall/employees', label: 'Employees', desc: 'Employee master & profiles', icon: 'users' as const },
    { to: '/mall/attendance', label: 'Attendance', desc: 'Daily attendance register', icon: 'clock' as const },
    { to: '/mall/checklist', label: 'Daily Checklist', desc: 'Morning & Night Floor SOP', icon: 'tasks' as const },
    { to: '/mall/stock', label: 'Stock', desc: 'Inventory & stock valuation', icon: 'project' as const },
    { to: '/mall/sales', label: 'Sales', desc: 'Daily bills & sales summary', icon: 'wallet' as const },
    { to: '/mall/reports', label: 'Reports', desc: 'CSV, Excel & PDF exports', icon: 'report' as const },
  ];

  return (
    <div className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-200 bg-white px-5 py-4">
        <div>
          <p className="text-xs font-medium text-ink-500">
            BSC Textiles · Mall Operations
          </p>
          <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-brand-900">
            {getGreeting()}, {u.fullName}
          </h1>
          <p className="mt-0.5 text-xs text-ink-500">
            {u.designation} · {u.locationName} ({u.locationCode})
            {u.floorName ? ` · ${u.floorName}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-right">
          <div className="rounded-lg border border-ink-200 bg-ink-50/70 px-3 py-1.5">
            <p className="text-[11px] font-medium text-ink-500">Operational date</p>
            <p className="text-sm font-semibold tabular-nums text-brand-900">{data.operationalDateFormatted}</p>
          </div>
          <div className="rounded-lg border border-ink-200 bg-ink-50/70 px-3 py-1.5">
            <p className="text-[11px] font-medium text-ink-500">Role</p>
            <p className="text-sm font-semibold text-brand-900">{u.roleName}</p>
          </div>
        </div>
      </div>

      {/* 9 Live KPI Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Active employees</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-brand-900">{cards.activeEmployees}</p>
          <p className="mt-1 text-xs text-ink-400">Active staff across permitted scope</p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Today&apos;s attendance</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-brand-900">
            {cards.attendancePresentToday + cards.attendanceAbsentToday}
            <span className="ml-1.5 text-xs font-normal text-ink-400">/ {cards.activeEmployees} marked</span>
          </p>
          <p className="mt-1 text-xs text-ink-400">Present + Absent recorded today</p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Present employees</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-emerald-700">{cards.attendancePresentToday}</p>
          <p className="mt-1 text-xs text-ink-400">Marked present today</p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Absent employees</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-red-600">{cards.attendanceAbsentToday}</p>
          <p className="mt-1 text-xs text-ink-400">Marked absent today</p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Not marked</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-amber-700">{cards.attendanceNotMarkedToday}</p>
          <p className="mt-1 text-xs text-ink-400">Pending attendance entry today</p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Today&apos;s sales</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-brand-900">{formatINR(cards.todaySales)}</p>
          <p className="mt-1 text-xs text-ink-400">{cards.todaySalesBills} bill(s) recorded today</p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Today&apos;s stock value</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-brand-900">{formatINR(cards.todayStockValue)}</p>
          <p className="mt-1 text-xs text-ink-400">
            {cards.lowStockCount > 0 ? (
              <span className="font-medium text-amber-700">{cards.lowStockCount} item(s) at low stock</span>
            ) : (
              'All stock levels healthy'
            )}
          </p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Checklist completion</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-brand-900">{cards.checklistCompletionPercent}%</p>
          <p className="mt-1 text-xs text-ink-400">{cards.checklistReportsToday} audit(s) submitted today</p>
        </Card>

        <Card className="p-4">
          <span className="text-xs font-medium text-ink-500">Compliance score</span>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-brand-900">
            {cards.avgComplianceToday != null ? `${cards.avgComplianceToday}%` : '—'}
          </p>
          <p className="mt-1 text-xs text-ink-400">
            {data.latestInspection
              ? `Latest: ${data.latestInspection.floorName} (${data.latestInspection.shift}) · ${data.latestInspection.complianceScore}%`
              : 'No inspections submitted yet'}
          </p>
        </Card>
      </div>

      {/* Quick Actions */}
      <Card className="p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-brand-900">Operational Modules</h2>
            <p className="text-xs text-ink-500">Direct access to active mall workflows</p>
          </div>
          <span className="text-xs tabular-nums text-ink-500">
            {cards.checklistReportsToday} audit(s) today
            {cards.avgComplianceToday != null ? ` · Avg ${cards.avgComplianceToday}%` : ''}
          </span>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {quickActions.map((action) => (
            <Link
              key={action.to}
              to={action.to}
              className="group flex items-center gap-3 rounded-lg border border-ink-200 bg-white px-3.5 py-3 transition hover:border-brand-600 hover:bg-ink-50/60"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-brand-800 group-hover:bg-brand-700 group-hover:text-white">
                <Icon name={action.icon} size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-brand-900">{action.label}</p>
                <p className="truncate text-xs text-ink-500">{action.desc}</p>
              </div>
              <Icon name="chevronRight" size={15} />
            </Link>
          ))}
        </div>
      </Card>
    </div>
  );
}
