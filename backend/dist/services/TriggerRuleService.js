import { execute, query, queryOne } from '../db/index.js';
import { ApiError } from '../lib/http.js';
import { recordAudit } from '../lib/audit.js';
import { emitToEmployee } from '../realtime/io.js';
import { NotificationService } from './NotificationService.js';
import { rawAllowedLocationIds } from '../lib/scope.js';
export const TRIGGER_EVENTS = [
    'permission.saved',
    'location.assigned',
    'location.access_removed',
    'section.assigned',
    'request.submitted',
    'approval.pending',
];
export const TRIGGER_ACTIONS = [
    'refresh_permissions',
    'revoke_location_access',
    'notify_employee',
    'notify_recipients',
    'notify_manager',
    'audit',
];
function parseJson(value, fallback) {
    if (value === null || value === undefined)
        return fallback;
    if (typeof value === 'string') {
        try {
            return JSON.parse(value);
        }
        catch {
            return fallback;
        }
    }
    return value;
}
function mapRule(row) {
    return {
        id: Number(row.id),
        name: row.name,
        eventType: row.event_type,
        roleSlug: row.role_slug,
        userId: row.user_id ? Number(row.user_id) : null,
        locationId: row.location_id ? Number(row.location_id) : null,
        floorId: row.floor_id ? Number(row.floor_id) : null,
        sectionId: row.section_id ? Number(row.section_id) : null,
        conditions: parseJson(row.conditions, {}),
        actions: parseJson(row.actions, []),
        recipients: parseJson(row.recipients, []),
        isEnabled: Boolean(row.is_enabled),
        lastRunAt: row.last_run_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        createdByName: row.created_by_name ?? null,
    };
}
function assertCanManage(actor) {
    if (!(actor.permissions.includes('*') || actor.permissions.includes('roles.manage') || actor.permissions.includes('locations.manage'))) {
        throw ApiError.forbidden('You cannot manage trigger rules.');
    }
}
export class TriggerRuleService {
    static async list(actor) {
        assertCanManage(actor);
        await this.seedSuggested(actor);
        const rows = await query(`SELECT r.*, e.full_name AS created_by_name FROM access_trigger_rules r
       LEFT JOIN employees e ON e.id = r.created_by ORDER BY r.created_at DESC`);
        const runs = await query(`SELECT run.*, r.name AS rule_name, e.full_name AS target_name FROM access_trigger_runs run
       JOIN access_trigger_rules r ON r.id = run.rule_id
       LEFT JOIN employees e ON e.id = run.target_employee_id
       ORDER BY run.created_at DESC LIMIT 200`);
        // Employees, floors and sections are scoped to the actor's permitted locations.
        const scopedLocations = await rawAllowedLocationIds(actor);
        const locationFilter = (column) => {
            if (scopedLocations === null)
                return { clause: '', params: [] };
            if (scopedLocations.length === 0)
                return { clause: ' AND 1 = 0', params: [] };
            return {
                clause: ` AND ${column} IN (${scopedLocations.map(() => '?').join(',')})`,
                params: [...scopedLocations],
            };
        };
        const empLoc = locationFilter('e.location_id');
        const locLoc = locationFilter('id');
        const floorLoc = locationFilter('location_id');
        const sectionLoc = locationFilter('COALESCE(s.location_id, f.location_id)');
        const [employees, locations, floors, sections] = await Promise.all([
            query(`SELECT e.id, e.full_name, e.employee_code, r.slug AS role_slug, e.location_id
         FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.status <> 'deleted'${empLoc.clause} ORDER BY e.full_name LIMIT 1000`, empLoc.params),
            query(`SELECT id, code, name FROM locations WHERE is_active = 1${locLoc.clause} ORDER BY name`, locLoc.params),
            query(`SELECT id, location_id, name FROM mall_floors WHERE is_active = 1${floorLoc.clause} ORDER BY sort_order, name`, floorLoc.params),
            query(`SELECT s.id, s.floor_id, s.name FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.is_active = 1${sectionLoc.clause} ORDER BY s.name`, sectionLoc.params),
        ]);
        return {
            rules: rows.map(mapRule),
            runs: runs.map((r) => ({
                id: Number(r.id),
                ruleId: Number(r.rule_id),
                ruleName: String(r.rule_name),
                eventType: String(r.event_type),
                targetEmployeeId: r.target_employee_id ? Number(r.target_employee_id) : null,
                targetName: r.target_name ? String(r.target_name) : null,
                status: String(r.status),
                result: parseJson(r.result, {}),
                createdAt: String(r.created_at),
            })),
            events: TRIGGER_EVENTS,
            actions: TRIGGER_ACTIONS,
            employees: employees.map((e) => ({ id: Number(e.id), name: e.full_name, code: e.employee_code, roleSlug: e.role_slug, locationId: e.location_id ? Number(e.location_id) : null })),
            locations, floors, sections,
        };
    }
    /** Adds the standard recommended rules once; administrators can disable or edit them. */
    static async seedSuggested(actor) {
        const existing = await queryOne('SELECT COUNT(*) AS total FROM access_trigger_rules');
        if (Number(existing?.total ?? 0) > 0)
            return;
        const suggestions = [
            ['Revoke access when a location is removed', 'location.access_removed', ['revoke_location_access', 'refresh_permissions', 'audit'], ['role:super_admin']],
            ['Notify manager on new request', 'request.submitted', ['notify_manager', 'audit'], ['role:hr_manager']],
            ['Escalate pending approvals', 'approval.pending', ['notify_manager', 'notify_recipients', 'audit'], ['role:hr_manager', 'role:super_admin']],
            ['Refresh session after permission change', 'permission.saved', ['refresh_permissions', 'audit'], ['user:self']],
        ];
        for (const [name, eventType, actions, recipients] of suggestions) {
            await execute(`INSERT IGNORE INTO access_trigger_rules (name, event_type, actions, recipients, is_enabled, created_by, updated_by)
         VALUES (?, ?, ?, ?, 1, ?, ?)`, [name, eventType, JSON.stringify(actions), JSON.stringify(recipients), actor.id, actor.id]);
        }
    }
    static validate(input) {
        if (!input.name?.trim() || input.name.trim().length < 3)
            throw ApiError.badRequest('Trigger name must be at least 3 characters.');
        if (!TRIGGER_EVENTS.includes(input.eventType))
            throw ApiError.badRequest('Select a valid trigger event.');
        if (!Array.isArray(input.actions) || input.actions.length === 0)
            throw ApiError.badRequest('Select at least one action.');
        if (input.actions.some((a) => !TRIGGER_ACTIONS.includes(a)))
            throw ApiError.badRequest('One or more actions are not valid.');
        if (input.conditions && (typeof input.conditions !== 'object' || Array.isArray(input.conditions)))
            throw ApiError.badRequest('Conditions must be a JSON object.');
    }
    static async assertUnique(name, eventType, excludeId) {
        const duplicate = await queryOne(`SELECT id FROM access_trigger_rules WHERE LOWER(name) = LOWER(?) ${excludeId ? 'AND id <> ?' : ''} LIMIT 1`, excludeId ? [name.trim(), excludeId] : [name.trim()]);
        if (duplicate)
            throw new ApiError(409, 'A trigger rule with this name already exists.', 'duplicate_trigger');
        void eventType;
    }
    static async create(actor, input, ip) {
        assertCanManage(actor);
        this.validate(input);
        await this.assertUnique(input.name, input.eventType);
        const res = await execute(`INSERT INTO access_trigger_rules
         (name, event_type, role_slug, user_id, location_id, floor_id, section_id, conditions, actions, recipients, is_enabled, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            input.name.trim(), input.eventType, input.roleSlug?.trim() || null, input.userId ?? null,
            input.locationId ?? null, input.floorId ?? null, input.sectionId ?? null,
            input.conditions ? JSON.stringify(input.conditions) : null, JSON.stringify(input.actions),
            JSON.stringify(input.recipients ?? []), input.isEnabled === false ? 0 : 1, actor.id, actor.id,
        ]);
        await recordAudit({ actorId: actor.id, action: 'trigger_rule.created', entityType: 'access_trigger_rule', entityId: res.insertId, after: input, ip });
        return mapRule((await queryOne('SELECT * FROM access_trigger_rules WHERE id = ?', [res.insertId])));
    }
    static async update(actor, id, input, ip) {
        assertCanManage(actor);
        const before = await queryOne('SELECT * FROM access_trigger_rules WHERE id = ?', [id]);
        if (!before)
            throw ApiError.notFound('Trigger rule not found.');
        this.validate(input);
        await this.assertUnique(input.name, input.eventType, id);
        await execute(`UPDATE access_trigger_rules SET name = ?, event_type = ?, role_slug = ?, user_id = ?, location_id = ?, floor_id = ?, section_id = ?,
              conditions = ?, actions = ?, recipients = ?, is_enabled = ?, updated_by = ? WHERE id = ?`, [
            input.name.trim(), input.eventType, input.roleSlug?.trim() || null, input.userId ?? null,
            input.locationId ?? null, input.floorId ?? null, input.sectionId ?? null,
            input.conditions ? JSON.stringify(input.conditions) : null, JSON.stringify(input.actions),
            JSON.stringify(input.recipients ?? []), input.isEnabled === false ? 0 : 1, actor.id, id,
        ]);
        await recordAudit({ actorId: actor.id, action: 'trigger_rule.updated', entityType: 'access_trigger_rule', entityId: id, before: mapRule(before), after: input, ip });
        return mapRule((await queryOne('SELECT * FROM access_trigger_rules WHERE id = ?', [id])));
    }
    static async remove(actor, id, ip) {
        assertCanManage(actor);
        const before = await queryOne('SELECT * FROM access_trigger_rules WHERE id = ?', [id]);
        if (!before)
            throw ApiError.notFound('Trigger rule not found.');
        await execute('DELETE FROM access_trigger_rules WHERE id = ?', [id]);
        await recordAudit({ actorId: actor.id, action: 'trigger_rule.deleted', entityType: 'access_trigger_rule', entityId: id, before: mapRule(before), ip });
        return { ok: true };
    }
    /**
     * Runs enabled rules for a backend event. Conditions are compared against the
     * event payload; scoping fields match the target user's role, employee,
     * location, floor or section when configured on the rule.
     */
    static async run(eventType, payload, actorId) {
        const rules = await query('SELECT * FROM access_trigger_rules WHERE event_type = ? AND is_enabled = 1', [eventType]);
        let executed = 0;
        for (const row of rules) {
            const rule = mapRule(row);
            const actions = rule.actions;
            const conditions = rule.conditions;
            try {
                const scopeOk = (!rule.userId || rule.userId === payload.employeeId) &&
                    (!rule.roleSlug || rule.roleSlug === payload.roleSlug) &&
                    (!rule.locationId || rule.locationId === payload.locationId || Boolean(payload.locationIds?.includes(rule.locationId))) &&
                    (!rule.floorId || rule.floorId === payload.floorId) &&
                    (!rule.sectionId || rule.sectionId === payload.sectionId);
                const conditionsOk = Object.entries(conditions ?? {}).every(([key, expected]) => {
                    const actual = payload[key];
                    if (Array.isArray(actual))
                        return actual.includes(expected);
                    return String(actual ?? '') === String(expected);
                });
                if (!scopeOk || !conditionsOk) {
                    await execute('INSERT INTO access_trigger_runs (rule_id, event_type, target_employee_id, status, result) VALUES (?, ?, ?, ?, ?)', [rule.id, eventType, payload.employeeId ?? null, 'skipped', JSON.stringify({ reason: 'scope_or_condition_not_matched' })]);
                    continue;
                }
                const results = {};
                const recipients = rule.recipients.map(String);
                const targetIds = new Set();
                for (const recipient of recipients) {
                    if (recipient === 'user:self' && payload.employeeId)
                        targetIds.add(payload.employeeId);
                    if (recipient.startsWith('role:')) {
                        const ids = await query('SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = ? AND e.status = \'active\'', [recipient.slice(5)]);
                        ids.forEach((i) => targetIds.add(Number(i.id)));
                    }
                    if (/^\d+$/.test(recipient))
                        targetIds.add(Number(recipient));
                }
                if (recipientIds(rule.recipients).length)
                    recipientIds(rule.recipients).forEach((id) => targetIds.add(id));
                if (actions.includes('refresh_permissions') && payload.employeeId) {
                    emitToEmployee(payload.employeeId, 'permissions:updated', { employeeId: payload.employeeId, source: 'trigger_rule' });
                    results.refreshed = payload.employeeId;
                }
                if (actions.includes('revoke_location_access') && payload.employeeId) {
                    const removed = payload.removedLocationIds ?? [];
                    if (removed.length) {
                        await execute(`DELETE FROM employee_locations WHERE employee_id = ? AND location_id IN (${removed.map(() => '?').join(',')})`, [payload.employeeId, ...removed]);
                        await execute('UPDATE user_access_profiles SET all_locations = 0 WHERE employee_id = ?', [payload.employeeId]);
                    }
                    emitToEmployee(payload.employeeId, 'permissions:updated', { employeeId: payload.employeeId, source: 'trigger_rule' });
                    results.revokedLocationIds = removed;
                }
                if (actions.includes('notify_manager') && payload.employeeId) {
                    const emp = await queryOne('SELECT manager_id FROM employees WHERE id = ?', [payload.employeeId]);
                    if (emp?.manager_id)
                        targetIds.add(Number(emp.manager_id));
                }
                if (actions.includes('notify_employee') && payload.employeeId)
                    targetIds.add(payload.employeeId);
                const notify = actions.includes('notify_recipients') || actions.includes('notify_employee') || actions.includes('notify_manager');
                if (notify && targetIds.size) {
                    await NotificationService.notify({
                        employeeIds: [...targetIds],
                        type: 'trigger_rule',
                        title: rule.name,
                        body: `Trigger "${eventType}" ran for ${payload.employeeName ?? 'an employee'}.`,
                        link: '/admin/user-access',
                        actorId: actorId ?? null,
                    });
                    results.notified = [...targetIds];
                }
                await execute('UPDATE access_trigger_rules SET last_run_at = NOW(3) WHERE id = ?', [rule.id]);
                await execute('INSERT INTO access_trigger_runs (rule_id, event_type, target_employee_id, status, result) VALUES (?, ?, ?, ?, ?)', [rule.id, eventType, payload.employeeId ?? null, 'executed', JSON.stringify(results)]);
                await recordAudit({ actorId: actorId ?? null, action: 'trigger_rule.executed', entityType: 'access_trigger_rule', entityId: rule.id, after: { eventType, employeeId: payload.employeeId ?? null, actions, results } });
                executed += 1;
            }
            catch (error) {
                await execute('INSERT INTO access_trigger_runs (rule_id, event_type, target_employee_id, status, result) VALUES (?, ?, ?, ?, ?)', [rule.id, eventType, payload.employeeId ?? null, 'failed', JSON.stringify({ error: error instanceof Error ? error.message : 'failed' })]).catch(() => undefined);
            }
        }
        return executed;
    }
}
function recipientIds(value) {
    if (!Array.isArray(value))
        return [];
    return value.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
}
//# sourceMappingURL=TriggerRuleService.js.map