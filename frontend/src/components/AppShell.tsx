import { useSendMyPlace } from '../lib/headLocation';
import { mayViewBilling } from '../lib/billingAccess';
import { isHeadView } from '../lib/headPages';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useLocationScope } from '../contexts/LocationContext';
import { useRealtime, useSocketEvent } from '../contexts/RealtimeContext';
import { useToast } from '../contexts/ToastContext';
import { api, errorMessage } from '../lib/api';
import { cx, formatTime, relativeTime } from '../lib/format';
import { resolvedTheme, setThemePreference } from '../lib/theme';
import { Avatar, Badge, EmptyState, Field, Modal, Skeleton } from './ui';
import { ErrorBoundary } from './ErrorBoundary';
import { saveLanguage } from '../lib/language';
import { keepAppOnPhone } from '../lib/keepApp';
import { OfflineBar } from './OfflineBar';
import { Icon } from './icons';
import { BottomNav, type BottomNavItem } from './mobile/BottomNav';
import { PullToRefresh } from './mobile/NativeShell';
import { isNative } from '../lib/native';
import { NotificationPermissionBanner } from './NotificationPermissionBanner';
import { InstallAppButton } from './InstallAppButton';
import type { NotificationItem } from '../lib/types';

interface NavItem {
  to: string;
  label: string;
  icon: string;
  show: boolean;
  badge?: number;
  /** Pages behind one menu entry; shown as tabs above the page. */
  tabs?: PageTab[];
}
interface PageTab { to: string; label: string; show: boolean }

/** One menu entry for pages about the same thing. It opens the first page this person may see. */
function combined(label: string, icon: string, pages: PageTab[]): NavItem {
  const tabs = pages.filter((page) => page.show);
  return { to: tabs[0]?.to ?? '/', label, icon, show: tabs.length > 0, tabs };
}

const AVAILABILITY_OPTIONS: { key: string; label: string; color: string; dot: string; desc: string }[] = [
  { key: 'active', label: 'Available', color: 'text-emerald-700 bg-emerald-50 border-emerald-200', dot: 'bg-emerald-500', desc: 'Ready for tasks & calls' },
  { key: 'away', label: 'Away', color: 'text-amber-700 bg-amber-50 border-amber-200', dot: 'bg-amber-500', desc: 'Stepped away temporarily' },
  { key: 'dnd', label: 'Do Not Disturb', color: 'text-rose-700 bg-rose-50 border-rose-200', dot: 'bg-rose-500', desc: 'Mute alerts & calls' },
  { key: 'in_meeting', label: 'In a Meeting', color: 'text-purple-700 bg-purple-50 border-purple-200', dot: 'bg-purple-500', desc: 'In a scheduled call/meeting' },
  { key: 'on_break', label: 'On Break', color: 'text-blue-700 bg-blue-50 border-blue-200', dot: 'bg-blue-500', desc: 'Taking a shift break' },
  { key: 'inactive', label: 'Inactive', color: 'text-slate-700 bg-slate-50 border-slate-200', dot: 'bg-slate-400', desc: 'Off duty / not working' },
];

/** Shown inside the page area only, so the menu stays in place while a page opens for the first time. */
function PageLoading() {
  return <div className="loading-enter card p-5" aria-label="Loading"><Skeleton lines={6} /></div>;
}

/** In the installed app a page keeps what is open on it, so it is not built again; only the movement starts over. */
function NativePage({ path, style, children }: { path: string; style?: CSSProperties; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.getAnimations().forEach((a) => { a.cancel(); a.play(); }); }, [path]);
  return <div ref={box} className="page-enter" style={style}>{children}</div>;
}

/** Keeps something on screen just long enough to slide away after it is closed. */
function useClosing(open: boolean): { shown: boolean; closing: boolean } {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) return setShown(true);
    const timer = window.setTimeout(() => setShown(false), 180);
    return () => window.clearTimeout(timer);
  }, [open]);
  return { shown: open || shown, closing: !open && shown };
}

