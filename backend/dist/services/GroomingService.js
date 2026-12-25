import { query, queryOne, transaction, txExecute, txQuery } from '../db/index.js';
import { getSettings, recordAudit } from '../lib/audit.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, visibleEmployeeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import { isEmployeeOnlyUser } from './MallOperationsService.js';
const DEFAULT_POLICIES = [
    { item_key: 'hair_tied', item_label: 'Hair Tied', gender: 'female' },
    { item_key: 'shoes', item_label: 'Shoes', gender: null },
    { item_key: 'decent_dress', item_label: 'Decent Dress', gender: null },
    { item_key: 'no_phone', item_label: 'No Phone', gender: null },
    { item_key: 'no_chocolate', item_label: 'No Chocolate', gender: null },
].map((p) => ({ ...p, location_id: null, department_id: null, section_id: null, designation_id: null }));
export async function loadGroomingPolicies() {
    const rows = await query(`SELECT location_id, department_id, section_id, designation_id, gender, item_key, item_label
     FROM grooming_checklist_policies WHERE is_active = 1 ORDER BY sort_order ASC, id ASC`).catch(() => []);
    return rows.length > 0 ? rows : DEFAULT_POLICIES;
}
/** Items that apply to this employee, in display order, one per item key. */
export function applicableItems(policies, emp) {
    const seen = new Set();
    const out = [];
    for (const p of policies) {
        if (p.location_id && Number(p.location_id) !== Number(emp.location_id))
            continue;
        if (p.department_id && Number(p.department_id) !== Number(emp.department_id))
            continue;
        if (p.section_id && Number(p.section_id) !== Number(emp.section_id))
            continue;
        if (p.designation_id && Number(p.designation_id) !== Number(emp.designation_id))
            continue;
        // A gender-specific item never applies when gender is unknown: no guessing.
        if (p.gender && p.gender !== emp.gender)
            continue;
        if (seen.has(p.item_key))
            continue;
        seen.add(p.item_key);
        out.push({ key: p.item_key, label: p.item_label });
    }
    return out;
}
/** N/A items leave the denominator; anything not checked and not N/A is pending. */
export function computeCompliance(items) {
    const checked = items.filter((i) => i.status === 'completed').length;
    const notApplicable = items.filter((i) => i.status === 'not_applicable').length;
    const applicable = items.length - notApplicable;
    const pending = applicable - checked;
    const isCompliant = applicable > 0 && pending === 0;
    return { checked, applicable, pending, notApplicable, isCompliant, label: `${checked}/${applicable} ${isCompliant ? 'Compliant' : 'Pending'}` };
}
/** Saved grooming rows for these employees on this date, keyed by employee then item. */
export async function loadSavedItems(employeeIds, date) {
    const out = new Map();
    if (employeeIds.length === 0)
        return out;
    const rows = await query(`SELECT g.employee_id, g.item_key, g.status, g.checked_at, g.remarks, g.source, cb.full_name AS checked_by_name
     FROM employee_grooming_checklists g
     LEFT JOIN employees cb ON cb.id = g.checked_by
     WHERE g.work_date = ? AND g.employee_id IN (${employeeIds.map(() => '?').join(',')})`, [date, ...employeeIds]).catch(() => []);
    for (const r of rows) {
        const id = Number(r.employee_id);
        if (!out.has(id))
            out.set(id, new Map());
        out.get(id).set(r.item_key, r);
    }
    return out;
}
/** Applicable items merged with what was saved; unsaved items are Pending. */
export function buildItems(applicable, saved) {
    return applicable.map((it) => {
        const s = saved?.get(it.key);
        return {
            key: it.key,
            label: it.label,
            status: s?.status ?? 'pending',
            checkedAt: s?.checked_at ? String(s.checked_at) : null,
            checkedByName: s?.checked_by_name ?? null,
            remarks: s?.remarks ?? null,
            source: s?.source ?? null,
        };
    });
}
export function canEditGrooming(user) {
    if (isEmployeeOnlyUser(user))
        return false;
    const perms = user.permissions ?? [];
    return (perms.includes('*') ||
        perms.includes('attendance.manage') ||
        perms.includes('employees.manage') ||
        user.roleSlug === 'super_admin' ||
        (user.roleLevel ?? 0) >= 50);
}
/** Whether the Attendance register may change grooming items (setting; on unless switched off). */
export async function attendanceGroomingEditEnabled() {
    const s = await getSettings(['grooming_edit_from_attendance']).catch(() => ({}));
    const v = s.grooming_edit_from_attendance;
    return v === undefined || v === '' || v === '1' || v === 'true';
}
export class GroomingService {
    /** Shop grooming checklist for one location and date: every active employee of that shop. */
    static async roster(user, f) {
        if (!isValidIsoDate(f.date))
            throw ApiError.badRequest('Select a valid date.');
        const allowed = await allowedLocationIds(user);
        if (allowed !== null && !allowed.includes(f.locationId))
            throw ApiError.forbidden('You do not have access to this location.');
        const visible = await visibleEmployeeIds(user, 'attendance');
        const where = ["e.status = 'active'", 'e.location_id = ?'];
        const params = [f.date, f.locationId];
        if (f.floorId) {
            where.push('e.floor_id = ?');
            params.push(f.floorId);
        }
        if (f.sectionId) {
            where.push('e.section_id = ?');
            params.push(f.sectionId);
        }
        if (f.search?.trim()) {
            where.push('(e.full_name LIKE ? OR e.employee_code LIKE ?)');
            const like = `%${f.search.trim()}%`;
            params.push(like, like);
        }
        if (visible !== null) {
            if (visible.length === 0)
                return GroomingService.emptyRoster(user, f);
            where.push(`e.id IN (${visible.map(() => '?').join(',')})`);
            params.push(...visible);
        }
        const rows = await query(`SELECT e.id, e.employee_code, e.full_name, e.gender, e.location_id, e.department_id, e.section_id, e.designation_id,
              l.code AS location_code, mf.name AS floor_name, ms.name AS section_name, dg.title AS designation_title,
              a.status AS att_status, a.half_day_session
       FROM employees e
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN mall_floors mf ON mf.id = e.floor_id
       LEFT JOIN mall_sections ms ON ms.id = e.section_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ? AND a.session_number = 1
       WHERE ${where.join(' AND ')}
       ORDER BY e.full_name ASC, e.id ASC
       LIMIT 1000`, params);
        const policies = await loadGroomingPolicies();
        const saved = await loadSavedItems(rows.map((r) => Number(r.id)), f.date);
        let employees = rows.map((r) => {
            const items = buildItems(applicableItems(policies, r), saved.get(Number(r.id)));
            return {
                employeeId: Number(r.id),
                employeeCode: String(r.employee_code),
                fullName: String(r.full_name),
                gender: (r.gender ?? null),
                genderMissing: !r.gender,
                locationCode: r.location_code,
                floorName: r.floor_name ?? 'Unassigned',
                sectionName: r.section_name ?? 'General',
                designationTitle: r.designation_title ?? 'Staff',
                attendanceStatus: r.att_status ?? 'not_marked',
                halfDaySession: r.half_day_session,
                items,
                compliance: computeCompliance(items),
            };
        });
        const summary = {
            employees: employees.length,
            compliant: employees.filter((e) => e.compliance.isCompliant).length,
            pendingEmployees: employees.filter((e) => e.compliance.pending > 0).length,
            pendingItems: employees.reduce((n, e) => n + e.compliance.pending, 0),
            genderMissing: employees.filter((e) => e.genderMissing).length,
        };
        if (f.complianceFilter === 'pending')
            employees = employees.filter((e) => e.compliance.pending > 0);
        else if (f.complianceFilter === 'compliant')
            employees = employees.filter((e) => e.compliance.isCompliant);
        else if (f.complianceFilter === 'gender_missing')
            employees = employees.filter((e) => e.genderMissing);
        return {
            date: f.date,
            locationId: f.locationId,
            isFuture: f.date > today(),
            canEdit: canEditGrooming(user),
            summary,
            employees,
        };
    }
    static emptyRoster(user, f) {
        return {
            date: f.date, locationId: f.locationId, isFuture: f.date > today(), canEdit: canEditGrooming(user),
            summary: { employees: 0, compliant: 0, pendingEmployees: 0, pendingItems: 0, genderMissing: 0 }, employees: [],
        };
    }
    /**
     * Sets one grooming item for one employee on one date. Validates that the
     * employee belongs to the given shop and that the item applies to them.
     * Setting the status it already has changes nothing and logs nothing.
     */
    static async setItem(user, input, ip) {
        if (!canEditGrooming(user))
            throw ApiError.forbidden('You do not have permission to update grooming checklists.');
        if (!isValidIsoDate(input.date))
            throw ApiError.badRequest('Select a valid date.');
        if (input.date > today())
            throw ApiError.badRequest('Grooming cannot be recorded for a future date.');
        if (input.source === 'attendance' && !(await attendanceGroomingEditEnabled())) {
            throw ApiError.forbidden('Grooming items are completed from the shop Daily Checklist. Editing them from Attendance is switched off.');
        }
        const visible = await visibleEmployeeIds(user, 'attendance');
        if (visible !== null && !visible.includes(input.employeeId))
            throw ApiError.forbidden('This employee is outside your permitted scope.');
        const emp = await queryOne('SELECT id, full_name, status, gender, location_id, department_id, section_id, designation_id FROM employees WHERE id = ?', [input.employeeId]);
        if (!emp || emp.status === 'deleted')
            throw ApiError.notFound('Employee not found.');
        if (input.locationId && Number(emp.location_id) !== Number(input.locationId)) {
            throw ApiError.conflict(`${emp.full_name} does not belong to the selected shop. Nothing was changed.`);
        }
        const allowed = await allowedLocationIds(user);
        if (allowed !== null && (!emp.location_id || !allowed.includes(Number(emp.location_id)))) {
            throw ApiError.forbidden('You do not have access to this location.');
        }
        const policies = await loadGroomingPolicies();
        const applicable = applicableItems(policies, emp);
        const item = applicable.find((i) => i.key === input.itemKey);
        if (!item) {
            const isGendered = policies.some((p) => p.item_key === input.itemKey && p.gender);
            if (isGendered && !emp.gender) {
                throw ApiError.badRequest(`${emp.full_name}'s gender is not recorded. Update the employee record before marking this item.`);
            }
            if (isGendered)
                throw ApiError.badRequest(`This item does not apply to ${emp.full_name}.`);
            throw ApiError.badRequest('Unknown grooming checklist item.');
        }
        const result = await transaction(async (conn) => {
            const existing = await txQuery(conn, 'SELECT status FROM employee_grooming_checklists WHERE employee_id = ? AND work_date = ? AND item_key = ? FOR UPDATE', [input.employeeId, input.date, input.itemKey]);
            const prevStatus = existing[0]?.status ?? 'pending';
            const changed = existing.length === 0 ? input.status !== 'pending' : prevStatus !== input.status;
            if (changed) {
                await txExecute(conn, `INSERT INTO employee_grooming_checklists
             (employee_id, location_id, work_date, item_key, item_label, status, checked_by, checked_at, remarks, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, IF(? = 'completed', NOW(3), NULL), ?, ?)
           ON DUPLICATE KEY UPDATE
             location_id = VALUES(location_id),
             item_label = VALUES(item_label),
             status = VALUES(status),
             checked_by = VALUES(checked_by),
             checked_at = IF(VALUES(status) = 'completed', NOW(3), NULL),
             remarks = COALESCE(VALUES(remarks), remarks),
             source = VALUES(source)`, [input.employeeId, emp.location_id ?? null, input.date, input.itemKey, item.label, input.status, user.id, input.status, input.remarks ?? null, input.source]);
                await txExecute(conn, `INSERT INTO attendance_change_log
             (employee_id, location_id, work_date, before_status, after_status, change_source, reason, previous_grooming_json, new_grooming_json, changed_by, ip_address)
           VALUES (?, ?, ?, ?, ?, 'grooming', ?, ?, ?, ?, ?)`, [
                    input.employeeId, emp.location_id ?? null, input.date, prevStatus, input.status,
                    `${item.label}: ${prevStatus} -> ${input.status} (from ${input.source === 'daily_checklist' ? 'Daily Checklist' : 'Attendance'})`,
                    JSON.stringify({ itemKey: input.itemKey, status: prevStatus }),
                    JSON.stringify({ itemKey: input.itemKey, status: input.status }),
                    user.id, ip ?? null,
                ]);
            }
            return { changed, prevStatus };
        });
        const saved = await loadSavedItems([input.employeeId], input.date);
        const items = buildItems(applicable, saved.get(input.employeeId));
        const compliance = computeCompliance(items);
        if (result.changed) {
            await recordAudit({
                actorId: user.id,
                action: 'attendance.grooming_toggled',
                entityType: 'attendance',
                entityId: input.employeeId,
                before: { date: input.date, itemKey: input.itemKey, status: result.prevStatus },
                after: { date: input.date, itemKey: input.itemKey, status: input.status, source: input.source, compliance: compliance.label },
                ip,
            });
            const payload = { employeeId: input.employeeId, locationId: emp.location_id ?? null, date: input.date, itemKey: input.itemKey, status: input.status, items, compliance };
            broadcastEvent('grooming:updated', payload);
            broadcastEvent('attendance:updated', { date: input.date, employeeId: input.employeeId, reason: 'grooming' });
            broadcastEvent('mall:updated', { module: 'grooming', date: input.date });
        }
        return {
            ok: true,
            changed: result.changed,
            employeeId: input.employeeId,
            locationId: emp.location_id ?? null,
            date: input.date,
            items,
            compliance,
            // Older clients read these fields.
            selectedCount: compliance.checked,
            naCount: compliance.notApplicable,
            applicableCount: compliance.applicable,
            isCompliant: compliance.isCompliant,
        };
    }
}
//# sourceMappingURL=GroomingService.js.map