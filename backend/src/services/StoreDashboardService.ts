import { query, queryOne } from '../db/index.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { idsFilterSql, visibleEmployeeIds } from '../lib/scope.js';
import { AttendanceRegisterService, type EffectiveStatus } from './AttendanceRegisterService.js';
import type { AuthUser } from './AuthService.js';
import { canSeeConsolidated, ConsolidatedEodService } from './ConsolidatedEodService.js';
import { DepartmentAttendanceService } from './DepartmentAttendanceService.js';
import { DepartmentIssueQueryService } from './DepartmentIssueQueryService.js';
import { EmployeeRequestService } from './EmployeeRequestService.js';
import { LeaveService } from './LeaveService.js';
import { ShiftChangeService } from './ShiftChangeService.js';
import { canViewStock, StockTransferService } from './StockTransferService.js';
import { TaskService } from './TaskService.js';

/**
 * The first page of a manager: what waits for them, how each store is doing today, and
 * which departments still have work open. Every number comes from the service behind the
 * page it links to, so the counts and the permissions are the same on both.
 */

interface Counts { staff: number; atWork: number; half: number; absent: number; leave: number; off: number; notMarked: number }
const empty = (): Counts => ({ staff: 0, atWork: 0, half: 0, absent: 0, leave: 0, off: 0, notMarked: 0 });
const COLUMN: Record<EffectiveStatus, keyof Counts> = {
  present: 'atWork', holiday_present: 'atWork', half_day: 'atWork', on_duty: 'atWork',
  absent: 'absent', on_leave: 'leave', weekly_off: 'off', holiday: 'off', not_marked: 'notMarked',
};

