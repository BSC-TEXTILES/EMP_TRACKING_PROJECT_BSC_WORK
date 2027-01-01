import { query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { emitToEmployee } from '../realtime/io.js';
import { TriggerRuleService } from './TriggerRuleService.js';
import { rawAllowedLocationIds, structuralEmployeeIds } from '../lib/scope.js';
export const ID_CARD_PERMISSIONS = [
    { code: 'id_card.view', label: 'View Employee ID Card' },
    { code: 'id_card.create', label: 'Create Employee ID Card' },
    { code: 'id_card.edit', label: 'Edit Employee ID Card' },
    { code: 'id_card.delete', label: 'Delete Employee ID Card' },
    { code: 'id_card.upload_photo', label: 'Upload Employee Photograph' },
    { code: 'id_card.update_info', label: 'Update Employee Information' },
    { code: 'id_card.generate', label: 'Generate ID Card' },
    { code: 'id_card.print', label: 'Print ID Card' },
    { code: 'id_card.download', label: 'Download ID Card' },
    { code: 'id_card.export', label: 'Export ID Card Records' },
    { code: 'id_card.history', label: 'Access ID Card History' },
    { code: 'id_card.templates', label: 'Manage ID Card Templates' },
    { code: 'id_card.approve', label: 'Approve ID Card Requests' },
];
export const MODULE_CATALOG = [
    // MALL OPERATIONS
    {
        key: 'mall_overview',
        label: 'Overview',
        category: 'MALL OPERATIONS',
        actions: { view: ['mall.overview.view'] },
    },
    {
        key: 'mall_directory',
        label: 'Store Directory & Catalog',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['mall.overview.view', 'checklist.view.own'],
            create: ['mall.overview.view'],
            edit: ['mall.overview.view'],
            delete: ['mall.overview.view'],
        },
    },
    {
        key: 'mall_employees',
        label: 'Employees',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['employees.view.all', 'employees.view.team'],
            create: ['employees.manage'],
            edit: ['employees.manage'],
            delete: ['employees.manage'],
            approve: ['employees.approve'],
        },
    },
    {
        key: 'attendance_register',
        label: 'Attendance Register',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['attendance.view.all', 'attendance.view.team'],
            create: ['attendance.manage'],
            edit: ['attendance.manage'],
            export: ['reports.export'],
            approve: ['attendance.corrections.approve'],
        },
    },
    {
        key: 'daily_checklist',
        label: 'Store Audit (SOP)',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['audit.conduct'],
            create: ['audit.conduct'],
            edit: ['checklist.manage'],
            export: ['audit.conduct'],
            approve: ['audit.verify'],
        },
    },
    {
        key: 'stock_management',
        label: 'Stock',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['stock.view'],
            create: ['stock.manage'],
            edit: ['stock.manage'],
            export: ['mall.reports.view'],
        },
    },
    {
        key: 'sales_management',
        label: 'Sales',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['sales.view'],
            create: ['sales.manage'],
            edit: ['sales.manage'],
            export: ['mall.reports.view'],
        },
    },
    {
        key: 'mall_reports',
        label: 'Reports & Exports',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['mall.reports.view'],
            export: ['reports.export'],
        },
    },
    {
        key: 'employee_import',
        label: 'Employee Data Import',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['employees.manage'],
            create: ['employees.manage'],
            export: ['reports.export'],
        },
    },
    // WORKSPACE & HRMS
    {
        key: 'dashboard',
        label: 'Dashboard',
        category: 'WORKSPACE & HRMS',
        actions: { view: ['dashboard.view'] },
    },
    {
        key: 'attendance',
        label: 'Attendance',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['attendance.view.own', 'attendance.view.team', 'attendance.view.all'],
            create: ['attendance.view.own'],
            edit: ['attendance.manage'],
            approve: ['attendance.corrections.approve'],
        },
    },
    {
        key: 'tasks',
        label: 'Tasks',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['tasks.view.own', 'tasks.view.team', 'tasks.view.all'],
            create: ['tasks.create'],
            edit: ['tasks.assign'],
            delete: ['tasks.delete'],
            approve: ['tasks.approve'],
        },
    },
    {
        key: 'daily_reports',
        label: 'Daily Reports',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['reports.view.own', 'reports.view.team', 'reports.view.all'],
            create: ['reports.view.own'],
            export: ['reports.export'],
            approve: ['reports.review'],
        },
    },
    {
        key: 'billing',
        label: 'Billing & Pending Bills',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['billing.view'],
            create: ['billing.create'],
            edit: ['billing.edit'],
            delete: ['billing.cancel', 'billing.attachments.delete'],
            export: ['billing.export'],
            approve: ['billing.pay', 'billing.verify', 'billing.refund'],
        },
    },
    {
        key: 'chat',
        label: 'Messages & Groups',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['chat.use'],
            create: ['chat.use'],
            edit: ['chat.groups.manage'],
            delete: ['chat.moderate'],
        },
    },
    {
        key: 'tickets',
        label: 'Tickets',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['tickets.view.own', 'tickets.view.all'],
            create: ['tickets.create'],
            edit: ['tickets.manage'],
            approve: ['tickets.resolve'],
        },
    },
    {
        key: 'meetings',
        label: 'Meetings & Calls',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['meetings.create'],
            create: ['meetings.create'],
            edit: ['meetings.manage'],
        },
    },
    {
        key: 'kpi',
        label: 'Performance & KPI',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['kpi.view.own', 'kpi.view.team', 'kpi.view.all'],
            create: ['kpi.configure'],
            edit: ['kpi.publish'],
            approve: ['kpi.review'],
        },
    },
    {
        key: 'leave',
        label: 'Leave & Week-Off',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['leave.view.own', 'leave.view.team', 'leave.view.all'],
            create: ['leave.apply'],
            edit: ['leave.manage'],
            approve: ['leave.approve.manager', 'leave.approve.hr'],
        },
    },
    {
        key: 'projects',
        label: 'Projects',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['projects.view'],
            create: ['projects.create'],
            edit: ['projects.manage'],
        },
    },
    {
        key: 'collections',
        label: 'Collections',
        category: 'WORKSPACE & HRMS',
        actions: {
            view: ['collections.view.own', 'collections.view.team', 'collections.view.all'],
            create: ['collections.create'],
            edit: ['collections.edit'],
            delete: ['collections.delete'],
            approve: ['collections.approve'],
        },
    },
    // USER ACTIVITY TRACKING & HR
    {
        key: 'activity_tracking',
        label: 'User Activity Tracking',
        category: 'TRACKING & HR',
        actions: {
            view: ['activity.view.all', 'activity.view.team', 'activity.view.own'],
            create: ['activity.devices.manage'],
            edit: ['activity.policy.manage', 'activity.devices.manage'],
            export: ['reports.export'],
            approve: ['activity.review'],
        },
    },
    {
        key: 'hr_dashboard',
        label: 'Employee Directory & Documents',
        category: 'TRACKING & HR',
        actions: {
            view: ['employees.view.all', 'admin.dashboard'],
            create: ['employees.manage'],
            edit: ['employees.manage'],
            export: ['reports.export'],
        },
    },
    {
        key: 'travel',
        label: 'Travel & Ticket Booking',
        category: 'TRACKING & HR',
        actions: {
            view: ['employees.view.all'],
            create: ['employees.manage'],
            edit: ['employees.manage'],
            export: ['reports.export'],
        },
    },
    // EMPLOYEE ID CARD
    {
        key: 'id_card',
        label: 'Employee ID Card',
        category: 'EMPLOYEE ID CARD',
        actions: {
            view: ['id_card.view'],
            create: ['id_card.create', 'id_card.generate'],
            edit: ['id_card.edit', 'id_card.upload_photo', 'id_card.update_info', 'id_card.templates'],
            delete: ['id_card.delete'],
            export: ['id_card.print', 'id_card.download', 'id_card.export', 'id_card.history'],
            approve: ['id_card.approve'],
        },
    },
    // ADMINISTRATION
    {
        key: 'user_access',
        label: 'User Access & Permissions',
        category: 'ADMINISTRATION',
        actions: {
            view: ['roles.manage', 'employees.view.all', 'employees.manage'],
            create: ['roles.manage'],
            edit: ['roles.manage'],
            manage: ['roles.manage'],
        },
    },
    {
        key: 'trigger_rules',
        label: 'Trigger Rules',
        category: 'ADMINISTRATION',
        actions: {
            view: ['roles.manage', 'locations.manage'],
            create: ['roles.manage'],
            edit: ['roles.manage'],
            delete: ['roles.manage'],
            manage: ['roles.manage'],
        },
    },
    {
        key: 'qr_management',
        label: 'QR Code Management',
        category: 'ADMINISTRATION',
        actions: {
            view: ['roles.manage', 'locations.manage', 'org.manage'],
            create: ['locations.manage', 'org.manage', 'roles.manage'],
            edit: ['locations.manage', 'org.manage', 'roles.manage'],
            delete: ['locations.manage', 'org.manage', 'roles.manage'],
            export: ['locations.manage', 'org.manage', 'roles.manage'],
            manage: ['locations.manage', 'org.manage', 'roles.manage'],
        },
    },
    {
        key: 'organization',
        label: 'Organisation & Office Times',
        category: 'ADMINISTRATION',
        actions: {
            view: ['org.manage', 'locations.manage'],
            create: ['org.manage'],
            edit: ['locations.manage', 'settings.manage'],
            delete: ['org.manage'],
        },
    },
    {
        key: 'analytics',
        label: 'Analytics',
        category: 'ADMINISTRATION',
        actions: {
            view: ['analytics.view'],
            export: ['analytics.view.all'],
        },
    },
    {
        key: 'roles_access',
        label: 'Roles & User Access',
        category: 'ADMINISTRATION',
        actions: {
            view: ['roles.manage'],
            create: ['roles.manage'],
            edit: ['roles.manage'],
        },
    },
];
function isFullAccessAdmin(actor) {
    return (actor.roleSlug === 'super_admin' ||
        actor.permissions.includes('*') ||
        actor.permissions.includes('roles.manage') ||
        actor.permissions.includes('admin.dashboard') ||
        (actor.roleLevel ?? 0) >= 80);
}
/** Only Super Admin / wildcard holders may act on roles ranked at or above their own. */
function isUnrestrictedAccessAdmin(actor) {
    return actor.roleSlug === 'super_admin' || actor.permissions.includes('*');
}
/**
 * Whoever was given full access while their own role is a low one manages access up to here, so
 * General Managers and everybody above stay out of reach. A higher role keeps its own level.
 */
