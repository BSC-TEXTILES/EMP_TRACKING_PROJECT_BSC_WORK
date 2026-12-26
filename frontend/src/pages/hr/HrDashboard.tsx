import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { useDocumentTitle } from '../../lib/hooks';
import { Avatar, Badge, Card, EmptyState, PageHeader, Skeleton, StatCard } from '../../components/ui';
import { Icon } from '../../components/icons';
import { formatDate } from '../../lib/format';

interface HrDashboardData {
  totalEmployees: number;
  activeEmployees: number;
  inactiveEmployees: number;
  presentToday: number;
  absentToday: number;
  onLeaveToday: number;
  newJoiningsThisMonth: number;
  pendingHrTasks: number;
  pendingLeaveApprovals: number;
  pendingDocumentVerifications: number;
  departmentCounts: Array<{ id: number; name: string; count: number }>;
  locationCounts: Array<{ id: number; code: string; name: string; count: number }>;
  recentJoinings: Array<{
    id: number;
    employeeCode: string;
    fullName: string;
    departmentName: string | null;
    designationTitle: string | null;
    locationCode: string | null;
    joiningDate: string | null;
  }>;
  recentLeaves: Array<{
    id: number;
    employeeId: number;
    employeeCode: string;
    fullName: string;
    leaveType: string;
    startDate: string;
    endDate: string;
    days: number;
    status: string;
  }>;
  travelSummary?: {
    today: {
      totalTickets: number;
      busTickets: number;
      trainTickets: number;
      cancelledTickets?: number;
      totalBookings: number;
      pendingBookings: number;
      confirmedBookings: number;
      cancelledBookings: number;
    };
    thisWeek: {
      totalTickets: number;
      busTickets: number;
      trainTickets: number;
      cancelledTickets?: number;
      totalBookings: number;
    };
    thisMonth: {
      totalTickets: number;
      busTickets: number;
      trainTickets: number;
      cancelledTickets?: number;
      totalBookings: number;
      totalAmount: number;
    };
    overall?: {
      totalTickets: number;
      busTickets: number;
      trainTickets: number;
      cancelledTickets?: number;
      totalEntries: number;
    };
    byStatus: {
      requested: number;
      pending: number;
      confirmed: number;
      cancelled: number;
      rejected: number;
      completed: number;
    };
    byStore: Array<{
      locationId: number;
      code: string;
      name: string;
      todayTickets: number;
      todayBus: number;
      todayTrain: number;
      monthTickets: number;
      activeBookings: number;
    }>;
  };
}

