import { Suspense, useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import { PWAInstallPrompt } from './components/PWAInstallPrompt';
import { Skeleton } from './components/ui';
import { mayViewBilling } from './lib/billingAccess';
import { headMayOpen, isHeadView } from './lib/headPages';
import { lazyWithRetry } from './lib/lazyWithRetry';

// Only for people who are signed in, so the sign-in page does not download them. When this device
// has a session they are asked for straight away, together with the rest of the app.
const loadAppShell = () => import('./components/AppShell').then((m) => ({ default: m.AppShell }));
const loadCalls = () => import('./components/CallInterface').then((m) => ({ default: m.CallProvider }));
if (localStorage.getItem('wfm_session_known')) void Promise.all([loadAppShell(), loadCalls()]).catch(() => undefined);
const AppShell = lazyWithRetry(loadAppShell, 'app-shell');
const CallProvider = lazyWithRetry(loadCalls, 'calls-provider');

const Setup = lazyWithRetry(() => import('./pages/Setup'), 'setup');
const Login = lazyWithRetry(() => import('./pages/Login'), 'login');
const Register = lazyWithRetry(() => import('./pages/Register'), 'register');
const ForgotPassword = lazyWithRetry(() => import('./pages/ForgotPassword'), 'forgot-password');
const Dashboard = lazyWithRetry(() => import('./pages/Dashboard'), 'dashboard');
const Attendance = lazyWithRetry(() => import('./pages/Attendance'), 'attendance');
const Tasks = lazyWithRetry(() => import('./pages/Tasks'), 'tasks');
const DailyReports = lazyWithRetry(() => import('./pages/DailyReports'), 'reports');
const Chat = lazyWithRetry(() => import('./pages/Chat'), 'chat');
const Mailbox = lazyWithRetry(() => import('./pages/Mailbox'), 'mailbox');
const Tickets = lazyWithRetry(() => import('./pages/Tickets'), 'tickets');
const Issues = lazyWithRetry(() => import('./pages/Issues'), 'issues');
const Calendar = lazyWithRetry(() => import('./pages/Calendar'), 'calendar');
const Meetings = lazyWithRetry(() => import('./pages/Meetings'), 'meetings');
const MeetingRoom = lazyWithRetry(() => import('./pages/MeetingRoom'), 'meeting-room');
const Kpi = lazyWithRetry(() => import('./pages/Kpi'), 'kpi');
const Activity = lazyWithRetry(() => import('./pages/Activity'), 'activity');
const UserActivityTracking = lazyWithRetry(() => import('./pages/UserActivityTracking'), 'user-activity-tracking');
const TrackingEmployeeDetails = lazyWithRetry(() => import('./pages/TrackingEmployeeDetails'), 'tracking-employee-details');
const Leave = lazyWithRetry(() => import('./pages/Leave'), 'leave');
const Employees = lazyWithRetry(() => import('./pages/Employees'), 'employees');
const EmployeeDocuments = lazyWithRetry(() => import('./pages/EmployeeDocuments'), 'employee-documents');
const Groups = lazyWithRetry(() => import('./pages/Groups'), 'groups');
const OrganizationSettings = lazyWithRetry(() => import('./pages/OrganizationSettings'), 'org-settings');
const Organization = lazyWithRetry(() => import('./pages/Organization'), 'organization');
const OfficeTimesAdmin = lazyWithRetry(() => import('./pages/OfficeTimesAdmin'), 'office-times');
const Analytics = lazyWithRetry(() => import('./pages/Analytics'), 'analytics');
const RolesAdmin = lazyWithRetry(() => import('./pages/RolesAdmin'), 'roles-admin');
const UserAccessManagement = lazyWithRetry(() => import('./pages/UserAccessManagement'), 'user-access');
const BscExperience = lazyWithRetry(() => import('./pages/BscExperience'), 'qr-experience');
const EmailConfiguration = lazyWithRetry(() => import('./pages/EmailConfiguration'), 'email-config');
const Notifications = lazyWithRetry(() => import('./pages/Notifications'), 'notifications');
const Calls = lazyWithRetry(() => import('./pages/Calls'), 'calls');
const Settings = lazyWithRetry(() => import('./pages/Settings'), 'settings');
const Profile = lazyWithRetry(() => import('./pages/Profile'), 'profile');
const MallOverview = lazyWithRetry(() => import('./pages/mall/MallOverview'), 'mall-overview');
const MallEmployees = lazyWithRetry(() => import('./pages/mall/MallEmployees'), 'mall-employees');
const FloorSectionManagement = lazyWithRetry(() => import('./pages/FloorSectionManagement'), 'floor-section-management');
const MallAttendanceRegister = lazyWithRetry(() => import('./pages/mall/MallAttendanceRegister'), 'mall-attendance');
const StaffGrooming = lazyWithRetry(() => import('./pages/mall/StaffGrooming'), 'staff-grooming');
const DailyChecklist = lazyWithRetry(() => import('./pages/mall/DailyChecklist'), 'mall-checklist');
const AuditIssues = lazyWithRetry(() => import('./pages/mall/AuditIssues'), 'mall-audit-issues');
const MallReports = lazyWithRetry(() => import('./pages/mall/MallReports'), 'mall-reports');
const EmployeeRecords = lazyWithRetry(() => import('./pages/employee-records/EmployeeRecords'), 'employee-records');
const StoreDirectory = lazyWithRetry(() => import('./pages/mall/StoreDirectory'), 'store-directory');
const MyEmployeeDetails = lazyWithRetry(() => import('./pages/mall/EmployeePortal').then((m) => ({ default: m.MyEmployeeDetails })), 'my-details');
const StoreStructureAdmin = lazyWithRetry(() => import('./pages/StoreStructureAdmin'), 'store-structure-admin');
const DepartmentAttendance = lazyWithRetry(() => import('./pages/DepartmentAttendance'), 'department-attendance');
const RoleSopManagement = lazyWithRetry(() => import('./pages/RoleSopManagement'), 'role-sop');
const MySection = lazyWithRetry(() => import('./pages/MySection'), 'my-section');
const EmployeeRequests = lazyWithRetry(() => import('./pages/EmployeeRequests'), 'employee-requests');
const Approvals = lazyWithRetry(() => import('./pages/Approvals'), 'approvals');
const PeopleLeaving = lazyWithRetry(() => import('./pages/PeopleLeaving'), 'people-leaving');
const Backups = lazyWithRetry(() => import('./pages/Backups'), 'backups');
const HealthReport = lazyWithRetry(() => import('./pages/HealthReport'), 'health-report');
const AttendanceReport = lazyWithRetry(() => import('./pages/AttendanceReport'), 'attendance-report');
const SupportRequests = lazyWithRetry(() => import('./pages/SupportRequests'), 'support-requests');
const HeadsWork = lazyWithRetry(() => import('./pages/HeadsWork'), 'heads-work');
const HeadLocations = lazyWithRetry(() => import('./pages/HeadLocations'), 'head-locations');
const DailyFigures = lazyWithRetry(() => import('./pages/DailyFigures'), 'daily-figures');
const CarryBags = lazyWithRetry(() => import('./pages/CarryBags'), 'carry-bags');
const StoreTasks = lazyWithRetry(() => import('./pages/StoreTasks'), 'store-tasks');
const DepartmentIssues = lazyWithRetry(() => import('./pages/DepartmentIssues'), 'department-issues');
const DepartmentEod = lazyWithRetry(() => import('./pages/DepartmentEod'), 'department-eod');
const ConsolidatedEodDashboard = lazyWithRetry(() => import('./pages/ConsolidatedEodDashboard'), 'consolidated-eod');
const WhatsAppEodSharing = lazyWithRetry(() => import('./pages/WhatsAppEodSharing'), 'whatsapp-eod');
const BillingPage = lazyWithRetry(() => import('./pages/billing/BillingPage'), 'billing');
const PendingBillsPage = lazyWithRetry(() => import('./pages/billing/PendingBillsPage'), 'pending-bills');
const BillDetailPage = lazyWithRetry(() => import('./pages/billing/BillDetailPage'), 'bill-detail');

function FullPageLoader() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-100">
      <div className="card w-full max-w-md p-6">
        <Skeleton lines={5} />
      </div>
    </div>
  );
}

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullPageLoader />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  // Section and department heads work with their own screens only.
  if (isHeadView(user) && !headMayOpen(location.pathname)) return <Navigate to="/my-section" replace />;
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { user, loading, canAny } = useAuth();
  if (loading) return <FullPageLoader />;
  const isAuthorized = Boolean(
    user && (
      ['super_admin', 'admin', 'hr', 'hr_manager', 'store_manager', 'department_manager', 'location_manager', 'manager'].includes(user.roleSlug) ||
      (user.roleLevel ?? 0) >= 40 ||
      canAny('*', 'employees.view.team', 'employees.view.all', 'activity.view.all', 'activity.view.team', 'org.manage', 'roles.manage', 'settings.manage', 'audit.view', 'admin.dashboard')
    )
  );
  if (!isAuthorized) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** The API decides as well; this only keeps the page away from people it refuses. */