export class StoreDashboardService {
  static async get(user: AuthUser) {
    if (!canSeeConsolidated(user)) throw ApiError.forbidden('This dashboard is for managers.');
    const date = today();
    const can = (...perms: string[]) => user.permissions.includes('*') || perms.some((p) => user.permissions.includes(p));

    const [attendance, eod, issues, shifts, leave, scope, stock, overdue, toVerify, people, moves] = await Promise.all([
      AttendanceRegisterService.countsByDepartment(user, date),
      ConsolidatedEodService.getDashboard(user, { date }),
      DepartmentIssueQueryService.getDashboardAndEod(user, { date }),
      ShiftChangeService.list(user),
      can('leave.view.all', 'leave.view.team') ? LeaveService.list(user, { scope: can('leave.view.all') ? 'all' : 'team', pageSize: 100 }) : null,
      DepartmentAttendanceService.resolveScopeContext(user),
      canViewStock(user) ? StockTransferService.summary(user, {}) : null,
      TaskService.list(user, { view: 'all', overdueOnly: true, pageSize: 5 }),
      TaskService.list(user, { view: 'all', status: 'pending_approval', pageSize: 5 }),
      can('employees.approve', 'employees.manage') ? this.newPeople(user) : 0,
      EmployeeRequestService.list(user),
    ]);
    const corrections = scope.canApproveCorrections ? (await DepartmentAttendanceService.listCorrections(user, { status: 'pending' })).length : 0;
    const leaveWaiting = (leave?.items ?? []).filter((l) => l.canApproveHr || l.canApproveManager).length;

    const waiting = [
      { key: 'critical', label: 'Critical issues open', count: issues.escalations.critical, to: '/department-issues?tab=issues', urgent: true },
      { key: 'queries', label: 'Questions from departments', count: issues.escalations.openQueries, to: '/department-issues?tab=queries', urgent: false },
      { key: 'leave', label: 'Leave requests to decide', count: leaveWaiting, to: '/approvals?kind=leave', urgent: false },
      { key: 'shifts', label: 'Shift changes to approve', count: shifts.requests.filter((r) => r.canReview).length, to: '/approvals?kind=shift', urgent: false },
      { key: 'moves', label: 'Employee requests from heads', count: moves.requests.filter((r) => r.canDecide).length, to: '/approvals?kind=employee', urgent: false },
      { key: 'corrections', label: 'Attendance corrections to approve', count: corrections, to: '/approvals?kind=correction', urgent: false },
      { key: 'people', label: 'New employees to approve', count: people, to: '/admin/employees', urgent: false },
      { key: 'verify', label: 'Finished tasks to check', count: toVerify.total, to: '/tasks?view=all&status=pending_approval', urgent: false },
      { key: 'overdue', label: 'Tasks past their date', count: overdue.total, to: '/tasks?view=all&overdue=true', urgent: true },
      { key: 'parcels', label: `Parcels on the way for more than ${stock?.lateDays ?? 0} days`, count: stock?.cards.late.transfers ?? 0, to: '/department-stock?tab=transfers', urgent: true },
    ].filter((w) => w.count > 0);

    const total = empty();
    const stores = new Map<number, Counts & { id: number; name: string; reportsIn: number; departments: number; openIssues: number }>();
    const store = (id: number, name: string) => {
      const found = stores.get(id) ?? { id, name, ...empty(), reportsIn: 0, departments: 0, openIssues: 0 };
      stores.set(id, found);
      return found;
    };
    const byDepartment = new Map<number, Counts>();
    for (const r of attendance) {
      const column = COLUMN[r.status];
      const rows: Counts[] = [total];
      if (r.locationId !== null) rows.push(store(r.locationId, r.locationName ?? ''));
      if (r.departmentId !== null) {
        if (!byDepartment.has(r.departmentId)) byDepartment.set(r.departmentId, empty());
        rows.push(byDepartment.get(r.departmentId)!);
      }
      // A half day is also at work; it is shown on its own as well.
      for (const c of rows) { c.staff += r.count; c[column] += r.count; if (r.status === 'half_day') c.half += r.count; }
    }

    // A department without employees has nobody to mark and nobody to write its report.
    const working = eod.departments.filter((d) => (byDepartment.get(d.departmentId)?.staff ?? 0) > 0);
    const reportIn = (status: string) => status !== 'not_submitted' && status !== 'draft';
    for (const d of eod.departments) {
      const s = store(d.locationId, d.locationName);
      if (working.includes(d)) { s.departments += 1; if (reportIn(d.eodStatus)) s.reportsIn += 1; }
    }

    // Counted from the issues page's own list: some issues name a store but no department.
    for (const i of issues.eod.unresolvedIssues) if (i.locationId !== null) store(i.locationId, i.locationName ?? '').openIssues += 1;

    const open = working
      .map((d) => ({
        id: d.departmentId, name: d.departmentName, locationId: d.locationId, storeName: d.locationName,
        staff: byDepartment.get(d.departmentId)!.staff, notMarked: byDepartment.get(d.departmentId)!.notMarked, reportIn: reportIn(d.eodStatus),
      }))
      .filter((d) => d.notMarked > 0 || !d.reportIn)
      .sort((a, b) => b.notMarked - a.notMarked || a.storeName.localeCompare(b.storeName) || a.name.localeCompare(b.name));
    const heads = await this.headNames(open.map((d) => d.id));

    return {
      date,
      waiting,
      total: { ...total, reportsIn: working.filter((d) => reportIn(d.eodStatus)).length, departments: working.length },
      stores: [...stores.values()].filter((s) => s.staff > 0 || s.openIssues > 0).sort((a, b) => a.name.localeCompare(b.name)),
      openDepartments: open.map((d) => ({ ...d, headName: heads.get(d.id) ?? null })),
    };
  }

  /** Registrations nobody has approved yet, in the stores this user sees. */
  private static async newPeople(user: AuthUser): Promise<number> {
    const scope = idsFilterSql(await visibleEmployeeIds(user, 'employees'), 'e.id');
    const row = await queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM employees e WHERE e.status IN ('pending_approval','pending_verification')${scope.clause}`, scope.params);
    return Number(row?.n ?? 0);
  }

  private static async headNames(departmentIds: number[]): Promise<Map<number, string>> {
    if (departmentIds.length === 0) return new Map();
    const rows = await query<{ id: number; name: string }>(
      `SELECT sa.department_id AS id, GROUP_CONCAT(DISTINCT e.full_name ORDER BY e.full_name SEPARATOR ', ') AS name
       FROM supervisor_assignments sa JOIN employees e ON e.id = sa.employee_id AND e.status = 'active'
       WHERE sa.is_active = 1 AND sa.scope_type = 'department' AND sa.department_id IN (${departmentIds.map(() => '?').join(',')})
       GROUP BY sa.department_id`,
      departmentIds,
    );
    return new Map(rows.map((r) => [Number(r.id), String(r.name)]));
  }
}
