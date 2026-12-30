import { query } from '../db/index.js';
import { toIso } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import type { AuthUser } from './AuthService.js';
import { DepartmentAttendanceService } from './DepartmentAttendanceService.js';
import { EmployeeRequestService } from './EmployeeRequestService.js';
import { LeaveService } from './LeaveService.js';
import { ShiftChangeService } from './ShiftChangeService.js';
import { isSupply, SupportRequestService, type SupportKind } from './SupportRequestService.js';

/**
 * Everything that waits for this person's yes or no, in one list.
 * Each kind is listed and decided by its own service, so the rules are the same here and there.
 */

export const APPROVAL_KINDS = ['leave', 'support', 'shift', 'employee', 'correction'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export interface Approval {
  kind: ApprovalKind; id: number; employeeId: number; employeeName: string; employeeCode: string; place: string | null;
  title: string; from: string | null; to: string | null; dates: [string, string] | null; days: number | null; reason: string | null;
  askedBy: string | null; createdAt: string | null; sentTo: string | null; documentFileId: number | null; resignation: boolean;
  /** Leave needs two answers; who already said yes and who is still to come. */
  steps: { who: string; state: string }[];
  support: SupportKind | null; items: { name: string; quantity: number }[]; urgent: boolean;
}

const plainStatus = (s: string | null) => (s ? s.replace(/_/g, ' ').replace(/^on leave$/, 'leave') : null);

type LeaveRow = Awaited<ReturnType<typeof LeaveService.list>>['items'][number];
async function leaveRows(user: AuthUser): Promise<LeaveRow[]> {
  const can = (p: string) => user.permissions.includes('*') || user.permissions.includes(p);
  if (!can('leave.approve.manager') && !can('leave.approve.hr')) return [];
  const { items } = await LeaveService.list(user, { scope: can('leave.view.all') ? 'all' : 'team', pageSize: 500, waiting: true });
  return items.filter((l) => l.canApproveManager || l.canApproveHr);
}

export class ApprovalsService {
  static async list(user: AuthUser): Promise<{ items: Approval[] }> {
    const [leave, shifts, requests, scope, support] = await Promise.all([
      leaveRows(user), ShiftChangeService.list(user), EmployeeRequestService.list(user), DepartmentAttendanceService.resolveScopeContext(user), SupportRequestService.list(user),
    ]);
    const corrections = scope.canApproveCorrections ? await DepartmentAttendanceService.listCorrections(user, { status: 'pending' }) : [];
    const none = { from: null, to: null, dates: null, days: null, documentFileId: null, sentTo: null, resignation: false, steps: [], support: null, items: [], urgent: false };
    const items: Approval[] = [
      ...leave.map((l) => ({
        ...none, kind: 'leave' as const, id: l.id, employeeId: l.employeeId, employeeName: l.employeeName, employeeCode: l.employeeCode, place: l.departmentName,
        title: l.requestKind === 'weekly_off' ? 'Weekly off' : l.requestKind === 'half_day' ? 'Half-day leave' : l.leaveType,
        dates: [String(l.startDate).slice(0, 10), String(l.endDate).slice(0, 10)] as [string, string], days: l.days, reason: l.reason || null, askedBy: null, createdAt: toIso(l.createdAt), documentFileId: l.documentFileId,
        steps: [{ who: 'Head or manager', state: l.managerStatus }, { who: 'HR', state: l.hrStatus }],
      })),
      ...support.requests.filter((r) => r.myTurn).map((r) => ({
        ...none, kind: 'support' as const, id: r.id, employeeId: r.raisedById, employeeName: r.raisedBy, employeeCode: r.raisedByCode, place: r.unitName ?? r.storeName,
        title: r.purchase ? (r.kind === 'housekeeping' ? 'Buy housekeeping materials' : 'Buy stationery') : { stationery: 'Stationery', bags: 'Carry bags', housekeeping: 'Housekeeping materials', maintenance: 'Maintenance', hr: 'Question to HR' }[r.kind],
        reason: [r.items.length > 0 && isSupply(r.kind) ? null : r.subject, r.details].filter(Boolean).join('. ') || null, askedBy: null, createdAt: r.createdAt, sentTo: r.sentTo, support: r.kind, items: r.items, urgent: r.urgent,
      })),
      ...shifts.requests.filter((r) => r.canReview).map((r) => ({
        ...none, kind: 'shift' as const, id: r.id, employeeId: r.employeeId, employeeName: r.employeeName, employeeCode: r.employeeCode, place: r.departmentName,
        title: 'Shift change', from: r.fromShift, to: r.toShift, reason: r.reason, askedBy: r.requestedByName, createdAt: r.createdAt,
      })),
      ...requests.requests.filter((r) => r.canDecide).map((r) => ({
        ...none, kind: 'employee' as const, id: r.id, employeeId: r.employeeId, employeeName: r.employeeName, employeeCode: r.employeeCode, place: r.kind === 'resign' ? r.from : r.storeName,
        title: r.kind === 'resign' ? 'Resignation' : 'Move to another department', from: r.kind === 'resign' ? null : r.from, to: r.to,
        dates: r.lastDay ? [r.lastDay, r.lastDay] as [string, string] : null, reason: r.reason, askedBy: r.requestedByName, createdAt: r.createdAt, resignation: r.kind === 'resign',
      })),
      ...corrections.map((c) => ({
        ...none, kind: 'correction' as const, id: c.id, employeeId: c.employeeId, employeeName: c.employeeName, employeeCode: c.employeeCode, place: c.sectionName ?? c.departmentName,
        title: 'Attendance correction', to: plainStatus(c.requestedStatus), dates: [c.workDate, c.workDate] as [string, string], reason: c.reason, askedBy: c.requestedByName, createdAt: toIso(c.createdAt),
      })),
    ];
    if (items.length > 0) {
      const sent = await query<{ kind: string; request_id: number; sent_to: string }>('SELECT kind, request_id, sent_to FROM request_escalations WHERE request_id IN (?) ORDER BY step', [items.map((i) => i.id)]);
      for (const i of items) if (i.kind !== 'support') i.sentTo = sent.filter((s) => Number(s.request_id) === i.id && (s.kind === i.kind || (i.kind === 'leave' && s.kind.startsWith('leave_')))).at(-1)?.sent_to || null;
    }
    // Urgent ones first, then the one that waits longest.
    return { items: items.sort((a, b) => Number(b.urgent) - Number(a.urgent) || String(a.createdAt).localeCompare(String(b.createdAt))) };
  }

  static async decide(user: AuthUser, kind: ApprovalKind, id: number, input: { approve: boolean; note?: string | null }, context: { ip?: string; userAgent?: string } = {}): Promise<{ done: boolean }> {
    const note = input.note?.trim() || null;
    if (!input.approve && !note) throw ApiError.badRequest('Say why you do not approve, so they know.');
    // Accepted means somebody takes care of it; handing over is ticked off on the Requests page.
    if (kind === 'support') await SupportRequestService.answer(user, id, { status: input.approve ? 'in_progress' : 'declined', note }, context.ip, true);
    else if (kind === 'shift') await ShiftChangeService.review(user, id, { approve: input.approve, note }, context.ip);
    else if (kind === 'employee') await EmployeeRequestService.review(user, id, { approve: input.approve, note }, context.ip);
    else if (kind === 'correction') await DepartmentAttendanceService.reviewCorrection(user, id, { approve: input.approve, note }, context.ip);
    else {
      const row = (await leaveRows(user)).find((l) => l.id === id);
      if (!row) throw ApiError.conflict('This leave request is already decided, or it is not yours to decide.');
      // Somebody who holds both steps decides once.
      const stages = [row.canApproveManager && 'manager', row.canApproveHr && 'hr'].filter(Boolean) as ('manager' | 'hr')[];
      for (const stage of input.approve ? stages : stages.slice(0, 1)) await LeaveService.decide(id, user, { approve: input.approve, note: note ?? undefined, stage }, context);
      // The other step may still wait for somebody else.
      const [left] = await query<{ status: string }>('SELECT status FROM leave_requests WHERE id = ?', [id]);
      return { done: ['approved', 'rejected'].includes(left.status) };
    }
    return { done: true };
  }
}