function RequireFlag({ flag, children }: { flag: 'decidesEmployeeRequests' | 'seesHeadLocations' | 'seesHeadsWork' | 'seesCarryBags'; children: ReactNode }) {
  const { loading, user } = useAuth();
  if (loading) return <FullPageLoader />;
  return user?.[flag] ? <>{children}</> : <Navigate to="/" replace />;
}

/** Pages whose API asks for one of these permissions, or for one of these roles. */
function RequireAny({ of, roles = [], heads = false, children }: { of: string[]; roles?: string[]; heads?: boolean; children: ReactNode }) {
  const { loading, canAny, user } = useAuth();
  if (loading) return <FullPageLoader />;
  return canAny('*', ...of) || (user && roles.includes(user.roleSlug)) || (heads && user?.isSectionHead) ? <>{children}</> : <Navigate to="/" replace />;
}

/** The API gives backups to the Super Admin only. */
function RequireSuperAdmin({ children }: { children: ReactNode }) {
  const { loading, user } = useAuth();
  if (loading) return <FullPageLoader />;
  return user?.roleSlug === 'super_admin' ? <>{children}</> : <Navigate to="/" replace />;
}

/** Bills are for the roles the billing API accepts; it answers 403 to everyone else. */
function RequireBilling({ children }: { children: ReactNode }) {
  const { loading, user } = useAuth();
  if (loading) return <FullPageLoader />;
  return mayViewBilling(user) ? <>{children}</> : <Navigate to="/" replace />;
}

