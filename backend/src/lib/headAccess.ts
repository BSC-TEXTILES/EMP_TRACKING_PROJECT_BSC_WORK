/**
 * What a section or department head can do.
 * A head works with their own team only, so whatever else their role would allow is left out while
 * they are signed in, on every page and every request. Somebody who also runs the store, HR or the
 * system keeps their full access and only gets My Section on top.
 */

/** Leave is decided by the heads, the store's managers and HR. A Junior Admin Manager only asks for their own. */
const NO_LEAVE_DUTY = new Set(['junior_admin_manager']);
export const decidesNoLeave = (roleSlug: string): boolean => NO_LEAVE_DUTY.has(roleSlug);
const OWN_LEAVE = new Set(['leave.apply', 'leave.view.own']);

/** Any of these means the person administers more than a department. */
const ADMIN_PERMISSIONS = [
  '*', 'admin.dashboard', 'employees.manage', 'employees.view.all', 'org.manage', 'locations.manage', 'locations.view.all',
  'hierarchy.manage', 'roles.manage', 'settings.manage', 'groups.manage', 'attendance.view.all', 'reports.view.all',
];

export const HEAD_PERMISSIONS = new Set([
  // Themselves
  'dashboard.view', 'attendance.view.own', 'tasks.view.own', 'reports.view.own', 'leave.apply', 'leave.view.own', 'employees.view.own',
  'activity.view.own', 'kpi.view.own', 'meetings.create', 'chat.use', 'calls.view', 'calls.make', 'calls.receive', 'calls.history',
  'tickets.create', 'tickets.view.own', 'issues.create', 'issues.view.own', 'issues.escalate', 'issues.reopen',
  // Their team
  'employees.view.team', 'attendance.view.team', 'attendance.manage', 'attendance.corrections.approve',
  'tasks.view.team', 'tasks.create', 'tasks.assign', 'tasks.approve', 'leave.view.team', 'leave.approve.manager',
  // Their department
  'stock.view', 'stock.manage', 'audit.conduct', 'audit.verify', 'sop.verify',
]);

/** The department_head role is a management role elsewhere; as head of a unit it works like every other head. */
const HEAD_LEVEL = 39;

export function headAccess(input: { isHead: boolean; roleSlug: string; roleLevel: number; permissions: string[]; biller?: boolean }): { headView: boolean; roleLevel: number; permissions: string[] } {
  const { roleSlug, roleLevel } = input;
  let permissions = decidesNoLeave(roleSlug) ? input.permissions.filter((p) => !p.startsWith('leave.') || OWN_LEAVE.has(p)) : input.permissions;
  // Stock is not the work of a biller (lib/billing.ts).
  if (input.biller) permissions = permissions.filter((p) => !p.startsWith('stock.'));
  const departmentHead = roleSlug === 'department_head';
  // The Junior Admin Manager role sees the attendance of its store; as head of a unit it works like every other head.
  const administers = permissions.some((p) => ADMIN_PERMISSIONS.includes(p) && !(roleSlug === 'junior_admin_manager' && p === 'attendance.view.all'));
  if (!input.isHead || !(roleLevel < 40 || departmentHead) || administers) {
    return { headView: false, roleLevel, permissions };
  }
  const allowed = permissions.filter((p) => HEAD_PERMISSIONS.has(p) || p.startsWith('billing.'));
  // Every head uploads the bills of their own section (BillingService.billScope).
  allowed.push('billing.view', 'billing.create');
  // This role marks attendance and stock through its level, which is lowered here.
  if (departmentHead) allowed.push('attendance.manage', ...(input.biller ? [] : ['stock.view', 'stock.manage']));
  // Every head can write down work for their own people; who those are is checked with each task.
  allowed.push('tasks.create', 'tasks.assign');
  return { headView: true, roleLevel: Math.min(roleLevel, HEAD_LEVEL), permissions: [...new Set(allowed)].sort() };
}

/** Pages of HR and management that ask for "sees a team", which a head also does. */
const CLOSED_TO_HEADS = /^\/api\/(?:(?:hr\/)?travel|hr\/dashboard|activity\/(?:employees-tracking|employee|export|live-devices)|analytics|exports|groups|projects|collections|consolidated-eod|whatsapp-eod)(?:\/|\?|$)/;

export const closedToHeads = (url: string): boolean => CLOSED_TO_HEADS.test(url);

const REQUEST_DECIDERS = new Set(['super_admin', 'data_analyst', 'store_manager', 'assistant_store_manager']);
/** A head's requests go to the next roles: the store's managers, the Data Analyst (also by designation) and the Super Admin. */
export const decidesEmployeeRequests = (user: { roleSlug: string; designationTitle?: string | null }): boolean =>
  REQUEST_DECIDERS.has(user.roleSlug) || user.designationTitle?.trim().toLowerCase() === 'data analyst';

const WORK_VIEWERS = new Set(['super_admin', 'company_owner', 'general_manager', 'store_manager', 'assistant_store_manager', 'floor_operations_manager', 'hr_manager', 'hr', 'data_analyst']);
/** Who may follow what the heads and the Junior Admin Managers of their stores do. Department heads see their own section heads. */
export const followsHeads = (user: { roleSlug: string; permissions: string[]; designationTitle?: string | null }): boolean =>
  WORK_VIEWERS.has(user.roleSlug) || decidesEmployeeRequests(user) || user.permissions.includes('*');

const LOCATION_VIEWERS = new Set(['super_admin', 'company_owner', 'general_manager', 'store_manager', 'assistant_store_manager', 'hr_manager']);
/** Who may see where heads are while they are on duty. */
export const seesHeadLocations = (user: { roleSlug: string }): boolean => LOCATION_VIEWERS.has(user.roleSlug);