export function AppShell() {
  const { user, logout, has, canAny, unreadNotifications, setUnreadNotifications, refresh: refreshAuth } = useAuth();
  const { selectedLocationId, selectedLocation, availableLocations, canSwitchLocation, locationVersion, setSelectedLocationId } = useLocationScope();
  const displayName = user?.fullName ?? '';
  const displayCode = user?.employeeCode ?? '';
  const displayDept = user?.departmentName ?? 'Organisation';
  const displayEmail = user?.email ?? '';
  const { connected, onlineIds, status, retry } = useRealtime();
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const lastPath = useRef(useLocation().pathname);
  const side = useRef(0);
  const drawer = useClosing(mobileOpen);
  /** Mobile app: bumping this remounts the current screen (pull to refresh). */
  const [refreshKey, setRefreshKey] = useState(0);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [search, setSearch] = useState('');
  const [notificationError, setNotificationError] = useState('');
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [themeMode, setThemeMode] = useState<'light' | 'dark'>(() => resolvedTheme());
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date().toISOString()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [profileOpen, setProfileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('wfm_sidebar_collapsed') === '1');
  const [navSearch, setNavSearch] = useState('');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const profileRef = useRef<HTMLDivElement | null>(null);
  const mobileDrawerRef = useRef<HTMLDivElement | null>(null);

  const [presenceStatus, setPresenceStatus] = useState('active');
  const [signOutModalOpen, setSignOutModalOpen] = useState(false);
  const [keepNotificationsOnSignOut, setKeepNotificationsOnSignOut] = useState(true);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  // An HR/admin-issued temporary password must be replaced before the app can be used.
  const mustChangePassword = Boolean(user?.temporaryPassword);
  useEffect(() => {
    if (mustChangePassword) setPasswordModalOpen(true);
  }, [mustChangePassword]);
  const [passwordForm, setPasswordForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);

  useEffect(() => {
    if (user?.id) {
      api.get<{ presence: { status: string; label: string } }>('/presence/me')
        .then((res) => {
          if (res?.presence?.status) {
            const normalized = res.presence.status === 'inactive_today' ? 'inactive' : res.presence.status;
            setPresenceStatus(normalized);
          }
        })
        .catch(() => undefined);
    }
  }, [user?.id]);

  // Tracking alerts for supervisors (top-right toasts), at most one per employee per 10 minutes.
  const trackingToastAt = useRef(new Map<number, number>());
  useSocketEvent('tracking:alert', (raw: unknown) => {
    const alert = raw as { employeeId?: number; kind?: string; message?: string };
    if (!alert?.employeeId || alert.employeeId === user?.id || !canAny('activity.view.all', 'activity.view.team')) return;
    if (alert.kind !== 'device_offline' || !alert.message) return;
    const last = trackingToastAt.current.get(alert.employeeId) ?? 0;
    if (Date.now() - last < 10 * 60 * 1000) return;
    trackingToastAt.current.set(alert.employeeId, Date.now());
    toast.trackingOffline(alert.message, 'Tracking agent disconnected');
  });

  useSocketEvent('permissions:updated', () => {
    void refreshAuth();
  });

  // An admin/manager changed their own location (possibly on another device): reload the session.
  useSocketEvent('profile:location_changed', () => {
    void refreshAuth();
    setRefreshKey((key) => key + 1);
  });

  useSocketEvent('presence:status', (raw: unknown) => {
    const data = raw as { employeeId?: number; status?: string } | null | undefined;
    if (data && typeof data === 'object' && data.employeeId === user?.id && data.status) {
      const normalized = data.status === 'inactive_today' ? 'inactive' : data.status;
      setPresenceStatus(normalized);
    }
  });

  const updatePresence = async (statusKey: string) => {
    try {
      setPresenceStatus(statusKey);
      await api.put('/presence/me', { status: statusKey });
      const opt = AVAILABILITY_OPTIONS.find((o) => o.key === statusKey);
      toast.success(`Availability status set to ${opt?.label ?? statusKey}`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      toast.error('New passwords do not match.');
      return;
    }
    setPasswordBusy(true);
    try {
      await api.post('/auth/password/change', {
        currentPassword: passwordForm.currentPassword,
        newPassword: passwordForm.newPassword,
      });
      setPasswordModalOpen(false);
      setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      // Changing the password signs out every session, this one included.
      toast.success('Password updated. Please sign in with your new password.');
      await logout();
    } catch (caught) {
      toast.error(errorMessage(caught));
    } finally {
      setPasswordBusy(false);
    }
  };

  const currentPresence = useMemo(() => {
    const normalized = presenceStatus === 'inactive_today' ? 'inactive' : presenceStatus;
    return AVAILABILITY_OPTIONS.find((o) => o.key === normalized) ?? AVAILABILITY_OPTIONS[0];
  }, [presenceStatus]);

  useEffect(() => {
    localStorage.setItem('wfm_sidebar_collapsed', collapsed ? '1' : '0');
  }, [collapsed]);

  // Internal module usage is recorded only while an authorised monitoring session
  // is active; the API ignores it otherwise and never stores page content.
  useEffect(() => {
    if (!user) return;
    const modules: [RegExp, string][] = [
      [/^\/tasks/, 'Task Management'],
      [/^\/reports/, 'Daily Work Report'],
      [/^\/attendance/, 'Attendance'],
      [/^\/tickets/, 'Ticket Management'],
      [/^\/issues/, 'Issue Management & Escalation'],
      [/^\/chat/, 'Chat'],
      [/^\/mailbox/, 'Email Mailbox'],
      [/^\/calendar/, 'Calendar'],
      [/^\/meetings/, 'Meetings'],
      [/^\/kpi/, 'KPI'],
      [/^\/analytics/, 'Reports'],
      [/^\/admin/, 'Administration'],
      [/^\/organization/, 'Administration'],
      [/^\/activity-tracking/, 'User Activity Tracking'],
      [/^\/activity/, 'Activity Monitoring'],
      [/^\/$/, 'Dashboard'],
    ];
    const module = modules.find(([pattern]) => pattern.test(location.pathname))?.[1] ?? 'Platform';
    // Tells supervisors which section is open (the route name only, e.g. 'tasks').
    const section = location.pathname.split('/').filter(Boolean).slice(0, location.pathname.startsWith('/admin/') ? 2 : 1).join('-') || 'dashboard';
    if (document.visibilityState === 'visible') void api.post('/presence/ping', { module: section.slice(0, 48) }).catch(() => undefined);
    // Only time while the page is visible AND the user interacted recently is
    // active work. Hidden tabs and idle periods are never counted. Interaction
    // is just a timestamp: no keys, clicks targets or content are recorded.
    const IDLE_MS = 5 * 60 * 1000;
    const startedAt = Date.now();
    let segmentStart: number | null = document.visibilityState === 'visible' ? startedAt : null;
    let accumulatedMs = 0;
    let lastInteraction = startedAt;

    const closeSegment = (now: number) => {
      if (segmentStart === null) return;
      // Never count beyond the idle cut-off after the last interaction.
      const end = Math.min(now, lastInteraction + IDLE_MS);
      if (end > segmentStart) accumulatedMs += end - segmentStart;
      segmentStart = null;
    };
    const flush = () => {
      const now = Date.now();
      const visible = document.visibilityState === 'visible';
      closeSegment(now);
      const seconds = Math.round(accumulatedMs / 1000);
      if (visible && now - lastInteraction < IDLE_MS) segmentStart = now;
      if (seconds < 5) return;
      accumulatedMs = 0;
      // HRMS page usage for User Activity Tracking (route and active seconds only).
      void api
        .post('/tracking/web/page', {
          module,
          path: location.pathname,
          startedAt: new Date(Math.max(startedAt, now - seconds * 1000)).toISOString(),
          endedAt: new Date(now).toISOString(),
          activeSeconds: seconds,
        })
        .catch(() => undefined);
    };
    const onInteraction = () => {
      const now = Date.now();
      const wasIdle = now - lastInteraction >= IDLE_MS;
      lastInteraction = now;
      if (document.visibilityState === 'visible' && (segmentStart === null || wasIdle)) {
        if (wasIdle) closeSegment(now);
        segmentStart = now;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
      else {
        lastInteraction = Date.now();
        segmentStart = Date.now();
      }
    };
    const interactionEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const name of interactionEvents) window.addEventListener(name, onInteraction, { passive: true });
    const interval = window.setInterval(flush, 60000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      for (const name of interactionEvents) window.removeEventListener(name, onInteraction);
      flush();
    };
  }, [location.pathname, user]);

  const isAdministrative = Boolean(
    user && (
      ['super_admin', 'admin', 'hr', 'hr_manager', 'store_manager', 'department_manager', 'location_manager', 'manager'].includes(user.roleSlug) ||
      (user.roleLevel ?? 0) >= 40 ||
      canAny('*', 'employees.view.team', 'employees.view.all', 'org.manage', 'roles.manage', 'settings.manage', 'audit.view', 'admin.dashboard')
    )
  );

  const isHrOrAdmin = Boolean(
    user && (
      ['super_admin', 'admin', 'hr', 'hr_manager', 'hr_executive', 'payroll_admin'].includes(user.roleSlug) ||
      (user.roleLevel ?? 0) >= 40 ||
      canAny('*', 'employees.view.team', 'employees.view.all', 'employees.manage', 'admin.dashboard')
    )
  );

  const canAudit = canAny('*', 'audit.conduct', 'audit.verify');

  /** Section / department heads below store-manager level work mostly from the phone. */
  const isHead = Boolean(user?.isSectionHead);
  const headFirst = isHeadView(user);
  useEffect(() => { if (headFirst) keepAppOnPhone(); }, [headFirst]);
  useEffect(() => { if (user?.id) void saveLanguage(user.id).catch(() => undefined); }, [user?.id]);
  useSendMyPlace(isHead);
  /** How many requests wait for this person, for the number next to Approvals. */
  const decides = Boolean(user?.decidesEmployeeRequests) || user?.roleSlug === 'junior_admin_manager' || canAny('leave.approve.manager', 'leave.approve.hr', 'attendance.corrections.approve');
  const [approvals, setApprovals] = useState(0);
  const countApprovals = useCallback(() => {
    if (decides) void api.get<{ items: unknown[] }>('/approvals').then((r) => setApprovals(r.items.length)).catch(() => undefined);
  }, [decides]);
  useEffect(() => {
    countApprovals();
    const timer = window.setInterval(countApprovals, 5 * 60_000);
    window.addEventListener('approvals:changed', countApprovals);
    return () => { window.clearInterval(timer); window.removeEventListener('approvals:changed', countApprovals); };
  }, [countApprovals, selectedLocationId]);
  useSocketEvent('leave:updated', countApprovals);
  useSocketEvent('support:updated', countApprovals);

  const nav: { label: string; items: NavItem[] }[] = useMemo(
    () => {
      const support = { to: '/support-requests', label: 'Requests', icon: 'send', show: true };
      const bags = { to: '/carry-bags', label: 'Carry Bags', icon: 'bag', show: Boolean(user?.seesCarryBags) };
      const headsWork = { to: '/heads-work', label: 'Heads at Work', icon: 'chart', show: Boolean(user?.seesHeadsWork) };
      const mySection = isHead
        ? [{
            label: 'My Section',
            items: [
              { to: '/my-section', label: 'Today', icon: 'home', show: true },
              { to: '/my-section/attendance', label: 'Team Attendance', icon: 'userCheck', show: true },
              { to: '/my-section/team', label: 'My Team and Requests', icon: 'users', show: true },
              { to: '/my-section/documents', label: 'Employee Documents', icon: 'file', show: true },
              { to: '/my-section/sections', label: 'Sections', icon: 'building', show: true },
              { to: '/my-section/checklist', label: 'Checklist', icon: 'check', show: true },
              { to: '/my-section/tasks', label: user?.biller ? 'Billing Tasks' : 'Daily SOPs and Tasks', icon: 'tasks', show: true },
              { to: '/billing', label: 'Billing', icon: 'wallet', show: mayViewBilling(user) },
              { to: '/pending-bills', label: 'Pending Bills', icon: 'report', show: true },
              { ...bags, show: headFirst && bags.show },
              { to: '/daily-figures', label: 'Daily Figures', icon: 'chart', show: true },
              { ...headsWork, show: headFirst && headsWork.show },
              { to: '/mall/grooming', label: 'Staff Grooming', icon: 'userCheck', show: headFirst && !canAudit },
              { to: '/mall/checklist', label: 'Store Audit (SOP)', icon: 'tasks', show: headFirst && canAudit },
              { to: '/attendance-report', label: 'Attendance Report', icon: 'chart', show: headFirst },
              { to: '/health-report', label: 'Health Report', icon: 'chart', show: headFirst },
              { ...support, show: headFirst },
              { to: '/department-issues', label: 'Issues and Queries', icon: 'report', show: headFirst },
              { to: '/department-eod', label: 'End-of-day Report', icon: 'report', show: headFirst },
              { to: '/mall/store-directory', label: 'Store Directory', icon: 'building', show: headFirst },
            ],
          }]
        : [];
      const requests = { to: '/approvals', label: 'Approvals', icon: 'check', show: decides, badge: approvals };
      const leaving = { to: '/leaving', label: 'People Leaving', icon: 'logout', show: isHead || Boolean(user?.decidesEmployeeRequests) || canAny('*', 'employees.manage') };
      // A head gets their own work and their own things, nothing else.
      if (headFirst) {
        return [
          ...mySection,
          {
            label: 'Me',
            items: [
              { to: '/attendance', label: 'My Attendance', icon: 'clock', show: true },
              { to: '/leave', label: 'Leave', icon: 'leave', show: has('leave.apply') },
              { to: '/chat', label: 'Messages', icon: 'chat', show: has('chat.use') },
              { to: '/my/details', label: 'My Details', icon: 'user', show: true },
              requests,
              leaving,
            ],
          },
        ];
      }
      if (!isAdministrative && !isHrOrAdmin) {
        return [
          ...mySection,
          {
            label: 'Employee Self-Service',
            items: [
              { to: '/my/details', label: 'My Employee Details', icon: 'users', show: true },
              { to: '/my/attendance', label: 'My Attendance', icon: 'clock', show: true },
              { to: '/role-sop', label: 'My Daily SOPs', icon: 'tasks', show: !isHead },
              { to: '/mall/checklist', label: 'Store Audit (SOP)', icon: 'tasks', show: canAudit },
              { to: '/mall/audit-issues', label: 'My Audit Issues', icon: 'report', show: true },
              { to: '/billing', label: 'Billing', icon: 'wallet', show: !isHead && mayViewBilling(user) },
              { to: '/pending-bills', label: 'Pending Bills', icon: 'report', show: !isHead },
              support,
              bags,
              requests,
            ],
          },
        ];
      }
      const viewTeam = canAny('employees.view.team', 'employees.view.all');
      const viewAttendance = canAny('attendance.view.team', 'attendance.view.all', 'attendance.manage');
      const viewBilling = mayViewBilling(user);
      const level = user?.roleLevel ?? 0;
      return [
        ...mySection,
        {
          label: 'Mall Operations',
          items: [
            combined('Overview', 'dashboard', [
              { to: '/mall/overview', label: 'Store overview', show: true },
              { to: '/', label: 'Dashboard', show: has('dashboard.view') },
            ]),
            combined('Employees', 'users', [
              { to: '/mall/employees', label: 'Employees', show: viewTeam || has('employees.manage') },
              { to: '/admin/employees', label: 'Directory', show: viewTeam },
              { to: '/mall/employee-records', label: 'Records and import', show: viewTeam || has('employees.manage') || isAdministrative },
              { to: '/employee-documents', label: 'Documents', show: canAny('*', 'employees.manage') },
            ]),
            combined('Attendance', 'clock', [
              { to: '/mall/attendance', label: 'Register', show: true },
              { to: '/department-attendance', label: 'By department', show: viewAttendance },
              { to: '/attendance-report', label: 'Report', show: viewAttendance },
              { to: '/attendance', label: 'My attendance', show: true },
            ]),
            combined('End of Day', 'report', [
              { to: '/consolidated-eod', label: 'All departments', show: canAny('reports.review', 'admin.dashboard') || level >= 45 },
              { to: '/department-eod', label: 'One department', show: true },
              { to: '/whatsapp-eod', label: 'Send on WhatsApp', show: canAny('reports.review', 'admin.dashboard') || level >= 35 },
              { to: '/reports', label: 'Daily reports', show: canAny('reports.view.own', 'reports.view.team', 'reports.view.all') },
            ]),
            requests,
            support,
            bags,
            leaving,
            headsWork,
            { to: '/head-locations', label: 'Head Locations', icon: 'mapPin', show: Boolean(user?.seesHeadLocations) },
            combined('Store Audit', 'tasks', [
              { to: '/mall/checklist', label: 'Audit', show: canAudit },
              { to: '/mall/grooming', label: 'Staff grooming', show: !canAudit },
              { to: '/mall/audit-issues', label: 'Audit issues', show: true },
            ]),
            { to: '/role-sop', label: 'Role SOPs', icon: 'tasks', show: true },
            { to: '/billing', label: 'Billing', icon: 'wallet', show: viewBilling && !isHead },
            { to: '/pending-bills', label: 'Pending Bills', icon: 'report', show: !isHead },
            combined('Reports', 'chart', [
              { to: '/health-report', label: 'Store health', show: viewAttendance },
              { to: '/mall/reports', label: 'Store reports', show: canAny('mall.reports.view', 'reports.view.all', 'admin.dashboard') || isAdministrative },
              { to: '/analytics', label: 'Analytics', show: isAdministrative && canAny('analytics.view', 'analytics.view.all', 'admin.dashboard') },
            ]),
            combined('Organisation', 'org', [
              { to: '/mall/floor-sections', label: 'Floors and sections', show: viewTeam || canAny('org.manage', 'locations.manage', 'hierarchy.manage', 'employees.manage') },
              { to: '/organization', label: 'Reporting lines', show: isAdministrative && canAny('org.manage', 'locations.manage', 'hierarchy.view.all', 'employees.view.all') },
              { to: '/admin/store-structure', label: 'Store structure', show: isAdministrative && canAny('org.manage', 'locations.manage', 'hierarchy.manage', 'employees.manage') },
              { to: '/groups', label: 'Groups and teams', show: isAdministrative && (viewTeam || canAny('groups.view.own', 'groups.view.all', 'groups.manage')) },
              { to: '/admin/office-times', label: 'Office times', show: isAdministrative && canAny('settings.manage', 'org.manage', 'locations.manage', 'admin.dashboard') },
            ]),
            { to: '/mall/store-directory', label: 'Store Directory', icon: 'building', show: canAny('mall.overview.view', 'checklist.view.all', 'checklist.view.own') || isAdministrative },
          ],
        },
        {
          label: 'Workspace',
          items: [
            combined('Tasks', 'list', [
              { to: '/tasks', label: 'Tasks', show: canAny('tasks.view.own', 'tasks.view.team', 'tasks.view.all') },
              { to: '/daily-figures', label: 'Daily figures', show: canAny('tasks.view.own', 'tasks.view.team', 'tasks.view.all') },
              { to: '/store-tasks', label: 'Store tasks', show: true },
            ]),
            combined('Issues', 'alertTriangle', [
              { to: '/department-issues', label: 'Department issues and queries', show: true },
              { to: '/issues', label: 'Issues and escalation', show: true },
              { to: '/tickets', label: 'Tickets', show: canAny('tickets.create', 'tickets.view.own', 'tickets.view.all') },
            ]),
            { to: '/chat', label: 'Messages', icon: 'chat', show: has('chat.use') },
            { to: '/mailbox', label: 'Email', icon: 'mail', show: true },
            { to: '/calendar', label: 'Calendar', icon: 'calendar', show: true },
            { to: '/meetings', label: 'Meetings', icon: 'video', show: true },
            { to: '/kpi', label: 'Performance', icon: 'kpi', show: has('kpi.view.own') },
            combined('Activity', 'activity', [
              { to: '/activity', label: 'Activity', show: canAny('activity.view.own', 'activity.view.team', 'activity.view.all') },
              { to: '/activity-tracking', label: 'User activity tracking', show: isHrOrAdmin },
            ]),
            { to: '/leave', label: 'Leave', icon: 'leave', show: has('leave.apply') },
          ],
        },
        ...(isAdministrative
          ? [
            {
              label: 'Administration',
              items: [
                { to: '/admin/roles', label: 'Roles & Access', icon: 'shield', show: has('roles.manage') },
                { to: '/admin/user-access', label: 'User Access', icon: 'shield', show: canAny('roles.manage', 'employees.manage', 'admin.dashboard') },
                { to: '/admin/backups', label: 'Backups', icon: 'folder', show: user?.roleSlug === 'super_admin' },
                { to: '/admin/email', label: 'Email delivery', icon: 'mail', show: canAny('settings.manage', 'admin.dashboard') },
              ],
            },
          ]
          : []),
      ];
    },
    [has, canAny, user, isAdministrative, isHrOrAdmin, isHead, headFirst, canAudit, decides, approvals],
  );

  // Whole path segments only, longest match first ('/activity' must not claim '/activity-tracking').
  const current = useMemo(() => nav
    .flatMap((group) => group.items.filter((item) => item.show))
    .flatMap((item) => (item.tabs ?? [item]).map((page) => ({ item, page })))
    .filter(({ page }) => location.pathname === page.to || (page.to !== '/' && location.pathname.startsWith(`${page.to}/`)))
    .sort((a, b) => b.page.to.length - a.page.to.length)[0], [location.pathname, nav]);
  const pageTabs = current?.item.tabs && current.item.tabs.length > 1 ? current.item.tabs : null;

  const activeTitle = useMemo(() => {
    if (current) return current.item.label;
    if (location.pathname.startsWith('/meetings/')) return 'Meeting room';
    if (location.pathname.startsWith('/profile')) return 'My profile';
    if (location.pathname.startsWith('/notifications')) return 'Notifications';
    // Pages that are not in this person's menu.
    const named: Record<string, string> = { '/chat': 'Messages', '/kpi': 'Performance', '/reports': 'Daily reports', '/mailbox': 'Email', '/role-sop': 'Daily SOPs' };
    const last = location.pathname.split('/').filter((part) => part && !/^\d+$/.test(part)).pop();
    if (named[location.pathname]) return named[location.pathname];
    return last ? `${last[0].toUpperCase()}${last.slice(1).replace(/-/g, ' ')}` : 'Workforce';
  }, [location.pathname, current]);

  useEffect(() => {
    setMobileOpen(false);
    setNotificationsOpen(false);
    setProfileOpen(false);
  }, [location.pathname]);

  // Escape closes whichever shell overlay is open (dialogs handle their own Escape).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (mobileOpen) setMobileOpen(false);
      if (notificationsOpen) setNotificationsOpen(false);
      if (profileOpen) setProfileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, notificationsOpen, profileOpen]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    mobileDrawerRef.current?.focus();
    return () => {
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [mobileOpen]);

  const loadNotifications = async () => {
    setNotificationsLoading(true);
    setNotificationError('');
    try {
      const result = await api.get<{ items: NotificationItem[]; unread: number }>('/notifications?limit=12');
      setNotifications(result.items);
      setUnreadNotifications(result.unread);
    } catch (error) {
      setNotificationError(errorMessage(error));
    } finally {
      setNotificationsLoading(false);
    }
  };

  useEffect(() => {
    const handler = () => void loadNotifications();
    window.addEventListener('notifications:changed', handler);
    return () => window.removeEventListener('notifications:changed', handler);
  }, []);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current && !panelRef.current.contains(target)) {
        setNotificationsOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    if (!search.trim()) return;
    navigate(`/admin/employees?search=${encodeURIComponent(search.trim())}`);
    setSearch('');
  };

  if (!user) return null;

  // Mobile app tab bar: the first four screens this user can open; everything else is under More.
  const tabCandidates: (BottomNavItem & { show: boolean })[] = [
    { to: '/', label: 'Home', icon: 'dashboard', show: has('dashboard.view') },
    { to: '/attendance', label: 'Attendance', icon: 'clock', show: true },
    { to: '/tasks', label: 'Tasks', icon: 'tasks', show: canAny('tasks.view.own', 'tasks.view.team', 'tasks.view.all') },
    { to: '/chat', label: 'Messages', icon: 'chat', show: has('chat.use') },
    { to: '/leave', label: 'Leave', icon: 'leave', show: has('leave.apply') },
    { to: '/notifications', label: 'Alerts', icon: 'bell', show: true, badge: unreadNotifications },
  ];
  const headTabs: BottomNavItem[] = [
    { to: '/my-section', label: 'Today', icon: 'home' },
    { to: '/my-section/attendance', label: 'Attendance', icon: 'userCheck' },
    { to: '/my-section/tasks', label: user.biller ? 'Tasks' : 'SOPs', icon: 'tasks' },
    { to: '/my-section/checklist', label: 'Checklist', icon: 'check' },
    user.packing ? { to: '/carry-bags', label: 'Bags', icon: 'bag' } : { to: '/daily-figures', label: 'Figures', icon: 'chart' },
  ];
  const tabs = headFirst ? headTabs : tabCandidates.filter((t) => t.show).slice(0, 4);
  // Heads also get the tab bar in the phone browser, not only in the installed app.
  const showTabBar = isNative || headFirst;
  // A page of the same row of tabs comes in from the side it lies on.
  if (lastPath.current !== location.pathname) {
    const spot = (row: { to: string }[], path: string) => row.findIndex((t) => t.to === path);
    const row = [pageTabs ?? [], tabs].find((r) => spot(r, lastPath.current) >= 0 && spot(r, location.pathname) >= 0);
    side.current = row ? Math.sign(spot(row, location.pathname) - spot(row, lastPath.current)) : 0;
    lastPath.current = location.pathname;
  }
  const cameFrom = side.current ? { '--move-x': `${side.current * 28}px`, '--move-y': '0px' } as CSSProperties : undefined;
  const pullRefresh = () => {
    setRefreshKey((k) => k + 1);
    window.dispatchEvent(new CustomEvent('notifications:changed'));
  };

  const toggleTheme = () => {
    const next = themeMode === 'dark' ? 'light' : 'dark';
    setThemePreference(next);
    setThemeMode(next);
  };

  const renderSidebar = (collapsedMode: boolean, isMobileDrawer = false) => (
    <aside className={cx('flex h-full shrink-0 flex-col transition-[width] duration-200 border-r border-brand-900 bg-brand-800 text-white', collapsedMode ? 'w-[68px]' : 'w-60')}>
      <div className={cx('flex items-center justify-between py-4', collapsedMode ? 'flex-col gap-2 px-2' : 'gap-2.5 px-4')}>
        <div className="flex min-w-0 items-center gap-2.5">
          <img src="/bsc-logo-192.webp" alt="BSC Textiles" className="h-8 w-8 shrink-0 rounded-lg bg-white p-0.5 object-contain" />
          {!collapsedMode && (
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold leading-tight text-white">BSC Textiles</p>
              <p className="truncate text-[11px] text-white/75">{user.roleName}</p>
            </div>
          )}
        </div>
        <button
          type="button"
          className={cx('rounded-md p-1.5 text-white/75 hover:bg-white/10 hover:text-white', isMobileDrawer ? 'block' : 'hidden lg:block')}
          onClick={() => {
            if (isMobileDrawer) setMobileOpen(false);
            else setCollapsed((value) => !value);
          }}
          aria-label={isMobileDrawer ? 'Close navigation' : collapsedMode ? 'Expand navigation' : 'Collapse navigation'}
          title={isMobileDrawer ? 'Close navigation' : collapsedMode ? 'Expand navigation' : 'Collapse navigation'}
        >
          <Icon name={isMobileDrawer ? 'x' : 'menu'} size={16} />
        </button>
      </div>
      {!collapsedMode && (
        <div className="px-3 pb-3">
          <div className="relative">
            <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/60" />
            <input
              type="search"
              value={navSearch}
              onChange={(e) => setNavSearch(e.target.value)}
              placeholder="Search menu..."
              aria-label="Search navigation menu"
              className="w-full rounded-lg border border-white/15 bg-white/10 py-1.5 pl-8 pr-7 text-xs text-white placeholder-white/60 outline-none focus:border-white/40 focus:bg-white/15"
            />
            {navSearch && (
              <button
                type="button"
                onClick={() => setNavSearch('')}
                aria-label="Clear menu search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-white/70 hover:text-white"
              >
                <Icon name="x" size={13} />
              </button>
            )}
          </div>
        </div>
      )}
      <nav className="scroll-area flex-1 space-y-3 px-2.5 pb-4">
        {(() => {
          const q = navSearch.trim().toLowerCase();
          const filteredGroups = nav
            .map((group) => {
              const items = group.items.filter((item) => {
                if (!item.show) return false;
                if (!q) return true;
                if (item.label.toLowerCase().includes(q)) return true;
                return Boolean(item.tabs?.some((t) => t.label.toLowerCase().includes(q)));
              });
              return { group, items };
            })
            .filter(({ items }) => items.length > 0);

          if (filteredGroups.length === 0) {
            return !collapsedMode ? (
              <p className="px-2.5 py-2 text-xs text-white/60">No matching menu items</p>
            ) : null;
          }

          return filteredGroups.map(({ group, items }) => {
            const isGroupCollapsed = !collapsedMode && !q && Boolean(collapsedGroups[group.label]);
            return (
              <div key={group.label}>
                {!collapsedMode && (
                  <button
                    type="button"
                    onClick={() => setCollapsedGroups((prev) => ({ ...prev, [group.label]: !prev[group.label] }))}
                    className="flex w-full items-center justify-between px-2.5 pb-1.5 text-[11px] font-medium text-white/70 hover:text-white"
                  >
                    <span>{group.label}</span>
                    <span className="text-[10px] opacity-75">{isGroupCollapsed ? '▸' : '▾'}</span>
                  </button>
                )}
                {!isGroupCollapsed && (
                  <div className="space-y-0.5">
                    {items.map((item) => (
                      <Link
                        key={item.to}
                        to={item.to}
                        aria-current={current?.item === item ? 'page' : undefined}
                        title={collapsedMode ? item.label : undefined}
                        className={cx('nav-link', current?.item === item && 'nav-link-active', collapsedMode && 'justify-center px-2')}
                      >
                        <Icon name={item.icon} size={16} />
                        {!collapsedMode && <span className="flex-1 truncate" title={item.label}>{item.label}</span>}
                        {!collapsedMode && Boolean(item.badge) && <span className="rounded-full bg-amber-400 px-1.5 text-[11px] font-semibold tabular-nums text-ink-900">{item.badge}</span>}
                        {!collapsedMode && item.to === '/chat' && user && (
                          <span className="text-[11px] tabular-nums text-white/75">{onlineIds.length}</span>
                        )}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          });
        })()}
      </nav>
      <div className="border-t border-white/10 p-3 space-y-1">
        <Link
          to="/profile"
          title={collapsedMode ? 'View My Profile' : undefined}
          className={cx('flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-white/10', collapsedMode && 'justify-center')}
        >
          <Avatar name={user.fullName} src={user.photoUrl} size={34} />
          {!collapsedMode && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-white">{user.fullName}</p>
              <div className="flex items-center gap-1.5 text-[11px] text-white/75">
                <span className={cx('h-1.5 w-1.5 rounded-full shrink-0', currentPresence.dot)} />
                <span className="truncate">{currentPresence.label} · {user.employeeCode}</span>
              </div>
            </div>
          )}
        </Link>

        {!collapsedMode && (
          <div className="grid grid-cols-2 gap-1 pt-0.5">
            <button
              type="button"
              onClick={() => setPasswordModalOpen(true)}
              className="text-[11px] text-white/80 hover:text-white px-2 py-1 rounded hover:bg-white/10 text-left inline-flex items-center gap-1.5"
            >
              <Icon name="lock" size={13} />
              <span>Password</span>
            </button>
            <Link
              to="/notifications"
              className="text-[11px] text-white/80 hover:text-white px-2 py-1 rounded hover:bg-white/10 text-left inline-flex items-center gap-1.5"
            >
              <Icon name="bell" size={13} />
              <span>Alerts{unreadNotifications > 0 ? ` (${unreadNotifications})` : ''}</span>
            </Link>
          </div>
        )}

        {!collapsedMode && (
          <div className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-2 text-[11px] text-white/80">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">Data as of {formatTime(now)}</span>
              <button
                type="button"
                onClick={() => {
                  setNow(new Date().toISOString());
                  window.dispatchEvent(new CustomEvent('app:refresh'));
                }}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-white hover:bg-white/15"
                title="Refresh Data"
              >
                <Icon name="refresh" size={12} />
                <span>Refresh</span>
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setSignOutModalOpen(true)}
          title={collapsedMode ? 'Sign out' : undefined}
          className={cx('nav-link mt-1 w-full text-rose-300 hover:text-rose-100 hover:bg-rose-950/40', collapsedMode && 'justify-center px-2')}
        >
          <Icon name="logout" size={17} />
          {!collapsedMode && 'Sign out'}
        </button>
      </div>
    </aside>
  );

  return (
    <div className="app-shell relative flex min-h-screen bg-ink-100">
      {/* Carries the menu colour to the end of a long page, for full-page captures; the menu itself stays fixed to the window. */}
      <div aria-hidden className={cx('absolute inset-y-0 left-0 hidden bg-brand-800 lg:block', 'transition-[width] duration-200', collapsed ? 'lg:w-[68px]' : 'lg:w-60')} />
      <div className={cx('hidden lg:fixed lg:inset-y-0 lg:left-0 lg:flex transition-[width] duration-200', collapsed ? 'lg:w-[68px]' : 'lg:w-60')}>
        {renderSidebar(collapsed)}
      </div>

      {drawer.shown && (
        <div className={cx('fixed inset-0 z-40 flex lg:hidden', drawer.closing && 'is-closing')} role="dialog" aria-modal="true" aria-label="Navigation menu">
          <button type="button" className="backdrop-enter absolute inset-0 bg-ink-900/60" onClick={() => setMobileOpen(false)} aria-label="Close navigation" tabIndex={-1} />
          <div
            id="app-mobile-nav"
            ref={mobileDrawerRef}
            tabIndex={-1}
            className="drawer-enter relative z-10 h-full w-72 max-w-[85vw] bg-brand-800 outline-none safe-top safe-bottom [&>aside]:w-full"
          >
            {renderSidebar(false, true)}
          </div>
        </div>
      )}

      <div className={cx('flex min-w-0 flex-1 flex-col transition-[margin] duration-200', collapsed ? 'lg:ml-[68px]' : 'lg:ml-60')}>
        <header className="sticky top-0 z-30 border-b border-ink-200 bg-surface safe-top">
          <div className="flex h-14 items-center gap-3 px-4 sm:px-5">
            <button type="button" className={cx('btn-ghost btn-sm lg:hidden', isNative && 'hidden')} onClick={() => setMobileOpen(true)} aria-label="Open navigation" aria-expanded={mobileOpen} aria-controls="app-mobile-nav">
              <Icon name="menu" size={20} />
            </button>
            {/* On a phone the store list needs the room; the page has its own heading. */}
            <div className={cx('min-w-0', canSwitchLocation && !headFirst && 'max-sm:hidden')}>
              <p className="truncate text-sm font-semibold text-ink-900">{activeTitle}</p>
              <p className="hidden text-[11px] text-ink-400 sm:block">
                {displayDept} · {displayCode}
              </p>
            </div>

            {!headFirst && canAny('employees.view.team', 'employees.view.all') && (
              <form onSubmit={submitSearch} className="ml-auto hidden max-w-xs flex-1 md:block">
                <div className="relative">
                  <Icon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search employees…"
                    className="input pl-9 py-1.5 text-sm"
                    aria-label="Search employees"
                  />
                </div>
              </form>
            )}

            <div className="ml-auto flex min-w-0 items-center gap-1.5 md:ml-0">
              {canSwitchLocation && !headFirst ? (
                <select
                  aria-label="Active store location filter"
                  title="Filter all modules by store location"
                  className="input h-10 w-auto min-w-0 max-w-[170px] py-0 sm:h-8 sm:max-w-[190px] pl-2.5 pr-7 text-xs font-medium"
                  value={selectedLocationId}
                  onChange={(e) => setSelectedLocationId(e.target.value)}
                >
                  <option value="">All stores</option>
                  {availableLocations.map((loc) => (
                    <option key={loc.id} value={String(loc.id)}>
                      {loc.code} · {loc.name}
                    </option>
                  ))}
                </select>
              ) : selectedLocation ? (
                <span
                  className="hidden items-center gap-1 rounded-lg border border-ink-200 bg-ink-50 px-2.5 py-1 text-[11px] font-medium text-ink-700 sm:inline-flex"
                  title={`Scoped to ${selectedLocation.name}`}
                >
                  {selectedLocation.code} · {selectedLocation.name}
                </span>
              ) : null}
              <button
                type="button"
                onClick={toggleTheme}
                className="btn-ghost btn-sm rounded-lg"
                aria-label={themeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                title={themeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                <Icon name={themeMode === 'dark' ? 'sun' : 'moon'} size={16} />
              </button>
              <button
                type="button"
                onClick={connected || status === 'connecting' ? undefined : retry}
                disabled={connected || status === 'connecting'}
                className={cx(
                  'hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium sm:flex',
                  connected ? 'bg-emerald-50 text-emerald-700' : status === 'offline' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700',
                )}
                title={connected ? 'Realtime connected' : status === 'offline' ? 'Realtime unavailable — click to retry' : 'Connecting to realtime…'}
              >
                <span className={cx('h-1.5 w-1.5 rounded-full', connected ? 'bg-emerald-500' : status === 'offline' ? 'bg-red-500' : 'bg-amber-500')} />
                {connected ? 'Live' : status === 'offline' ? 'Offline · Retry' : 'Connecting'}
              </button>

              {/* On a phone the panel is as wide as the page: it opens from the header, not from the bell. */}
              <div className="sm:relative" ref={panelRef}>
                <button
                  type="button"
                  className="btn-ghost relative"
                  aria-label={unreadNotifications > 0 ? `Notifications (${unreadNotifications} unread)` : 'Notifications'}
                  aria-expanded={notificationsOpen}
                  aria-haspopup="true"
                  aria-controls="app-notifications-panel"
                  onClick={() => {
                    setNotificationsOpen((open) => !open);
                    if (notificationsOpen) setProfileOpen(false);
                    else void loadNotifications();
                  }}
                >
                  <Icon name="bell" size={19} />
                  {unreadNotifications > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                      {unreadNotifications > 9 ? '9+' : unreadNotifications}
                    </span>
                  )}
                </button>

                {notificationsOpen && (
                  <div id="app-notifications-panel" className="pop-enter absolute inset-x-2 top-full mt-2 overflow-hidden rounded-xl sm:left-auto sm:right-0 sm:w-[340px] border border-ink-200 bg-surface shadow-xl">
                    <div className="flex items-center justify-between border-b border-ink-200 px-4 py-2.5">
                      <p className="text-sm font-semibold">Notifications</p>
                      <button
                        type="button"
                        className="-my-2.5 min-h-11 text-xs font-medium text-brand-700 hover:underline disabled:opacity-50"
                        disabled={markingAllRead || unreadNotifications === 0}
                        onClick={async () => {
                          setMarkingAllRead(true);
                          try {
                            await api.post('/notifications/read-all');
                            setUnreadNotifications(0);
                            setNotifications((prev) => prev.map((item) => ({ ...item, read: true })));
                            toast.success('All notifications marked as read.');
                          } catch (error) {
                            toast.error(errorMessage(error));
                          } finally {
                            setMarkingAllRead(false);
                          }
                        }}
                      >
                        {markingAllRead ? 'Marking…' : 'Mark all read'}
                      </button>
                    </div>
                    <div className="max-h-[60vh] scroll-area sm:max-h-80">
                      {notificationError ? (
                        <div role="alert" className="p-4 text-sm text-red-600">
                          {notificationError}
                          <button type="button" className="btn-secondary mt-2" onClick={() => void loadNotifications()}>Retry</button>
                        </div>
                      ) : notificationsLoading ? (
                        <p role="status" className="p-4 text-sm text-ink-500">Loading notifications…</p>
                      ) : notifications.length === 0 ? (
                        <EmptyState compact title="No notifications yet" description="Activity assigned to you will appear here." />
                      ) : (
                        notifications.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className={cx('flex w-full gap-2 border-b border-ink-100 px-4 py-2.5 text-left hover:bg-ink-50', !item.read && 'bg-brand-50/50')}
                            onClick={async () => {
                              if (!item.read) {
                                try {
                                  await api.post(`/notifications/${item.id}/read`);
                                  setUnreadNotifications((prev) => Math.max(0, prev - 1));
                                  setNotifications((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, read: true } : entry)));
                                } catch (error) {
                                  toast.error(errorMessage(error));
                                }
                              }
                              setNotificationsOpen(false);
                              if (item.link) navigate(item.link);
                            }}
                          >
                            <span className={cx('mt-1 h-1.5 w-1.5 shrink-0 rounded-full', item.read ? 'bg-ink-300' : 'bg-brand-600')} />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center justify-between gap-1.5">
                                <span className="truncate text-sm font-medium text-ink-800">{item.title}</span>
                                {item.locationCode && (
                                  <span className="shrink-0 rounded px-1.5 py-0.2 text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                                    {item.locationCode}
                                  </span>
                                )}
                              </span>
                              {item.body && <span className="line-clamp-2 break-words text-xs text-ink-500">{item.body}</span>}
                              <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-400">
                                {item.senderName && <span>{item.senderName} ·</span>}
                                <span>{relativeTime(item.createdAt)}</span>
                              </span>
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                    <Link to="/notifications" className="block bg-ink-50 px-4 py-3.5 text-center text-xs font-medium text-brand-700 sm:py-2" onClick={() => setNotificationsOpen(false)}>
                      View notification centre
                    </Link>
                  </div>
                )}
              </div>

              <div className="relative" ref={profileRef}>
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-ink-100 transition-colors cursor-pointer"
                  aria-label="Account menu"
                  aria-expanded={profileOpen}
                  aria-haspopup="true"
                  aria-controls="app-profile-panel"
                  onClick={() => { setProfileOpen((open) => !open); if (!profileOpen) setNotificationsOpen(false); }}
                >
                  <div className="relative">
                    <Avatar name={displayName} src={user.photoUrl} size={32} />
                    <span className={cx('absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white', currentPresence.dot)} />
                  </div>
                  <span className="hidden text-left sm:block">
                    <span className="block max-w-[140px] truncate text-xs font-semibold text-ink-800">{displayName}</span>
                    <span className="block text-[11px] text-ink-400 truncate">
                      {user.locationCode ? `${user.locationCode} · ${currentPresence.label}` : currentPresence.label}
                    </span>
                  </span>
                </button>
                {profileOpen && (
                  <div
                    id="app-profile-panel"
                    className="pop-enter absolute right-0 mt-2 w-72 overflow-hidden rounded-xl border border-ink-200 bg-surface shadow-xl z-50"
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <div className="border-b border-ink-100 p-3.5 bg-ink-50/50">
                      <Link
                        to="/profile"
                        onClick={() => setProfileOpen(false)}
                        className="flex items-center gap-2.5 hover:opacity-90 transition-opacity cursor-pointer group"
                      >
                        <Avatar name={displayName} src={user.photoUrl} size={38} />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold text-ink-900 truncate group-hover:text-blue-600 transition-colors">{displayName}</p>
                          <p className="text-xs text-ink-500 truncate font-mono">{displayCode} · {displayEmail}</p>
                          <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                            <Badge tone="brand">{user.roleName}</Badge>
                            {user.locationName ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                <Icon name="map-pin" size={10} />
                                <span className="truncate max-w-[110px]">{user.locationCode ? `${user.locationCode} · ${user.locationName}` : user.locationName}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                                All Locations
                              </span>
                            )}
                            <span className={cx('inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border', currentPresence.color)}>
                              <span className={cx('h-1.5 w-1.5 rounded-full', currentPresence.dot)} />
                              {currentPresence.label}
                            </span>
                          </div>
                        </div>
                      </Link>

                      {/* Availability Status Selector */}
                      <div className="mt-3 pt-2.5 border-t border-ink-200/60" onMouseDown={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-between mb-2">
                          <label className="text-[10px] font-bold text-ink-500 uppercase tracking-wider">Set Availability Status</label>
                          <span className={cx('inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border', currentPresence.color)}>
                            <span className={cx('h-1.5 w-1.5 rounded-full', currentPresence.dot)} />
                            {currentPresence.label}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {AVAILABILITY_OPTIONS.map((opt) => {
                            const isSelected = presenceStatus === opt.key || (presenceStatus === 'inactive_today' && opt.key === 'inactive');
                            return (
                              <button
                                key={opt.key}
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  void updatePresence(opt.key);
                                }}
                                className={cx(
                                  'flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-left transition-all cursor-pointer border',
                                  isSelected
                                    ? 'bg-ink-900 text-white font-bold border-ink-900 shadow-xs'
                                    : 'bg-white text-ink-700 hover:bg-ink-50 border-ink-200/70 font-medium',
                                )}
                                title={opt.desc}
                              >
                                <span className={cx('h-2 w-2 rounded-full shrink-0', opt.dot)} />
                                <span className="truncate flex-1">{opt.label}</span>
                                {isSelected && (
                                  <Icon name="check" size={13} className="shrink-0 text-white" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="py-1">
                      <Link to="/profile" onClick={() => setProfileOpen(false)} className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-ink-700 hover:bg-ink-50 cursor-pointer transition">
                        <Icon name="user" size={16} className="text-ink-500" />
                        <span>View My Profile</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => { setProfileOpen(false); setPasswordModalOpen(true); }}
                        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-ink-700 hover:bg-ink-50 text-left cursor-pointer transition"
                      >
                        <Icon name="lock" size={16} className="text-ink-500" />
                        <span>Update Password</span>
                      </button>
                      <Link to="/notifications" onClick={() => setProfileOpen(false)} className="flex items-center justify-between px-4 py-2.5 text-sm font-medium text-ink-700 hover:bg-ink-50 cursor-pointer transition">
                        <div className="flex items-center gap-2.5">
                          <Icon name="bell" size={16} className="text-ink-500" />
                          <span>Notifications</span>
                        </div>
                        {unreadNotifications > 0 && (
                          <span className="rounded-full bg-brand-600 px-1.5 py-0.2 text-[10px] font-bold text-white">
                            {unreadNotifications}
                          </span>
                        )}
                      </Link>
                      <InstallAppButton onClose={() => setProfileOpen(false)} />
                    </div>

                    <div className="border-t border-ink-100 p-1.5">
                      <button
                        type="button"
                        onClick={() => { setProfileOpen(false); setSignOutModalOpen(true); }}
                        className="flex w-full items-center gap-2.5 px-3 py-2 text-sm font-semibold text-rose-600 hover:bg-rose-50 rounded-lg text-left cursor-pointer transition"
                      >
                        <Icon name="logout" size={16} />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        <OfflineBar />
        <NotificationPermissionBanner />

        <main className={cx('mx-auto w-full flex-1 overflow-x-clip px-4 py-4 sm:px-5 sm:py-5', location.pathname === '/mall/employee-records' ? 'max-w-[2200px]' : 'max-w-[1680px]', isNative ? 'pb-[calc(5rem+env(safe-area-inset-bottom))]' : headFirst && 'max-lg:pb-[calc(5rem+env(safe-area-inset-bottom))]')}>
          {pageTabs && (
            <nav aria-label={`${current!.item.label} pages`} className="no-print mb-4 flex flex-wrap gap-2">
              {pageTabs.map((page) => (
                <Link key={page.to} to={page.to} aria-current={page === current!.page ? 'page' : undefined}
                  className={cx('inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium transition-colors sm:min-h-9', page === current!.page ? 'border-brand-600 bg-brand-600 text-white' : 'border-ink-200 bg-surface text-ink-700 hover:border-brand-600')}>
                  {page.label}
                </Link>
              ))}
            </nav>
          )}
          {isNative ? (
            <PullToRefresh onRefresh={pullRefresh}>
              <ErrorBoundary key={`${refreshKey}-${locationVersion}`}>
                <NativePage path={location.pathname} style={cameFrom}><Suspense fallback={<PageLoading />}><Outlet /></Suspense></NativePage>
              </ErrorBoundary>
            </PullToRefresh>
          ) : (
            <ErrorBoundary key={`${location.pathname}-${locationVersion}`}>
              <div key={`${location.pathname}-${locationVersion}`} className="page-enter" style={cameFrom}>
                <Suspense fallback={<PageLoading />}><Outlet /></Suspense>
              </div>
            </ErrorBoundary>
          )}
        </main>
        {showTabBar && <BottomNav hideOnDesktop={!isNative} items={tabs} onMore={() => setMobileOpen(true)} moreBadge={tabs.some((t) => t.to === '/notifications') ? 0 : unreadNotifications} />}
        <footer hidden={isNative} className={cx('no-print ', headFirst && 'max-lg:hidden', ' border-t border-ink-200 px-4 py-3 text-center text-[11px] text-ink-400 sm:px-6')}>
          BSC Textiles Workforce, {new Date().getFullYear()}
        </footer>

        {/* Sign Out Confirmation Modal */}
        <Modal
          open={signOutModalOpen}
          onClose={() => setSignOutModalOpen(false)}
          title="Confirm Sign Out"
          description="Terminates your active authenticated session and records your departure."
          size="sm"
          footer={
            <div className="flex w-full items-center justify-end gap-2">
              <button type="button" className="btn-secondary btn-sm" onClick={() => setSignOutModalOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary btn-sm !bg-rose-600 hover:!bg-rose-700 !text-white !border-rose-600"
                onClick={async () => {
                  setSignOutModalOpen(false);
                  await logout({ keepNotifications: keepNotificationsOnSignOut });
                }}
              >
                Sign Out
              </button>
            </div>
          }
        >
          <div className="text-sm text-ink-700 space-y-2 py-1">
            <p>Are you sure you want to sign out from Workforce?</p>
            <p className="text-xs text-ink-500">
              • Your active monitoring session will be cleanly concluded.<br />
              • Any pending work logs will be synchronized with the server.<br />
              • To resume work later, you will need to sign in again.
            </p>
            <label className="mt-3 flex items-start gap-2 rounded-lg border border-ink-200 bg-ink-50 p-3 text-xs text-ink-700">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={keepNotificationsOnSignOut}
                onChange={(event) => setKeepNotificationsOnSignOut(event.target.checked)}
              />
              <span>
                <span className="block font-semibold text-ink-900">Keep call and message notifications on this device</span>
                Incoming calls will still ring here after you sign out. Message text is hidden until you sign in again.
                Turn this off on a shared device.
              </span>
            </label>
          </div>
        </Modal>

        {/* Update Password Modal */}
        <Modal
          open={passwordModalOpen}
          onClose={() => { if (!mustChangePassword) setPasswordModalOpen(false); }}
          title={mustChangePassword ? 'Set a new password' : 'Update Password'}
          description={mustChangePassword
            ? 'You signed in with a temporary password from HR or an administrator. Choose your own password to continue. Enter the temporary password as the current password.'
            : 'Change your account password securely. All active sessions will be signed out.'}
          size="md"
          footer={null}
        >
          <form onSubmit={handlePasswordSubmit} className="space-y-4 py-1">
            <Field label="Current password" required>
              <div className="relative">
                <input
                  className="input pr-10"
                  type={showCurrentPassword ? 'text' : 'password'}
                  value={passwordForm.currentPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, currentPassword: e.target.value })}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowCurrentPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700 p-1 rounded"
                  title={showCurrentPassword ? 'Hide password' : 'Show password'}
                >
                  <Icon name={showCurrentPassword ? 'eyeOff' : 'eye'} size={18} />
                </button>
              </div>
            </Field>
            <Field label="New password" hint="At least 10 characters with upper, lower, number and symbol." required>
              <div className="relative">
                <input
                  className="input pr-10"
                  type={showNewPassword ? 'text' : 'password'}
                  minLength={10}
                  value={passwordForm.newPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, newPassword: e.target.value })}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700 p-1 rounded"
                  title={showNewPassword ? 'Hide password' : 'Show password'}
                >
                  <Icon name={showNewPassword ? 'eyeOff' : 'eye'} size={18} />
                </button>
              </div>
            </Field>
            <Field label="Confirm new password" required>
              <div className="relative">
                <input
                  className="input pr-10"
                  type={showConfirmNewPassword ? 'text' : 'password'}
                  minLength={10}
                  value={passwordForm.confirmPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmNewPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700 p-1 rounded"
                  title={showConfirmNewPassword ? 'Hide password' : 'Show password'}
                >
                  <Icon name={showConfirmNewPassword ? 'eyeOff' : 'eye'} size={18} />
                </button>
              </div>
            </Field>
            {passwordForm.confirmPassword && (
              <div>
                {passwordForm.newPassword === passwordForm.confirmPassword ? (
                  <p className="text-xs font-medium text-emerald-600 flex items-center gap-1">✓ Passwords match</p>
                ) : (
                  <p className="text-xs font-medium text-red-600 flex items-center gap-1">✕ Passwords do not match</p>
                )}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-ink-100">
              {mustChangePassword ? (
                <button type="button" className="btn-secondary btn-sm" onClick={() => void logout()} disabled={passwordBusy}>
                  Sign out
                </button>
              ) : (
                <button type="button" className="btn-secondary btn-sm" onClick={() => setPasswordModalOpen(false)} disabled={passwordBusy}>
                  Cancel
                </button>
              )}
              <button type="submit" className="btn-primary btn-sm" disabled={passwordBusy}>
                {passwordBusy ? 'Updating…' : 'Update Password'}
              </button>
            </div>
          </form>
        </Modal>
      </div>
    </div>
  );
}