export default function HrDashboard() {
  useDocumentTitle('HR Dashboard');
  const { user } = useAuth();
  const [data, setData] = useState<HrDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [locationId, setLocationId] = useState<string>('');
  const [locations, setLocations] = useState<Array<{ id: number; code: string; name: string }>>([]);

  const loadData = async (loc?: string) => {
    setLoading(true);
    setError('');
    try {
      const q = loc ? `?locationId=${loc}` : '';
      const res = await api.get<HrDashboardData>(`/hr/dashboard${q}`);
      setData(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Load allowed locations
    api.get<{ locations: Array<{ id: number; code: string; name: string }> }>('/employees/allowed-locations')
      .then((res) => {
        if (res?.locations) setLocations(res.locations);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void loadData(locationId);
  }, [locationId]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <PageHeader
            title="HR Operations & Employee Management"
            description="Live overview of workforce metrics, daily attendance, onboarding, pending leave requests, and store locations."
          />
        </div>
        <div className="flex items-center gap-3">
          <label className="text-sm font-medium text-ink-700 whitespace-nowrap">Filter Location:</label>
          <select
            className="input max-w-xs"
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
          >
            <option value="">All BSC Textiles Stores</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.code} – {loc.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-secondary flex items-center gap-1.5"
            onClick={() => void loadData(locationId)}
            title="Refresh statistics"
          >
            <Icon name="refresh" className="h-4 w-4" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <Card key={i} className="p-4">
                <Skeleton lines={2} />
              </Card>
            ))}
          </div>
          <Card className="p-6">
            <Skeleton lines={6} />
          </Card>
        </div>
      ) : data ? (
        <>
          {/* Quick Operations Strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            <Link
              to="/admin/employees"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-brand-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
                <Icon name="users" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Directory</span>
            </Link>
            <Link
              to="/attendance"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-emerald-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                <Icon name="clock" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Attendance</span>
            </Link>
            <Link
              to="/leave"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-amber-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
                <Icon name="leave" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Leave Approvals</span>
            </Link>
            <Link
              to="/hr/payroll"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-blue-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                <Icon name="wallet" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Payroll & Salary</span>
            </Link>
            <Link
              to="/hr/documents"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-purple-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-purple-50 text-purple-600">
                <Icon name="file" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Documents</span>
            </Link>
            <Link
              to="/hr/announcements"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-rose-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
                <Icon name="bell" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Notices</span>
            </Link>
            <Link
              to="/kpi"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-teal-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-teal-50 text-teal-600">
                <Icon name="kpi" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Performance</span>
            </Link>
            <Link
              to="/hr/travel"
              className="card-pad flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center transition hover:border-indigo-500 hover:shadow-sm"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <Icon name="ticket" className="h-5 w-5" />
              </div>
              <span className="text-xs font-semibold text-ink-900">Travel & Tickets</span>
            </Link>
          </div>

          {/* Primary Live Metric Cards */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <StatCard label="Total Staff" value={data.totalEmployees} hint="Across stores" />

            <StatCard label="Active" value={data.activeEmployees} hint="On active roster" tone="success" />

            <StatCard label="Present Today" value={data.presentToday} hint="Checked in" tone="success" />

            <StatCard label="Absent Today" value={data.absentToday} hint="Not checked in" tone="danger" />

            <StatCard label="On Leave Today" value={data.onLeaveToday} hint="Approved leaves" tone="warning" />

            <StatCard label="New Joinings" value={data.newJoiningsThisMonth} hint="This month" />
          </div>

          {/* Actionable Pending Counts */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatCard label="Pending leave approvals" value={data.pendingLeaveApprovals} hint="Review leave applications" tone="warning" icon={<Icon name="leave" size={18} />} to="/leave" />
            <StatCard label="Pending HR tasks" value={data.pendingHrTasks} hint="Manage open tasks" icon={<Icon name="tasks" size={18} />} to="/tasks" />
            <StatCard label="Pending document checks" value={data.pendingDocumentVerifications} hint="Verify employee documents" tone="warning" icon={<Icon name="file" size={18} />} to="/hr/documents" />
          </div>

          {/* Travel & Ticket Booking Section */}
          {data.travelSummary && (
            <Card className="overflow-hidden border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                    <Icon name="ticket" className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-ink-900">Travel & Ticket Booking</h3>
                    <p className="text-xs text-ink-500">
                      Live daily bus & train ticket bookings across BSC Textiles stores (BEL, DAV, SHI & HQ)
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <Link
                    to="/hr/travel"
                    className="btn-secondary text-xs font-semibold flex items-center gap-1.5 px-3 py-1.5"
                  >
                    <span>Open Travel Dashboard</span>
                    <Icon name="arrowRight" className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>

              {/* Live Metric Cards Grid */}
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <StatCard label="Total Today" value={data.travelSummary.today.totalTickets} hint="tickets booked today" />

                <StatCard label="Bus Tickets" value={data.travelSummary.today.busTickets} hint="bus tickets today" />

                <StatCard label="Train Tickets" value={data.travelSummary.today.trainTickets} hint="train tickets today" tone="success" />

                <StatCard label="This Week" value={data.travelSummary.thisWeek.totalTickets} hint="week-to-date tickets" tone="success" />

                <StatCard label="This Month" value={data.travelSummary.thisMonth.totalTickets} hint="month-to-date tickets" />

                <StatCard label="Overall Total" value={data.travelSummary.overall?.totalTickets ?? data.travelSummary.today.totalTickets} hint="all-time tickets" tone="warning" />
              </div>

              {/* Summary Table & Store Comparison */}
              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="overflow-hidden rounded-xl border border-slate-200">
                  <div className="bg-slate-50 px-4 py-2 border-b border-slate-200">
                    <span className="text-xs font-bold text-ink-800">Today's Booking Register Breakdown</span>
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-100/70 font-semibold text-ink-700">
                      <tr>
                        <th className="py-2.5 px-4">Booking Type</th>
                        <th className="py-2.5 px-4 text-right">Today's Bookings</th>
                        <th className="py-2.5 px-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-ink-800">
                      <tr>
                        <td className="py-2 px-4 flex items-center gap-2 font-medium">
                          <span className="h-2 w-2 rounded-full bg-blue-500" />
                          <span>Bus tickets</span>
                        </td>
                        <td className="py-2 px-4 text-right font-bold text-ink-900">{data.travelSummary.today.busTickets}</td>
                        <td className="py-2 px-4 text-right text-ink-500">Active today</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 flex items-center gap-2 font-medium">
                          <span className="h-2 w-2 rounded-full bg-emerald-500" />
                          <span>Train tickets</span>
                        </td>
                        <td className="py-2 px-4 text-right font-bold text-ink-900">{data.travelSummary.today.trainTickets}</td>
                        <td className="py-2 px-4 text-right text-ink-500">Active today</td>
                      </tr>
                      <tr className="bg-slate-50/80 font-bold">
                        <td className="py-2 px-4 flex items-center gap-2 text-brand-700">
                          <span className="h-2 w-2 rounded-full bg-brand-600" />
                          <span>Total tickets</span>
                        </td>
                        <td className="py-2 px-4 text-right text-brand-700">{data.travelSummary.today.totalTickets}</td>
                        <td className="py-2 px-4 text-right text-brand-600 font-semibold">Today's total</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 flex items-center gap-2 text-amber-700">
                          <span className="h-2 w-2 rounded-full bg-amber-500" />
                          <span>Pending</span>
                        </td>
                        <td className="py-2 px-4 text-right font-semibold text-amber-800">{data.travelSummary.today.pendingBookings}</td>
                        <td className="py-2 px-4 text-right text-amber-600">Awaiting sign-off</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 flex items-center gap-2 text-teal-700">
                          <span className="h-2 w-2 rounded-full bg-teal-500" />
                          <span>Confirmed</span>
                        </td>
                        <td className="py-2 px-4 text-right font-semibold text-teal-800">{data.travelSummary.today.confirmedBookings}</td>
                        <td className="py-2 px-4 text-right text-teal-600">Confirmed & active</td>
                      </tr>
                      <tr>
                        <td className="py-2 px-4 flex items-center gap-2 text-rose-700">
                          <span className="h-2 w-2 rounded-full bg-rose-500" />
                          <span>Cancelled</span>
                        </td>
                        <td className="py-2 px-4 text-right font-semibold text-rose-800">{data.travelSummary.today.cancelledTickets ?? data.travelSummary.today.cancelledBookings}</td>
                        <td className="py-2 px-4 text-right text-rose-500">Cancelled today</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* Store comparison */}
                <div className="overflow-hidden rounded-xl border border-slate-200">
                  <div className="bg-slate-50 px-4 py-2 border-b border-slate-200 flex items-center justify-between">
                    <span className="text-xs font-bold text-ink-800">Store-Wise Ticket Allocation</span>
                    <span className="text-[11px] text-ink-500">Live operational data</span>
                  </div>
                  <div className="p-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {data.travelSummary.byStore.map((st) => (
                      <div key={st.locationId} className="flex flex-col items-center rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-center">
                        <Badge tone="info" className="mb-1 text-[11px] font-mono">
                          {st.code}
                        </Badge>
                        <span className="text-xs font-semibold text-ink-800">{st.name.replace(/ Store$/, '')}</span>
                        <p className="mt-1 text-xl font-black text-brand-600">{st.todayTickets}</p>
                        <span className="text-[10px] text-ink-500">
                          {st.todayBus} bus &bull; {st.todayTrain} train
                        </span>
                        <div className="mt-2 w-full pt-1.5 border-t border-slate-200 text-[10px] text-ink-600 flex justify-between">
                          <span>Month:</span>
                          <span className="font-bold">{st.monthTickets}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Card>
          )}

          {/* Location & Department Breakdowns */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Store Location Breakdown */}
            <Card className="p-5">
              <h3 className="mb-4 text-base font-semibold text-ink-900">BSC Textiles Locations</h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {data.locationCounts.map((loc) => (
                  <div
                    key={loc.id}
                    className="flex flex-col items-center rounded-xl border border-slate-200 bg-slate-50 p-4 text-center"
                  >
                    <Badge tone="info" className="mb-2 font-mono">
                      {loc.code}
                    </Badge>
                    <span className="text-sm font-semibold text-ink-900">{loc.name}</span>
                    <span className="mt-1 text-2xl font-bold text-brand-600">{loc.count}</span>
                    <span className="text-xs text-ink-500">active staff</span>
                  </div>
                ))}
              </div>
            </Card>

            {/* Department Breakdown */}
            <Card className="p-5">
              <h3 className="mb-4 text-base font-semibold text-ink-900">Department Workforce Distribution</h3>
              <div className="space-y-3">
                {data.departmentCounts.slice(0, 6).map((dept) => {
                  const maxCount = Math.max(...data.departmentCounts.map((d) => d.count), 1);
                  const pct = Math.round((dept.count / maxCount) * 100);
                  return (
                    <div key={dept.id} className="space-y-1">
                      <div className="flex justify-between text-xs font-medium text-ink-700">
                        <span>{dept.name}</span>
                        <span className="font-semibold text-ink-900">{dept.count} employees</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-brand-500 transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          </div>

          {/* Recent Joinings & Pending Leaves Tables */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Recent Joinings */}
            <Card className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/75 p-4">
                <h3 className="text-sm font-semibold text-ink-900">Recent Joinings</h3>
                <Link to="/admin/employees" className="text-xs font-medium text-brand-600 hover:text-brand-800">
                  View all employees &rarr;
                </Link>
              </div>
              <div className="divide-y divide-slate-100">
                {data.recentJoinings.length === 0 ? (
                  <p className="p-4 text-sm text-ink-500">No new joinings recorded recently.</p>
                ) : (
                  data.recentJoinings.map((emp) => (
                    <div key={emp.id} className="flex items-center justify-between p-3.5 hover:bg-slate-50">
                      <div className="flex items-center gap-3">
                        <Avatar name={emp.fullName} size={30} />
                        <div>
                          <p className="text-sm font-medium text-ink-900">{emp.fullName}</p>
                          <p className="text-xs text-ink-500">
                            <span className="font-mono text-brand-700">{emp.employeeCode}</span> &bull; {emp.designationTitle || emp.departmentName || 'Staff'}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        {emp.locationCode && (
                          <Badge tone="info" className="font-mono">
                            {emp.locationCode}
                          </Badge>
                        )}
                        <p className="mt-0.5 text-xs text-ink-400">
                          {emp.joiningDate ? formatDate(emp.joiningDate) : '—'}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>

            {/* Pending Leave Requests */}
            <Card className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/75 p-4">
                <h3 className="text-sm font-semibold text-ink-900">Pending Leave Requests</h3>
                <Link to="/leave" className="text-xs font-medium text-brand-600 hover:text-brand-800">
                  Manage leaves &rarr;
                </Link>
              </div>
              <div className="divide-y divide-slate-100">
                {data.recentLeaves.length === 0 ? (
                  <p className="p-4 text-sm text-ink-500">No pending leave requests awaiting approval.</p>
                ) : (
                  data.recentLeaves.map((lr) => (
                    <div key={lr.id} className="flex items-center justify-between p-3.5 hover:bg-slate-50">
                      <div>
                        <p className="text-sm font-medium text-ink-900">{lr.fullName}</p>
                        <p className="text-xs text-ink-500">
                          {lr.leaveType} &bull; {formatDate(lr.startDate)} to {formatDate(lr.endDate)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge tone="warning">
                          {lr.days} {lr.days === 1 ? 'day' : 'days'}
                        </Badge>
                        <Badge tone="neutral">
                          {lr.status === 'pending_manager' ? 'Awaiting Manager' : 'Awaiting HR'}
                        </Badge>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
