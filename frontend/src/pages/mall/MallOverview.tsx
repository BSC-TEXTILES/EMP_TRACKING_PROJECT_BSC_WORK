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
    <div className="mx-auto max-w-[1400px] space-y-6">
      {/* Welcome Banner */}
      <div className="rounded-xl border border-brand-200 bg-gradient-to-r from-[#14452f] to-[#1b5e3f] p-6 text-white shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#d9b64e]">
              BSC Textiles · Mall Operations Control
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">
              {getGreeting()}, {u.fullName}
            </h1>
            <p className="mt-1 text-sm text-emerald-100/90">
              {u.designation} · {u.locationName} ({u.locationCode})
              {u.floorName ? ` · ${u.floorName}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="rounded-lg bg-white/10 px-3.5 py-2 text-right backdrop-blur">
              <p className="text-[11px] uppercase tracking-wider text-emerald-200">Operational Date</p>
              <p className="text-sm font-bold text-white">{data.operationalDateFormatted}</p>
            </div>
            <div className="rounded-lg border border-[#d9b64e]/40 bg-[#d9b64e]/15 px-3.5 py-2 text-right">
              <p className="text-[11px] uppercase tracking-wider text-[#f3d98b]">Current Role</p>
              <p className="text-sm font-bold text-white">{u.roleName}</p>
            </div>
          </div>
        </div>
      </div>

      {/* 9 Live KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card className="card-pad border-l-4 border-l-brand-700">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Total Active Employees</span>
            <span className="rounded-lg bg-brand-50 p-2 text-brand-700"><Icon name="users" size={18} /></span>
          </div>
          <p className="mt-2 text-3xl font-bold text-brand-900">{cards.activeEmployees}</p>
          <p className="mt-1 text-xs text-ink-500">Active staff across permitted scope</p>
        </Card>

        <Card className="card-pad border-l-4 border-l-emerald-600">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Today&apos;s Attendance</span>
            <span className="rounded-lg bg-emerald-50 p-2 text-emerald-700"><Icon name="clock" size={18} /></span>
          </div>
          <p className="mt-2 text-3xl font-bold text-brand-900">
            {cards.attendancePresentToday + cards.attendanceAbsentToday}
            <span className="ml-1.5 text-sm font-normal text-ink-500">/ {cards.activeEmployees} Marked</span>
          </p>
          <p className="mt-1 text-xs text-ink-500">Present + Absent recorded today</p>
        </Card>

        <Card className="card-pad border-l-4 border-l-emerald-500">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Present Employees</span>
          <p className="mt-2 text-3xl font-bold text-emerald-700">{cards.attendancePresentToday}</p>
          <p className="mt-1 text-xs text-ink-500">Marked Present today</p>
        </Card>

        <Card className="card-pad border-l-4 border-l-red-500">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Absent Employees</span>
          <p className="mt-2 text-3xl font-bold text-red-600">{cards.attendanceAbsentToday}</p>
          <p className="mt-1 text-xs text-ink-500">Marked Absent today</p>
        </Card>

        <Card className="card-pad border-l-4 border-l-amber-500">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Not Marked Employees</span>
          <p className="mt-2 text-3xl font-bold text-amber-700">{cards.attendanceNotMarkedToday}</p>
          <p className="mt-1 text-xs text-ink-500">Pending attendance entry today</p>
        </Card>

        <Card className="card-pad border-l-4 border-l-[#c9a227]">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Today&apos;s Sales</span>
            <span className="rounded-lg bg-amber-50 p-2 text-amber-700"><Icon name="wallet" size={18} /></span>
          </div>
          <p className="mt-2 text-3xl font-bold text-brand-900">{formatINR(cards.todaySales)}</p>
          <p className="mt-1 text-xs text-ink-500">{cards.todaySalesBills} bill(s) recorded today</p>
        </Card>

        <Card className="card-pad border-l-4 border-l-brand-500">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Today&apos;s Stock Value</span>
            <span className="rounded-lg bg-brand-50 p-2 text-brand-700"><Icon name="project" size={18} /></span>
          </div>
          <p className="mt-2 text-3xl font-bold text-brand-900">{formatINR(cards.todayStockValue)}</p>
          <p className="mt-1 text-xs text-ink-500">
            {cards.lowStockCount > 0 ? (
              <span className="font-semibold text-amber-700">{cards.lowStockCount} item(s) at low stock</span>
            ) : (
              'All stock levels healthy'
            )}
          </p>
        </Card>

        <Card className="card-pad border-l-4 border-l-teal-600">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Checklist Completion</span>
          <p className="mt-2 text-3xl font-bold text-brand-900">{cards.checklistCompletionPercent}%</p>
          <p className="mt-1 text-xs text-ink-500">{cards.checklistReportsToday} audit(s) submitted today</p>
        </Card>

        <Card className="card-pad border-l-4 border-l-[#c9a227]">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">Compliance Score</span>
          <p className="mt-2 text-3xl font-bold text-brand-900">
            {cards.avgComplianceToday != null ? `${cards.avgComplianceToday}%` : '—'}
          </p>
          <p className="mt-1 text-xs text-ink-500">
            {data.latestInspection
              ? `Latest: ${data.latestInspection.floorName} (${data.latestInspection.shift}) · ${data.latestInspection.complianceScore}%`
              : 'No inspections submitted yet'}
          </p>
        </Card>
      </div>

      {/* Quick Actions */}
      <Card className="card-pad">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-brand-900">Quick Actions</h2>
            <p className="text-xs text-ink-500">Jump directly to any operational module</p>
          </div>
          <span className="rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-800">
            {cards.checklistReportsToday} Floor Audit(s) Submitted Today
            {cards.avgComplianceToday != null ? ` · Avg ${cards.avgComplianceToday}%` : ''}
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {quickActions.map((action) => (
            <Link
              key={action.to}
              to={action.to}
              className="group flex items-center gap-3.5 rounded-lg border border-ink-200 bg-ink-50/50 p-4 transition hover:border-brand-600 hover:bg-brand-50/60"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-700 text-white group-hover:bg-brand-800">
                <Icon name={action.icon} size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-brand-900">{action.label}</p>
                <p className="truncate text-xs text-ink-500">{action.desc}</p>
              </div>
              <Icon name="chevronRight" size={16} />
            </Link>
          ))}
        </div>
      </Card>
    </div>
  );
}
