import { query } from '../db/index.js';
import { toIso } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { DepartmentAttendanceService } from './DepartmentAttendanceService.js';
import { EmployeeRequestService } from './EmployeeRequestService.js';
import { LeaveService } from './LeaveService.js';
import { ShiftChangeService } from './ShiftChangeService.js';
/**
 * Everything that waits for this person's yes or no, in one list.
 * Each kind is listed and decided by its own service, so the rules are the same here and there.
 */
export const APPROVAL_KINDS = ['leave', 'shift', 'employee', 'correction'];
const plainStatus = (s) => (s ? s.replace(/_/g, ' ').replace(/^on leave$/, 'leave') : null);
async function leaveRows(user) {
    const can = (p) => user.permissions.includes('*') || user.permissions.includes(p);
    if (!can('leave.approve.manager') && !can('leave.approve.hr'))
        return [];
    const { items } = await LeaveService.list(user, { scope: can('leave.view.all') ? 'all' : 'team', pageSize: 100 });
    return items.filter((l) => l.canApproveManager || l.canApproveHr);
}
export class ApprovalsService {
    static async list(user) {
        const [leave, shifts, requests, scope] = await Promise.all([
            leaveRows(user), ShiftChangeService.list(user), EmployeeRequestService.list(user), DepartmentAttendanceService.resolveScopeContext(user),
        ]);
        const corrections = scope.canApproveCorrections ? await DepartmentAttendanceService.listCorrections(user, { status: 'pending' }) : [];
        const none = { from: null, to: null, dates: null, days: null, documentFileId: null, sentTo: null, resignation: false };
        const items = [
            ...leave.map((l) => ({
                ...none, kind: 'leave', id: l.id, employeeId: l.employeeId, employeeName: l.employeeName, employeeCode: l.employeeCode, place: l.departmentName,
                title: l.requestKind === 'weekly_off' ? 'Weekly off' : l.requestKind === 'half_day' ? 'Half-day leave' : l.leaveType,
                dates: [String(l.startDate).slice(0, 10), String(l.endDate).slice(0, 10)], days: l.days, reason: l.reason || null, askedBy: null, createdAt: toIso(l.createdAt), documentFileId: l.documentFileId,
            })),
            ...shifts.requests.filter((r) => r.canReview).map((r) => ({
                ...none, kind: 'shift', id: r.id, employeeId: r.employeeId, employeeName: r.employeeName, employeeCode: r.employeeCode, place: r.departmentName,
                title: 'Shift change', from: r.fromShift, to: r.toShift, reason: r.reason, askedBy: r.requestedByName, createdAt: r.createdAt,
            })),
            ...requests.requests.filter((r) => r.canDecide).map((r) => ({
                ...none, kind: 'employee', id: r.id, employeeId: r.employeeId, employeeName: r.employeeName, employeeCode: r.employeeCode, place: r.kind === 'resign' ? r.from : r.storeName,
                title: r.kind === 'resign' ? 'Resignation' : 'Move to another department', from: r.kind === 'resign' ? null : r.from, to: r.to,
                dates: r.lastDay ? [r.lastDay, r.lastDay] : null, reason: r.reason, askedBy: r.requestedByName, createdAt: r.createdAt, resignation: r.kind === 'resign',
            })),
            ...corrections.map((c) => ({
                ...none, kind: 'correction', id: c.id, employeeId: c.employeeId, employeeName: c.employeeName, employeeCode: c.employeeCode, place: c.sectionName ?? c.departmentName,
                title: 'Attendance correction', to: plainStatus(c.requestedStatus), dates: [c.workDate, c.workDate], reason: c.reason, askedBy: c.requestedByName, createdAt: toIso(c.createdAt),
            })),
        ];
        if (items.length > 0) {
            const sent = await query('SELECT kind, request_id, sent_to FROM request_escalations WHERE request_id IN (?) ORDER BY step', [items.map((i) => i.id)]);
            for (const i of items)
                i.sentTo = sent.filter((s) => Number(s.request_id) === i.id && (s.kind === i.kind || (i.kind === 'leave' && s.kind.startsWith('leave_')))).at(-1)?.sent_to || null;
        }
        // The one that waits longest is first.
        return { items: items.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))) };
    }
    static async decide(user, kind, id, input, context = {}) {
        const note = input.note?.trim() || null;
        if (!input.approve && !note)
            throw ApiError.badRequest('Say why you do not approve, so they know.');
        if (kind === 'shift')
            await ShiftChangeService.review(user, id, { approve: input.approve, note }, context.ip);
        else if (kind === 'employee')
            await EmployeeRequestService.review(user, id, { approve: input.approve, note }, context.ip);
        else if (kind === 'correction')
            await DepartmentAttendanceService.reviewCorrection(user, id, { approve: input.approve, note }, context.ip);
        else {
            const row = (await leaveRows(user)).find((l) => l.id === id);
            if (!row)
                throw ApiError.conflict('This leave request is already decided, or it is not yours to decide.');
            // Somebody who holds both steps decides once.
            const stages = [row.canApproveManager && 'manager', row.canApproveHr && 'hr'].filter(Boolean);
            for (const stage of input.approve ? stages : stages.slice(0, 1))
                await LeaveService.decide(id, user, { approve: input.approve, note: note ?? undefined, stage }, context);
            // The other step may still wait for somebody else.
            const [left] = await query('SELECT status FROM leave_requests WHERE id = ?', [id]);
            return { done: ['approved', 'rejected'].includes(left.status) };
        }
        return { done: true };
    }
}
//# sourceMappingURL=ApprovalsService.js.map