/** Store audits are for the roles that conduct or verify them; the API refuses everyone else. */
function RequireAudit({ children }: { children: ReactNode }) {
  const { loading, canAny } = useAuth();
  if (loading) return <FullPageLoader />;
  if (!canAny('*', 'audit.conduct', 'audit.verify')) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** Section and department heads land on their daily round; everyone else on the dashboard. */
function Home() {
  const { user } = useAuth();
  return isHeadView(user) ? <Navigate to="/my-section" replace /> : <Dashboard />;
}

function GuestOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <FullPageLoader />;
  if (user) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** Notification taps while the app is open navigate in place instead of reloading the page. */
function ServiceWorkerBridge() {
  const navigate = useNavigate();
  useEffect(() => {
    const onNavigate = (event: Event) => {
      const url = (event as CustomEvent<string>).detail;
      if (typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')) navigate(url);
    };
    window.addEventListener('sw:navigate', onNavigate);
    return () => window.removeEventListener('sw:navigate', onNavigate);
  }, [navigate]);
  return null;
}

export function App() {
  return (
    <Suspense fallback={<FullPageLoader />}>
      <ServiceWorkerBridge />
      <PWAInstallPrompt />
      <Routes>
        <Route path="/setup" element={<Setup />} />
        <Route path="/qr/:code/:page?/:slug?" element={<BscExperience />} />
        <Route
          path="/login"
          element={
            <GuestOnly>
              <Login />
            </GuestOnly>
          }
        />
        <Route
          path="/register"
          element={
            <GuestOnly>
              <Register />
            </GuestOnly>
          }
        />
        <Route
          path="/forgot-password"
          element={
            <GuestOnly>
              <ForgotPassword />
            </GuestOnly>
          }
        />
        {/* From a reset mail; also opens while somebody is signed in on this device. */}
        <Route path="/reset-password" element={<ForgotPassword link />} />

        <Route
          element={
            <Protected>
              <CallProvider>
                <AppShell />
              </CallProvider>
            </Protected>
          }
        >
          <Route index element={<Home />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="my-section/:step?" element={<MySection />} />
          {/* Lists only what the API says this person may decide. */}
          <Route path="approvals" element={<Approvals />} />
          <Route path="leaving" element={<PeopleLeaving />} />
          <Route path="support-requests" element={<SupportRequests />} />
          <Route path="carry-bags" element={<RequireFlag flag="seesCarryBags"><CarryBags /></RequireFlag>} />
          {/* Everybody gets only the people they see in the attendance register. */}
          <Route path="attendance-report" element={<AttendanceReport />} />
          <Route path="health-report" element={<RequireAny of={['attendance.view.team', 'attendance.view.all', 'attendance.manage']}><HealthReport /></RequireAny>} />
          <Route path="admin/backups" element={<RequireSuperAdmin><Backups /></RequireSuperAdmin>} />
          <Route path="employee-requests" element={<RequireFlag flag="decidesEmployeeRequests"><EmployeeRequests /></RequireFlag>} />
          <Route path="heads-work" element={<RequireFlag flag="seesHeadsWork"><HeadsWork /></RequireFlag>} />
          <Route path="head-locations" element={<RequireFlag flag="seesHeadLocations"><HeadLocations /></RequireFlag>} />
          <Route path="mall/overview" element={<RequireAdmin><MallOverview /></RequireAdmin>} />
          <Route path="mall/employees" element={<RequireAdmin><MallEmployees /></RequireAdmin>} />
          <Route path="mall/floor-sections" element={<RequireAdmin><FloorSectionManagement /></RequireAdmin>} />
          <Route path="mall/attendance" element={<RequireAdmin><MallAttendanceRegister /></RequireAdmin>} />
          <Route path="mall/checklist" element={<RequireAudit><DailyChecklist /></RequireAudit>} />
          <Route path="mall/grooming" element={<RequireAdmin><StaffGrooming /></RequireAdmin>} />
          <Route path="mall/audit-issues" element={<AuditIssues />} />
          {/* Removed pages; old links still lead somewhere. */}
          <Route path="id-cards" element={<Navigate to="/mall/overview" replace />} />
          <Route path="store-comparison" element={<Navigate to="/mall/overview" replace />} />
          <Route path="mall/sales" element={<Navigate to="/mall/overview" replace />} />
          <Route path="mall/stock" element={<Navigate to="/mall/overview" replace />} />
          <Route path="department-stock" element={<Navigate to="/" replace />} />
          <Route path="my-section/stock" element={<Navigate to="/my-section" replace />} />
          <Route path="projects" element={<Navigate to="/tasks" replace />} />
          <Route path="collections" element={<Navigate to="/daily-figures" replace />} />
          <Route path="admin/qr-codes" element={<Navigate to="/mall/overview" replace />} />
          <Route path="mall/reports" element={<RequireAdmin><MallReports /></RequireAdmin>} />
          <Route path="mall/employee-records" element={<RequireAdmin><EmployeeRecords /></RequireAdmin>} />
          <Route path="mall/employee-import" element={<Navigate to="/mall/employee-records?tab=import" replace />} />
          <Route path="mall/store-directory" element={<StoreDirectory />} />
          <Route path="my/details" element={<MyEmployeeDetails />} />
          <Route path="my/attendance" element={<Attendance />} />
          <Route path="my/checklist" element={<Navigate to="/role-sop" replace />} />
          <Route path="attendance" element={<Attendance />} />
          <Route path="department-attendance" element={<DepartmentAttendance />} />
          <Route path="role-sop" element={<RoleSopManagement />} />
          <Route path="store-tasks" element={<StoreTasks />} />
          <Route path="department-issues" element={<DepartmentIssues />} />
          <Route path="department-eod" element={<DepartmentEod />} />
          <Route path="consolidated-eod" element={<RequireAdmin><ConsolidatedEodDashboard /></RequireAdmin>} />
          <Route path="whatsapp-eod" element={<RequireAdmin><WhatsAppEodSharing /></RequireAdmin>} />
          <Route path="billing" element={<RequireBilling><BillingPage /></RequireBilling>} />
          <Route path="pending-bills" element={<PendingBillsPage />} />
          <Route path="billing/:id" element={<RequireBilling><BillDetailPage /></RequireBilling>} />
          <Route path="tasks" element={<Tasks />} />
          <Route path="daily-figures" element={<DailyFigures />} />
          <Route path="reports" element={<DailyReports />} />
          <Route path="chat" element={<Chat />} />
          <Route path="mailbox" element={<Mailbox />} />
          <Route path="tickets" element={<Tickets />} />
          <Route path="issues" element={<Issues />} />
          <Route path="calendar" element={<Calendar />} />
          <Route path="meetings" element={<Meetings />} />
          <Route path="meetings/:id/room" element={<MeetingRoom />} />
          <Route path="meet/:code" element={<MeetingRoom />} />
          <Route path="kpi" element={<Kpi />} />
          <Route path="activity" element={<Activity />} />
          <Route path="activity-tracking" element={<RequireAdmin><UserActivityTracking /></RequireAdmin>} />
          {/* Access to one employee is enforced by the API: self, reporting team or permitted location. */}
          <Route path="activity-tracking/:id" element={<TrackingEmployeeDetails />} />
          <Route path="leave" element={<Leave />} />
          <Route path="groups" element={<RequireAdmin><Groups /></RequireAdmin>} />
          <Route path="admin/employees" element={<RequireAdmin><Employees /></RequireAdmin>} />
          <Route path="employee-documents" element={<RequireAny of={['employees.manage']} heads><EmployeeDocuments /></RequireAny>} />
          {/* The Human Resources pages were removed; old links still lead somewhere. */}
          <Route path="hr/documents" element={<Navigate to="/employee-documents" replace />} />
          <Route path="hr/*" element={<Navigate to="/" replace />} />
          <Route path="travel" element={<Navigate to="/" replace />} />
          <Route path="organization" element={<RequireAdmin><Organization /></RequireAdmin>} />
          <Route path="admin/organization" element={<RequireAdmin><OrganizationSettings /></RequireAdmin>} />
          <Route path="admin/store-structure" element={<RequireAdmin><StoreStructureAdmin /></RequireAdmin>} />
          <Route path="admin/office-times" element={<RequireAny of={['settings.manage', 'org.manage', 'admin.dashboard', 'locations.manage']}><OfficeTimesAdmin /></RequireAny>} />
          <Route path="analytics" element={<RequireAdmin><Analytics /></RequireAdmin>} />
          <Route path="admin/roles" element={<RequireAny of={['roles.manage', 'roles.view', 'org.manage', 'admin.dashboard']}><RolesAdmin /></RequireAny>} />
          <Route path="admin/user-access" element={<RequireAny of={['roles.manage', 'employees.manage', 'admin.dashboard']} roles={['store_manager', 'location_manager', 'hr_manager', 'hr']}><UserAccessManagement /></RequireAny>} />
          <Route path="admin/settings" element={<Navigate to="/" replace />} />
          <Route path="admin/email" element={<RequireAny of={['settings.manage', 'admin.dashboard']}><EmailConfiguration /></RequireAny>} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="calls" element={<Calls />} />
          <Route path="settings" element={<Settings />} />
          <Route path="profile" element={<Profile />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