const FULL_ACCESS_LEVEL = 80;
const accessLevel = (actor) => (isFullAccessAdmin(actor) ? Math.max(Number(actor.roleLevel ?? 0), FULL_ACCESS_LEVEL) : Number(actor.roleLevel ?? 0));
/** Trailing/NaN-safe integer coercion for pagination inputs. */
function boundedInt(value, fallback, min, max) {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric))
        return fallback;
    return Math.min(max, Math.max(min, Math.trunc(numeric)));
}
const VALID_ACCESS_MODES = ['role_default', 'custom', 'full_access'];
const VALID_ID_CARD_MODES = ['none', 'view_only', 'custom', 'full'];
/** Store Managers and HR manage access by role; everyone else needs the permission. Seeing a team is not enough. */
const ACCESS_MANAGER_ROLES = ['store_manager', 'location_manager', 'hr_manager', 'hr'];
function assertCanManageAccess(actor, targetEmployeeId) {
    const allowed = isFullAccessAdmin(actor) || // includes roles.manage
        actor.permissions.includes('employees.manage') ||
        ACCESS_MANAGER_ROLES.includes(actor.roleSlug);
    if (!allowed) {
        throw ApiError.forbidden('Only authorized administrators or managers can manage employee access.');
    }
    if (actor.id === targetEmployeeId && actor.roleSlug !== 'super_admin') {
        throw ApiError.forbidden('You cannot modify your own permission profile.');
    }
}
function countRoleDefaultModules(rolePermSet) {
    let count = 0;
    for (const mod of MODULE_CATALOG) {
        const hasAny = (codes) => Boolean(codes?.some((c) => rolePermSet.has(c)));
        const view = hasAny(mod.actions.view) ||
            hasAny(mod.actions.create) ||
            hasAny(mod.actions.edit) ||
            hasAny(mod.actions.delete) ||
            hasAny(mod.actions.export) ||
            hasAny(mod.actions.approve) ||
            hasAny(mod.actions.manage);
        if (view)
            count += 1;
    }
    return count;
}
export class UserAccessService {
    static async listEmployeesAccessSummary(actor, options) {
        assertCanManageAccess(actor, -1);
        const clauses = ["e.status <> 'deleted'"];
        const params = [];
        if (!isFullAccessAdmin(actor)) {
            const actorLevel = Number(actor.roleLevel ?? 0);
            if (actorLevel > 0) {
                clauses.push('r.level < ?');
                params.push(actorLevel);
            }
            else {
                clauses.push('1 = 0');
            }
            clauses.push("r.slug <> 'super_admin'");
            const allowedLocs = await rawAllowedLocationIds(actor);
            if (allowedLocs !== null) {
                if (allowedLocs.length === 0) {
                    clauses.push('1 = 0');
                }
                else {
                    clauses.push(`e.location_id IN (${allowedLocs.map(() => '?').join(',')})`);
                    params.push(...allowedLocs);
                }
            }
            const structural = await structuralEmployeeIds(actor);
            if (structural !== null) {
                if (structural.length === 0)
                    clauses.push('1 = 0');
                else {
                    clauses.push(`e.id IN (${structural.map(() => '?').join(',')})`);
                    params.push(...structural);
                }
            }
        }
        if (options?.search?.trim()) {
            const term = `%${options.search.trim()}%`;
            clauses.push('(e.full_name LIKE ? OR e.email LIKE ? OR e.employee_code LIKE ? OR e.mobile LIKE ?)');
            params.push(term, term, term, term);
        }
        if (options?.access === 'none')
            clauses.push("e.app_access = 0 AND r.slug <> 'super_admin'");
        if (options?.access === 'given')
            clauses.push("(e.app_access = 1 OR r.slug = 'super_admin')");
        if (options?.state === 'active')
            clauses.push("e.status = 'active'");
        if (options?.state === 'left')
            clauses.push("e.status = 'inactive'");
        if (options?.neverSignedIn)
            clauses.push('e.last_login_at IS NULL');
        const orderBy = (() => {
            switch (options?.sortBy) {
                case 'code_asc':
                    return "CAST(SUBSTRING_INDEX(e.employee_code, '-', -1) AS UNSIGNED) ASC, e.employee_code ASC";
                case 'code_desc':
                    return "CAST(SUBSTRING_INDEX(e.employee_code, '-', -1) AS UNSIGNED) DESC, e.employee_code DESC";
                case 'name_desc':
                    return 'e.full_name DESC';
                case 'role_asc':
                    return 'r.level DESC, e.full_name ASC';
                case 'status':
                    return 'uap.full_project_access DESC, uap.permission_mode ASC, e.full_name ASC';
                case 'name_asc':
                default:
                    return 'e.full_name ASC';
            }
        })();
        const page = boundedInt(options?.page, 1, 1, 1_000_000);
        const pageSize = boundedInt(options?.pageSize, 50, 10, 1000);
        const where = clauses.join(' AND ');
        const [rows, totalRow, rolePermRows] = await Promise.all([
            query(`SELECT e.id, e.employee_code, e.full_name, e.email, e.status, e.app_access, e.last_login_at, e.exit_date,
                r.id AS role_id, r.name AS role_name, r.slug AS role_slug, r.level AS role_level,
                dg.title AS designation_title,
                l.id AS location_id, l.code AS location_code, l.name AS location_name,
                uap.permission_mode, uap.full_project_access, uap.id_card_mode,
                (SELECT COUNT(*) FROM user_module_permissions ump WHERE ump.employee_id = e.id AND ump.can_view = 1) AS custom_module_count
         FROM employees e
         JOIN roles r ON r.id = e.role_id
         LEFT JOIN designations dg ON dg.id = e.designation_id
         LEFT JOIN locations l ON l.id = e.location_id
         LEFT JOIN user_access_profiles uap ON uap.employee_id = e.id
         WHERE ${where}
         ORDER BY ${orderBy}
         LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params),
            queryOne(`SELECT COUNT(*) AS total FROM employees e JOIN roles r ON r.id = e.role_id WHERE ${where}`, params),
            query('SELECT rp.role_id, p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id'),
        ]);
        const permsByRole = new Map();
        for (const rp of rolePermRows) {
            const rid = Number(rp.role_id);
            if (!permsByRole.has(rid))
                permsByRole.set(rid, new Set());
            permsByRole.get(rid).add(rp.code);
        }
        const roleModuleCountCache = new Map();
        for (const [rid, set] of permsByRole.entries()) {
            roleModuleCountCache.set(rid, countRoleDefaultModules(set));
        }
        const employees = rows.map((r) => {
            const saved = r.permission_mode ?? 'role_default';
            const mode = saved === 'full_access' && r.role_slug !== 'super_admin' ? 'role_default' : saved;
            const isSuper = r.role_slug === 'super_admin';
            const full = isSuper && Boolean(r.full_project_access);
            const roleId = Number(r.role_id);
            const hasAccess = isSuper || Number(r.app_access) === 1;
            return {
                hasAccess,
                lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
                exitDate: r.exit_date ? String(r.exit_date).slice(0, 10) : null,
                id: Number(r.id),
                employeeCode: String(r.employee_code),
                fullName: String(r.full_name),
                email: String(r.email),
                status: String(r.status),
                roleId,
                roleName: String(r.role_name),
                roleSlug: String(r.role_slug),
                roleLevel: Number(r.role_level ?? 0),
                designationTitle: r.designation_title ? String(r.designation_title) : 'Staff',
                locationCode: r.location_code ? String(r.location_code) : null,
                locationName: r.location_name ? String(r.location_name) : null,
                permissionMode: full ? 'full_access' : mode,
                fullProjectAccess: full,
                idCardMode: r.id_card_mode ?? 'none',
                assignedModuleCount: !hasAccess
                    ? 0
                    : full
                        ? MODULE_CATALOG.length
                        : mode === 'custom'
                            ? Number(r.custom_module_count ?? 0)
                            : (roleModuleCountCache.get(roleId) ?? 0),
            };
        });
        return {
            employees,
            total: Number(totalRow?.total ?? employees.length),
            page,
            pageSize,
        };
    }
    /**
     * Gives many people access to the app (with the permissions of their role, or their saved custom ones) or takes
     * it away. People this administrator may not change are left out and counted.
     */
    static async setAppAccess(actor, employeeIds, give, ip) {
        assertCanManageAccess(actor, -1);
        const ids = [...new Set(employeeIds)];
        const rows = await query(`SELECT e.id, r.slug AS role_slug, r.level AS role_level, e.location_id, e.app_access
       FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.status <> 'deleted' AND e.id IN (?)`, [ids]);
        const fullAdmin = isFullAccessAdmin(actor);
        const unrestricted = isUnrestrictedAccessAdmin(actor);
        const stores = fullAdmin ? null : await rawAllowedLocationIds(actor);
        const structural = fullAdmin ? null : await structuralEmployeeIds(actor);
        const allowed = rows.filter((r) => Number(r.id) !== actor.id && r.role_slug !== 'super_admin'
            && (unrestricted || Number(r.role_level) < accessLevel(actor))
            && (stores === null || (r.location_id !== null && stores.includes(Number(r.location_id))))
            && (structural === null || structural.includes(Number(r.id))));
        const change = allowed.filter((r) => (Number(r.app_access) === 1) !== give).map((r) => Number(r.id));
        if (change.length > 0) {
            await transaction(async (conn) => {
                await conn.query('UPDATE employees SET app_access = ? WHERE id IN (?)', [give ? 1 : 0, change]);
                if (!give) {
                    await conn.query("UPDATE employee_sessions SET revoked_at = NOW(3), revoked_reason = 'access_removed' WHERE employee_id IN (?) AND revoked_at IS NULL", [change]);
                }
                await conn.query(`INSERT INTO permission_change_logs
             (admin_employee_id, target_employee_id, module_key, action_performed, previous_value, new_value) VALUES ?`, [change.map((id) => [actor.id, id, 'APP_ACCESS', give ? 'GIVE_ACCESS' : 'REMOVE_ACCESS', give ? 'no_access' : 'access', give ? 'access' : 'no_access'])]);
            });
            await recordAudit({ actorId: actor.id, action: give ? 'user_access.given' : 'user_access.removed', entityType: 'employee', after: { employeeIds: change }, ip });
            for (const id of change)
                emitToEmployee(id, 'permissions:updated', { employeeId: id });
        }
        return { changed: change.length, already: allowed.length - change.length, notAllowed: ids.length - allowed.length };
    }
    static async getEmployeeAccess(actor, targetEmployeeId) {
        assertCanManageAccess(actor, targetEmployeeId);
        const emp = await queryOne(`SELECT e.id, e.employee_code, e.full_name, e.email, e.status, e.role_id, e.location_id, e.app_access,
              r.name AS role_name, r.slug AS role_slug, r.level AS role_level, dg.title AS designation_title,
              l.code AS location_code, l.name AS location_name
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN locations l ON l.id = e.location_id
       WHERE e.id = ?`, [targetEmployeeId]);
        if (!emp)
            throw ApiError.notFound('Employee not found.');
        const fullAdmin = isFullAccessAdmin(actor);
        const unrestricted = isUnrestrictedAccessAdmin(actor);
        if (!unrestricted) {
            if (String(emp.role_slug) === 'super_admin') {
                throw ApiError.forbidden('You cannot view or modify access for the Super Admin.');
            }
            if (Number(emp.role_level ?? 0) >= accessLevel(actor)) {
                throw ApiError.forbidden('You cannot view or modify access for a role at or above your own.');
            }
        }
        const locationScope = fullAdmin ? null : await rawAllowedLocationIds(actor);
        const structural = fullAdmin ? null : await structuralEmployeeIds(actor);
        if (!fullAdmin) {
            if (structural !== null && !structural.includes(targetEmployeeId)) {
                throw ApiError.forbidden('This employee is outside your assigned floor or section.');
            }
            if (locationScope !== null) {
                const targetLocationId = emp.location_id ? Number(emp.location_id) : null;
                if (!targetLocationId || !locationScope.includes(targetLocationId)) {
                    throw ApiError.forbidden('This employee belongs to a location outside your access.');
                }
            }
        }
        const profile = await queryOne('SELECT * FROM user_access_profiles WHERE employee_id = ?', [targetEmployeeId]);
        const rolePermRows = await query('SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?', [emp.role_id]);
        const rolePermSet = new Set(rolePermRows.map((r) => r.code));
        const savedModules = await query('SELECT * FROM user_module_permissions WHERE employee_id = ?', [targetEmployeeId]);
        const savedMap = new Map(savedModules.map((r) => [String(r.module_key), r]));
        const userPermRows = await query('SELECT p.code, up.effect FROM user_permissions up JOIN permissions p ON p.id = up.permission_id WHERE up.employee_id = ?', [targetEmployeeId]);
        const grantedUserPerms = new Set(userPermRows.filter((r) => r.effect === 'grant').map((r) => r.code));
        const savedMode = profile?.full_project_access ? 'full_access' : (profile?.permission_mode ?? 'role_default');
        const permissionMode = savedMode === 'full_access' && emp.role_slug !== 'super_admin' ? 'role_default' : savedMode;
        const roleDefaultModules = MODULE_CATALOG.map((mod) => {
            const hasAny = (codes) => Boolean(codes?.some((c) => rolePermSet.has(c)));
            const create = hasAny(mod.actions.create);
            const edit = hasAny(mod.actions.edit);
            const del = hasAny(mod.actions.delete);
            const exp = hasAny(mod.actions.export);
            const approve = hasAny(mod.actions.approve);
            const manage = hasAny(mod.actions.manage ?? mod.actions.edit ?? mod.actions.approve);
            const view = hasAny(mod.actions.view) || create || edit || del || exp || approve || manage;
            return {
                moduleKey: mod.key,
                view,
                create,
                edit,
                delete: del,
                export: exp,
                approve,
                manage,
            };
        });
        const modules = MODULE_CATALOG.map((mod) => {
            if (permissionMode === 'full_access') {
                return {
                    moduleKey: mod.key,
                    view: true,
                    create: Boolean(mod.actions.create),
                    edit: Boolean(mod.actions.edit),
                    delete: Boolean(mod.actions.delete),
                    export: Boolean(mod.actions.export),
                    approve: Boolean(mod.actions.approve),
                    manage: Boolean(mod.actions.manage ?? mod.actions.edit ?? mod.actions.approve ?? mod.actions.create),
                };
            }
            const saved = savedMap.get(mod.key);
            if (permissionMode === 'custom') {
                if (saved) {
                    return {
                        moduleKey: mod.key,
                        view: Boolean(saved.can_view),
                        create: Boolean(saved.can_create),
                        edit: Boolean(saved.can_edit),
                        delete: Boolean(saved.can_delete),
                        export: Boolean(saved.can_export),
                        approve: Boolean(saved.can_approve),
                        manage: Boolean(saved.can_manage),
                    };
                }
                return { moduleKey: mod.key, view: false, create: false, edit: false, delete: false, export: false, approve: false, manage: false };
            }
            const def = roleDefaultModules.find((d) => d.moduleKey === mod.key);
            return { ...def };
        });
        // ID Card Granular Permissions
        const idCardPermissions = {};
        for (const p of ID_CARD_PERMISSIONS) {
            idCardPermissions[p.code] =
                permissionMode === 'full_access'
                    ? true
                    : permissionMode === 'custom'
                        ? grantedUserPerms.has(p.code)
                        : rolePermSet.has(p.code);
        }
        // Store, Floor & Section Access
        const [locations, floors, sections, empLocs, empFloors, empSections, auditLogs, directoryEmployees] = await Promise.all([
            query('SELECT id, code, name FROM locations WHERE is_active = 1 ORDER BY name'),
            query('SELECT id, location_id, code, name FROM mall_floors WHERE is_active = 1 ORDER BY sort_order, name'),
            query(`SELECT s.id, s.floor_id, s.code, s.name, COALESCE(s.location_id, f.location_id) AS location_id
         FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.is_active = 1 ORDER BY s.name`),
            query('SELECT location_id FROM employee_locations WHERE employee_id = ?', [targetEmployeeId]),
            query('SELECT floor_id FROM employee_floor_access WHERE employee_id = ?', [targetEmployeeId]),
            query('SELECT section_id FROM employee_section_access WHERE employee_id = ?', [targetEmployeeId]),
            query(`SELECT pcl.*, a.full_name AS admin_name
         FROM permission_change_logs pcl
         JOIN employees a ON a.id = pcl.admin_employee_id
         WHERE pcl.target_employee_id = ?
         ORDER BY pcl.created_at DESC
         LIMIT 50`, [targetEmployeeId]),
            query(`SELECT e.id, e.employee_code, e.full_name, e.email, e.location_id, e.floor_id, e.section_id,
                r.name AS role_name, r.level AS role_level, r.slug AS role_slug, l.code AS location_code
         FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN locations l ON l.id = e.location_id
         WHERE e.status <> 'deleted' ORDER BY e.full_name LIMIT 2000`),
        ]);
        const assignedLocationIds = new Set(empLocs.map((r) => Number(r.location_id)));
        if (emp.location_id && assignedLocationIds.size === 0)
            assignedLocationIds.add(Number(emp.location_id));
        const scopedLocations = locationScope === null
            ? locations
            : locations.filter((l) => locationScope.includes(Number(l.id)));
        const scopedFloors = locationScope === null
            ? floors
            : floors.filter((f) => f.location_id !== null && f.location_id !== undefined && locationScope.includes(Number(f.location_id)));
        const scopedSections = locationScope === null
            ? sections
            : sections.filter((s) => s.location_id !== null && s.location_id !== undefined && locationScope.includes(Number(s.location_id)));
        const actorLevel = Number(actor.roleLevel ?? 0);
        const availableDirectory = fullAdmin
            ? directoryEmployees
            : directoryEmployees.filter((e) => {
                if (String(e.role_slug) === 'super_admin')
                    return false;
                if (actorLevel > 0 && Number(e.role_level ?? 0) >= actorLevel)
                    return false;
                if (locationScope !== null && (e.location_id === null || !locationScope.includes(Number(e.location_id))))
                    return false;
                if (structural !== null && !structural.includes(Number(e.id)))
                    return false;
                return true;
            });
        return {
            employee: {
                id: Number(emp.id),
                employeeCode: String(emp.employee_code),
                fullName: String(emp.full_name),
                email: String(emp.email),
                status: String(emp.status),
                roleId: Number(emp.role_id),
                roleName: String(emp.role_name),
                roleSlug: String(emp.role_slug),
                designationTitle: emp.designation_title ? String(emp.designation_title) : 'Staff',
                locationId: emp.location_id ? Number(emp.location_id) : null,
                locationCode: emp.location_code ? String(emp.location_code) : null,
                locationName: emp.location_name ? String(emp.location_name) : null,
            },
            hasAccess: emp.role_slug === 'super_admin' || Number(emp.app_access) === 1,
            // The travel pages are gone; what was saved for them stays in force.
            catalog: MODULE_CATALOG.filter((m) => m.key !== 'travel'),
            idCardCatalog: ID_CARD_PERMISSIONS,
            permissionMode,
            fullProjectAccess: permissionMode === 'full_access',
            idCardMode: profile?.id_card_mode ?? 'none',
            allLocations: Boolean(profile?.all_locations),
            modules,
            roleDefaultModules,
            idCardPermissions,
            storeAccess: {
                allLocations: Boolean(profile?.all_locations),
                locationIds: [...assignedLocationIds],
                floorIds: empFloors.map((r) => Number(r.floor_id)),
                sectionIds: empSections.map((r) => Number(r.section_id)),
                availableLocations: scopedLocations.map((l) => ({ id: Number(l.id), code: String(l.code), name: String(l.name) })),
                availableFloors: scopedFloors.map((f) => ({
                    id: Number(f.id),
                    locationId: f.location_id ? Number(f.location_id) : null,
                    code: String(f.code),
                    name: String(f.name),
                })),
                availableSections: scopedSections.map((s) => ({
                    id: Number(s.id),
                    floorId: s.floor_id ? Number(s.floor_id) : null,
                    code: String(s.code),
                    name: String(s.name),
                })),
                availableEmployees: availableDirectory.map((e) => ({
                    id: Number(e.id),
                    employeeCode: String(e.employee_code),
                    fullName: String(e.full_name),
                    locationId: e.location_id ? Number(e.location_id) : null,
                    locationCode: e.location_code ? String(e.location_code) : null,
                    floorId: e.floor_id ? Number(e.floor_id) : null,
                    sectionId: e.section_id ? Number(e.section_id) : null,
                    roleName: String(e.role_name),
                })),
            },
            auditLogs: auditLogs.map((l) => ({
                id: Number(l.id),
                adminName: String(l.admin_name),
                moduleKey: String(l.module_key),
                actionPerformed: String(l.action_performed),
                previousValue: l.previous_value ? String(l.previous_value) : null,
                newValue: l.new_value ? String(l.new_value) : null,
                locationScope: l.location_scope ? String(l.location_scope) : null,
                createdAt: String(l.created_at),
            })),
        };
    }
    static async saveEmployeeAccess(actor, targetEmployeeId, input, ip) {
        assertCanManageAccess(actor, targetEmployeeId);
        if (!VALID_ACCESS_MODES.includes(input.permissionMode)) {
            throw ApiError.badRequest('Invalid permission mode.');
        }
        const requestedIdCardMode = input.idCardMode ?? 'custom';
        if (!VALID_ID_CARD_MODES.includes(requestedIdCardMode)) {
            throw ApiError.badRequest('Invalid ID card permission mode.');
        }
        const emp = await queryOne(`SELECT e.id, e.full_name, e.role_id, e.location_id, r.slug AS role_slug, r.level AS role_level
       FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.id = ?`, [targetEmployeeId]);
        if (!emp)
            throw ApiError.notFound('Employee not found.');
        const fullAdmin = isFullAccessAdmin(actor);
        const unrestricted = isUnrestrictedAccessAdmin(actor);
        if (!unrestricted) {
            if (emp.role_slug === 'super_admin') {
                throw ApiError.forbidden('You cannot modify access for the Super Admin.');
            }
            if (Number(emp.role_level ?? 0) >= accessLevel(actor)) {
                throw ApiError.forbidden('You cannot modify access for a role at or above your own.');
            }
        }
        const locationScope = fullAdmin ? null : await rawAllowedLocationIds(actor);
        if (!fullAdmin) {
            const structural = await structuralEmployeeIds(actor);
            if (structural !== null && !structural.includes(targetEmployeeId)) {
                throw ApiError.forbidden('This employee is outside your assigned floor or section.');
            }
            if (locationScope !== null) {
                const targetLocationId = emp.location_id ? Number(emp.location_id) : null;
                if (!targetLocationId || !locationScope.includes(targetLocationId)) {
                    throw ApiError.forbidden('This employee belongs to a location outside your access.');
                }
            }
        }
        if ((input.permissionMode === 'full_access' || input.fullProjectAccess) && emp.role_slug !== 'super_admin') {
            throw ApiError.forbidden('Full access belongs to the Super Admin only. Choose the role default or custom permissions.');
        }
        const prevProfile = await queryOne('SELECT * FROM user_access_profiles WHERE employee_id = ?', [targetEmployeeId]);
        if (input.allLocations && !fullAdmin && !Boolean(prevProfile?.all_locations)) {
            throw ApiError.forbidden('Only Full Access Administrators can grant access to all locations.');
        }
        // Normalize and validate store/floor/section selections.
        const uniqueIds = (values) => (values ? [...new Set(values)] : undefined);
        const requestedLocationIds = uniqueIds(input.locationIds);
        const requestedFloorIds = uniqueIds(input.floorIds);
        const requestedSectionIds = uniqueIds(input.sectionIds);
        if (requestedLocationIds !== undefined) {
            const rows = requestedLocationIds.length
                ? await query(`SELECT id FROM locations WHERE is_active = 1 AND id IN (${requestedLocationIds.map(() => '?').join(',')})`, requestedLocationIds)
                : [];
            if (rows.length !== requestedLocationIds.length)
                throw ApiError.badRequest('One or more selected locations are invalid or inactive.');
            if (locationScope !== null) {
                const outside = requestedLocationIds.filter((id) => !locationScope.includes(id));
                if (outside.length > 0)
                    throw ApiError.forbidden('You cannot grant access to locations outside your own scope.');
            }
        }
        const scopeLocationSet = locationScope === null ? null : new Set(locationScope);
        const selectedLocationSet = requestedLocationIds && requestedLocationIds.length > 0 ? new Set(requestedLocationIds) : null;
        if (requestedFloorIds !== undefined && requestedFloorIds.length > 0) {
            const rows = await query(`SELECT id, location_id FROM mall_floors WHERE is_active = 1 AND id IN (${requestedFloorIds.map(() => '?').join(',')})`, requestedFloorIds);
            if (rows.length !== requestedFloorIds.length)
                throw ApiError.badRequest('One or more selected floors are invalid or inactive.');
            if (!fullAdmin) {
                for (const floor of rows) {
                    const locId = floor.location_id ? Number(floor.location_id) : null;
                    if (scopeLocationSet && (!locId || !scopeLocationSet.has(locId))) {
                        throw ApiError.forbidden('You cannot grant access to floors outside your own location scope.');
                    }
                    if (selectedLocationSet && (!locId || !selectedLocationSet.has(locId))) {
                        throw ApiError.badRequest('Selected floors must belong to one of the selected locations.');
                    }
                }
            }
        }
        if (requestedSectionIds !== undefined && requestedSectionIds.length > 0) {
            const rows = await query(`SELECT s.id, COALESCE(s.location_id, f.location_id) AS location_id
         FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
         WHERE s.is_active = 1 AND s.id IN (${requestedSectionIds.map(() => '?').join(',')})`, requestedSectionIds);
            if (rows.length !== requestedSectionIds.length)
                throw ApiError.badRequest('One or more selected sections are invalid or inactive.');
            if (!fullAdmin) {
                for (const section of rows) {
                    const locId = section.location_id ? Number(section.location_id) : null;
                    if (scopeLocationSet && (!locId || !scopeLocationSet.has(locId))) {
                        throw ApiError.forbidden('You cannot grant access to sections outside your own location scope.');
                    }
                    if (selectedLocationSet && (!locId || !selectedLocationSet.has(locId))) {
                        throw ApiError.badRequest('Selected sections must belong to one of the selected locations.');
                    }
                }
            }
        }
        const fullAccess = input.permissionMode === 'full_access' || Boolean(input.fullProjectAccess);
        const mode = fullAccess ? 'full_access' : input.permissionMode;
        const allLocs = fullAccess ? true : Boolean(input.allLocations);
        const idCardMode = fullAccess ? 'full' : requestedIdCardMode;
        // Keep only known catalog modules (ignoring duplicates and unknown keys).
        const catalogByKey = new Map(MODULE_CATALOG.map((m) => [m.key, m]));
        const requestedModules = new Map();
        for (const m of input.modules ?? []) {
            if (catalogByKey.has(m.moduleKey))
                requestedModules.set(m.moduleKey, m);
        }
        const normalizedModules = [...requestedModules.values()].map((m) => {
            const canView = fullAccess ? true : Boolean(m.view);
            return {
                moduleKey: m.moduleKey,
                canView,
                canCreate: fullAccess ? true : (canView && Boolean(m.create)),
                canEdit: fullAccess ? true : (canView && Boolean(m.edit)),
                canDelete: fullAccess ? true : (canView && Boolean(m.delete)),
                canExport: fullAccess ? true : (canView && Boolean(m.export)),
                canApprove: fullAccess ? true : (canView && Boolean(m.approve)),
                canManage: fullAccess ? true : (canView && Boolean(m.manage)),
            };
        });
        const grantedCodes = new Set();
        for (const m of normalizedModules) {
            const def = catalogByKey.get(m.moduleKey);
            if (m.canView)
                def.actions.view?.forEach((c) => grantedCodes.add(c));
            if (m.canCreate)
                def.actions.create?.forEach((c) => grantedCodes.add(c));
            if (m.canEdit)
                def.actions.edit?.forEach((c) => grantedCodes.add(c));
            if (m.canDelete)
                def.actions.delete?.forEach((c) => grantedCodes.add(c));
            if (m.canExport)
                def.actions.export?.forEach((c) => grantedCodes.add(c));
            if (m.canApprove)
                def.actions.approve?.forEach((c) => grantedCodes.add(c));
            if (m.canManage)
                (def.actions.manage ?? def.actions.edit ?? def.actions.approve)?.forEach((c) => grantedCodes.add(c));
        }
        const idCardCatalogCodes = new Set(ID_CARD_PERMISSIONS.map((p) => p.code));
        if (input.idCardPermissions) {
            for (const [code, allowed] of Object.entries(input.idCardPermissions)) {
                if (allowed && idCardCatalogCodes.has(code))
                    grantedCodes.add(code);
            }
        }
        if (idCardMode === 'full' || fullAccess) {
            ID_CARD_PERMISSIONS.forEach((p) => grantedCodes.add(p.code));
        }
        else if (idCardMode === 'view_only') {
            grantedCodes.add('id_card.view');
        }
        if (mode === 'custom' && !fullAdmin) {
            const held = new Set(actor.permissions);
            const missing = [...grantedCodes].filter((code) => !held.has(code) && !actor.permissions.includes('*'));
            if (missing.length > 0) {
                throw ApiError.forbidden(`You cannot grant permissions you do not hold: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '…' : ''}.`);
            }
        }
        const allPermRows = await query('SELECT id, code FROM permissions');
        const permIdByCode = new Map(allPermRows.map((p) => [p.code, Number(p.id)]));
        const prevLocationRows = await query('SELECT location_id FROM employee_locations WHERE employee_id = ?', [targetEmployeeId]);
        const prevLocationIds = new Set(prevLocationRows.map((r) => Number(r.location_id)));
        await transaction(async (conn) => {
            await conn.query(`INSERT INTO user_access_profiles (employee_id, permission_mode, full_project_access, id_card_mode, all_locations, updated_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           permission_mode = VALUES(permission_mode),
           full_project_access = VALUES(full_project_access),
           id_card_mode = VALUES(id_card_mode),
           all_locations = VALUES(all_locations),
           updated_by = VALUES(updated_by)`, [targetEmployeeId, mode, fullAccess ? 1 : 0, idCardMode, allLocs ? 1 : 0, actor.id]);
            // Saving somebody's access is the act of giving it.
            await conn.query('UPDATE employees SET app_access = 1 WHERE id = ?', [targetEmployeeId]);
            // Save module matrix
            await conn.query('DELETE FROM user_module_permissions WHERE employee_id = ?', [targetEmployeeId]);
            for (const m of normalizedModules) {
                await conn.query(`INSERT INTO user_module_permissions
             (employee_id, module_key, can_view, can_create, can_edit, can_delete, can_export, can_approve, can_manage, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                    targetEmployeeId,
                    m.moduleKey,
                    m.canView ? 1 : 0,
                    m.canCreate ? 1 : 0,
                    m.canEdit ? 1 : 0,
                    m.canDelete ? 1 : 0,
                    m.canExport ? 1 : 0,
                    m.canApprove ? 1 : 0,
                    m.canManage ? 1 : 0,
                    actor.id,
                ]);
            }
            // Sync user_permissions
            await conn.query('DELETE FROM user_permissions WHERE employee_id = ?', [targetEmployeeId]);
            if (mode === 'full_access') {
                for (const p of allPermRows) {
                    await conn.query(`INSERT INTO user_permissions (employee_id, permission_id, effect, granted_by) VALUES (?, ?, 'grant', ?)`, [targetEmployeeId, p.id, actor.id]);
                }
            }
            else if (mode === 'custom') {
                for (const code of grantedCodes) {
                    const permId = permIdByCode.get(code);
                    if (permId) {
                        await conn.query(`INSERT IGNORE INTO user_permissions (employee_id, permission_id, effect, granted_by) VALUES (?, ?, 'grant', ?)`, [targetEmployeeId, permId, actor.id]);
                    }
                }
            }
            // Store, Floor & Section access
            if (requestedLocationIds !== undefined) {
                await conn.query('DELETE FROM employee_locations WHERE employee_id = ?', [targetEmployeeId]);
                for (const locId of requestedLocationIds) {
                    await conn.query('INSERT IGNORE INTO employee_locations (employee_id, location_id, granted_by) VALUES (?, ?, ?)', [targetEmployeeId, locId, actor.id]);
                }
            }
            if (requestedFloorIds !== undefined) {
                await conn.query('DELETE FROM employee_floor_access WHERE employee_id = ?', [targetEmployeeId]);
                for (const fId of requestedFloorIds) {
                    await conn.query('INSERT IGNORE INTO employee_floor_access (employee_id, floor_id, granted_by) VALUES (?, ?, ?)', [targetEmployeeId, fId, actor.id]);
                }
            }
            if (requestedSectionIds !== undefined) {
                await conn.query('DELETE FROM employee_section_access WHERE employee_id = ?', [targetEmployeeId]);
                for (const sId of requestedSectionIds) {
                    await conn.query('INSERT IGNORE INTO employee_section_access (employee_id, section_id, granted_by) VALUES (?, ?, ?)', [targetEmployeeId, sId, actor.id]);
                }
            }
            const locScopeSummary = allLocs ? 'ALL_LOCATIONS' : (requestedLocationIds ?? []).join(',');
            await conn.query(`INSERT INTO permission_change_logs
           (admin_employee_id, target_employee_id, module_key, action_performed, previous_value, new_value, location_scope)
         VALUES (?, ?, ?, ?, ?, ?, ?)`, [
                actor.id,
                targetEmployeeId,
                fullAccess ? 'ALL_MODULES' : 'USER_ACCESS_MATRIX',
                fullAccess ? 'GRANT_FULL_PROJECT_ACCESS' : mode === 'role_default' ? 'RESET_TO_ROLE_DEFAULTS' : 'SAVE_CUSTOM_PERMISSIONS',
                prevProfile ? JSON.stringify({ mode: prevProfile.permission_mode, full: prevProfile.full_project_access, idCardMode: prevProfile.id_card_mode }) : 'role_default',
                JSON.stringify({ mode, fullAccess, idCardMode, grantedModules: normalizedModules.filter((m) => m.canView).length }),
                locScopeSummary,
            ]);
        });
        await recordAudit({
            actorId: actor.id,
            action: 'user_access.update',
            entityType: 'employee',
            entityId: targetEmployeeId,
            after: { mode, fullAccess, idCardMode, allLocs },
            ip,
        });
        // Immediate real-time permission refresh for active user sessions
        emitToEmployee(targetEmployeeId, 'permissions:updated', { employeeId: targetEmployeeId });
        // Backend trigger rules react to the persisted change (for example, revoke
        // protected data access immediately when a location was removed).
        const nextLocationIds = requestedLocationIds ?? [...prevLocationIds];
        const removedLocationIds = [...prevLocationIds].filter((id) => !nextLocationIds.includes(id));
        const triggerPayload = {
            employeeId: targetEmployeeId,
            employeeName: emp.full_name,
            roleSlug: emp.role_slug,
            locationId: nextLocationIds[0] ?? null,
            locationIds: nextLocationIds,
            removedLocationIds,
            floorIds: requestedFloorIds ?? [],
            sectionIds: requestedSectionIds ?? [],
            floorId: requestedFloorIds?.[0] ?? null,
            sectionId: requestedSectionIds?.[0] ?? null,
            mode,
        };
        await TriggerRuleService.run('permission.saved', triggerPayload, actor.id).catch(() => 0);
        if (removedLocationIds.length > 0)
            await TriggerRuleService.run('location.access_removed', triggerPayload, actor.id).catch(() => 0);
        if ((requestedSectionIds ?? []).length > 0)
            await TriggerRuleService.run('section.assigned', triggerPayload, actor.id).catch(() => 0);
        if ((requestedFloorIds ?? []).length > 0)
            await TriggerRuleService.run('location.assigned', triggerPayload, actor.id).catch(() => 0);
        return { ok: true, mode, fullAccess, idCardMode, removedLocationIds, triggersExecuted: true };
    }
    static async saveEmployeeLocationAccess(actor, targetEmployeeId, input, ip) {
        assertCanManageAccess(actor, targetEmployeeId);
        const emp = await queryOne(`SELECT e.id, e.full_name, e.location_id, r.slug AS role_slug, r.level AS role_level
       FROM employees e JOIN roles r ON r.id = e.role_id
       WHERE e.id = ?`, [targetEmployeeId]);
        if (!emp)
            throw ApiError.notFound('Employee not found.');
        const fullAdmin = isFullAccessAdmin(actor);
        const unrestricted = isUnrestrictedAccessAdmin(actor);
        if (!unrestricted) {
            if (emp.role_slug === 'super_admin') {
                throw ApiError.forbidden('You cannot modify access for the Super Admin.');
            }
            if (Number(emp.role_level ?? 0) >= accessLevel(actor)) {
                throw ApiError.forbidden('You cannot modify access for a role at or above your own.');
            }
        }
        const locationScope = fullAdmin ? null : await rawAllowedLocationIds(actor);
        const prevProfile = await queryOne('SELECT all_locations FROM user_access_profiles WHERE employee_id = ?', [targetEmployeeId]);
        if (input.allLocations && !fullAdmin && !Boolean(prevProfile?.all_locations)) {
            throw ApiError.forbidden('Only Super Admin or Full Access administrators can grant All-Location access.');
        }
        const nextIds = Array.from(new Set((input.locationIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0)));
        if (locationScope !== null) {
            const outside = nextIds.filter((id) => !locationScope.includes(id));
            if (outside.length > 0) {
                throw ApiError.forbidden('You cannot grant access to locations outside your own permitted scope.');
            }
        }
        const prevLocationRows = await query('SELECT location_id FROM employee_locations WHERE employee_id = ?', [targetEmployeeId]);
        const prevLocationIds = prevLocationRows.map((r) => Number(r.location_id));
        await transaction(async (conn) => {
            await conn.query(`INSERT INTO user_access_profiles (employee_id, permission_mode, full_project_access, id_card_mode, all_locations, updated_by)
         VALUES (?, 'role_default', 0, 'none', ?, ?)
         ON DUPLICATE KEY UPDATE all_locations = VALUES(all_locations), updated_by = VALUES(updated_by)`, [targetEmployeeId, input.allLocations ? 1 : 0, actor.id]);
            await conn.query('DELETE FROM employee_locations WHERE employee_id = ?', [targetEmployeeId]);
            for (const locId of nextIds) {
                await conn.query('INSERT IGNORE INTO employee_locations (employee_id, location_id, granted_by) VALUES (?, ?, ?)', [targetEmployeeId, locId, actor.id]);
            }
            await conn.query(`INSERT INTO permission_change_logs
           (admin_employee_id, target_employee_id, module_key, action_performed, previous_value, new_value, location_scope)
         VALUES (?, ?, 'LOCATION_ACCESS', 'SAVE_LOCATION_ACCESS', ?, ?, ?)`, [
                actor.id,
                targetEmployeeId,
                JSON.stringify({ allLocations: Boolean(prevProfile?.all_locations), locationIds: prevLocationIds }),
                JSON.stringify({ allLocations: input.allLocations, locationIds: nextIds }),
                input.allLocations ? 'ALL_LOCATIONS' : nextIds.join(','),
            ]);
        });
        await recordAudit({
            actorId: actor.id,
            action: 'user_access.locations.update',
            entityType: 'employee',
            entityId: targetEmployeeId,
            before: { allLocations: Boolean(prevProfile?.all_locations), locationIds: prevLocationIds },
            after: { allLocations: input.allLocations, locationIds: nextIds },
            ip,
        });
        emitToEmployee(targetEmployeeId, 'permissions:updated', { employeeId: targetEmployeeId });
        return { ok: true, allLocations: input.allLocations, locationIds: nextIds };
    }
}
//# sourceMappingURL=UserAccessService.js.map