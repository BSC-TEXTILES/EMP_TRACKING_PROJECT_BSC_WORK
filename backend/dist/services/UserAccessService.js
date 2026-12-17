import { query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { emitToEmployee } from '../realtime/io.js';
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
        label: 'Daily Checklist (SOP)',
        category: 'MALL OPERATIONS',
        actions: {
            view: ['checklist.view.all', 'checklist.view.own'],
            create: ['checklist.manage'],
            edit: ['checklist.manage'],
            export: ['mall.reports.view'],
            approve: ['checklist.manage'],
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
        label: 'HR Dashboard & Payroll',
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
function assertCanManageAccess(actor, targetEmployeeId) {
    const isAdmin = actor.roleSlug === 'super_admin' ||
        actor.permissions.includes('roles.manage') ||
        actor.permissions.includes('employees.manage') ||
        actor.permissions.includes('admin.dashboard') ||
        (actor.roleLevel ?? 0) >= 80;
    if (!isAdmin) {
        throw ApiError.forbidden('Only authorized administrators can manage employee access.');
    }
    if (actor.id === targetEmployeeId && actor.roleSlug !== 'super_admin') {
        throw ApiError.forbidden('You cannot modify your own permission profile.');
    }
}
export class UserAccessService {
    static async listEmployeesAccessSummary(actor, search) {
        assertCanManageAccess(actor, -1);
        const clauses = ["e.status <> 'deleted'"];
        const params = [];
        if (search?.trim()) {
            const term = `%${search.trim()}%`;
            clauses.push('(e.full_name LIKE ? OR e.email LIKE ? OR e.employee_code LIKE ?)');
            params.push(term, term, term);
        }
        const rows = await query(`SELECT e.id, e.employee_code, e.full_name, e.email, e.status,
              r.id AS role_id, r.name AS role_name, r.slug AS role_slug,
              dg.title AS designation_title,
              l.id AS location_id, l.code AS location_code, l.name AS location_name,
              uap.permission_mode, uap.full_project_access, uap.id_card_mode,
              (SELECT COUNT(*) FROM user_module_permissions ump WHERE ump.employee_id = e.id AND ump.can_view = 1) AS custom_module_count,
              (SELECT COUNT(*) FROM role_permissions rp WHERE rp.role_id = e.role_id) AS role_perm_count
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN user_access_profiles uap ON uap.employee_id = e.id
       WHERE ${clauses.join(' AND ')}
       ORDER BY e.full_name ASC
       LIMIT 300`, params);
        return rows.map((r) => {
            const mode = r.permission_mode ?? 'role_default';
            const full = Boolean(r.full_project_access);
            return {
                id: Number(r.id),
                employeeCode: String(r.employee_code),
                fullName: String(r.full_name),
                email: String(r.email),
                status: String(r.status),
                roleId: Number(r.role_id),
                roleName: String(r.role_name),
                roleSlug: String(r.role_slug),
                designationTitle: r.designation_title ? String(r.designation_title) : 'Staff',
                locationCode: r.location_code ? String(r.location_code) : null,
                locationName: r.location_name ? String(r.location_name) : null,
                permissionMode: full ? 'full_access' : mode,
                fullProjectAccess: full,
                idCardMode: r.id_card_mode ?? 'none',
                assignedModuleCount: full
                    ? MODULE_CATALOG.length
                    : mode === 'custom'
                        ? Number(r.custom_module_count ?? 0)
                        : Number(r.role_perm_count ?? 0),
            };
        });
    }
    static async getEmployeeAccess(actor, targetEmployeeId) {
        assertCanManageAccess(actor, targetEmployeeId);
        const emp = await queryOne(`SELECT e.id, e.employee_code, e.full_name, e.email, e.status, e.role_id, e.location_id,
              r.name AS role_name, r.slug AS role_slug, dg.title AS designation_title,
              l.code AS location_code, l.name AS location_name
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       LEFT JOIN designations dg ON dg.id = e.designation_id
       LEFT JOIN locations l ON l.id = e.location_id
       WHERE e.id = ?`, [targetEmployeeId]);
        if (!emp)
            throw ApiError.notFound('Employee not found.');
        const profile = await queryOne('SELECT * FROM user_access_profiles WHERE employee_id = ?', [targetEmployeeId]);
        const rolePermRows = await query('SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?', [emp.role_id]);
        const rolePermSet = new Set(rolePermRows.map((r) => r.code));
        const savedModules = await query('SELECT * FROM user_module_permissions WHERE employee_id = ?', [targetEmployeeId]);
        const savedMap = new Map(savedModules.map((r) => [String(r.module_key), r]));
        const userPermRows = await query('SELECT p.code, up.effect FROM user_permissions up JOIN permissions p ON p.id = up.permission_id WHERE up.employee_id = ?', [targetEmployeeId]);
        const grantedUserPerms = new Set(userPermRows.filter((r) => r.effect === 'grant').map((r) => r.code));
        const permissionMode = profile?.full_project_access
            ? 'full_access'
            : (profile?.permission_mode ?? 'role_default');
        const roleDefaultModules = MODULE_CATALOG.map((mod) => {
            const hasAny = (codes) => Boolean(codes?.some((c) => rolePermSet.has(c)));
            const create = hasAny(mod.actions.create);
            const edit = hasAny(mod.actions.edit);
            const del = hasAny(mod.actions.delete);
            const exp = hasAny(mod.actions.export);
            const approve = hasAny(mod.actions.approve);
            const view = hasAny(mod.actions.view) || create || edit || del || exp || approve;
            return {
                moduleKey: mod.key,
                view,
                create,
                edit,
                delete: del,
                export: exp,
                approve,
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
                };
            }
            const saved = savedMap.get(mod.key);
            if (permissionMode === 'custom' && saved) {
                return {
                    moduleKey: mod.key,
                    view: Boolean(saved.can_view),
                    create: Boolean(saved.can_create),
                    edit: Boolean(saved.can_edit),
                    delete: Boolean(saved.can_delete),
                    export: Boolean(saved.can_export),
                    approve: Boolean(saved.can_approve),
                };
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
        const [locations, floors, sections, empLocs, empFloors, empSections, auditLogs] = await Promise.all([
            query('SELECT id, code, name FROM locations WHERE is_active = 1 ORDER BY name'),
            query('SELECT id, location_id, code, name FROM mall_floors WHERE is_active = 1 ORDER BY sort_order, name'),
            query('SELECT id, floor_id, code, name FROM mall_sections WHERE is_active = 1 ORDER BY name'),
            query('SELECT location_id FROM employee_locations WHERE employee_id = ?', [targetEmployeeId]),
            query('SELECT floor_id FROM employee_floor_access WHERE employee_id = ?', [targetEmployeeId]),
            query('SELECT section_id FROM employee_section_access WHERE employee_id = ?', [targetEmployeeId]),
            query(`SELECT pcl.*, a.full_name AS admin_name
         FROM permission_change_logs pcl
         JOIN employees a ON a.id = pcl.admin_employee_id
         WHERE pcl.target_employee_id = ?
         ORDER BY pcl.created_at DESC
         LIMIT 50`, [targetEmployeeId]),
        ]);
        const assignedLocationIds = new Set(empLocs.map((r) => Number(r.location_id)));
        if (emp.location_id && assignedLocationIds.size === 0)
            assignedLocationIds.add(Number(emp.location_id));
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
            catalog: MODULE_CATALOG,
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
                availableLocations: locations.map((l) => ({ id: Number(l.id), code: String(l.code), name: String(l.name) })),
                availableFloors: floors.map((f) => ({
                    id: Number(f.id),
                    locationId: f.location_id ? Number(f.location_id) : null,
                    code: String(f.code),
                    name: String(f.name),
                })),
                availableSections: sections.map((s) => ({
                    id: Number(s.id),
                    floorId: s.floor_id ? Number(s.floor_id) : null,
                    code: String(s.code),
                    name: String(s.name),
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
        const emp = await queryOne('SELECT id, full_name, role_id FROM employees WHERE id = ?', [targetEmployeeId]);
        if (!emp)
            throw ApiError.notFound('Employee not found.');
        const fullAccess = input.permissionMode === 'full_access' || Boolean(input.fullProjectAccess);
        const mode = fullAccess ? 'full_access' : input.permissionMode;
        const allLocs = fullAccess ? true : Boolean(input.allLocations);
        const idCardMode = fullAccess ? 'full' : (input.idCardMode ?? 'custom');
        const prevProfile = await queryOne('SELECT * FROM user_access_profiles WHERE employee_id = ?', [targetEmployeeId]);
        const allPermRows = await query('SELECT id, code FROM permissions');
        const permIdByCode = new Map(allPermRows.map((p) => [p.code, Number(p.id)]));
        await transaction(async (conn) => {
            await conn.query(`INSERT INTO user_access_profiles (employee_id, permission_mode, full_project_access, id_card_mode, all_locations, updated_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           permission_mode = VALUES(permission_mode),
           full_project_access = VALUES(full_project_access),
           id_card_mode = VALUES(id_card_mode),
           all_locations = VALUES(all_locations),
           updated_by = VALUES(updated_by)`, [targetEmployeeId, mode, fullAccess ? 1 : 0, idCardMode, allLocs ? 1 : 0, actor.id]);
            // Save module matrix
            await conn.query('DELETE FROM user_module_permissions WHERE employee_id = ?', [targetEmployeeId]);
            const grantedCodes = new Set();
            for (const m of input.modules) {
                const anyAction = m.create || m.edit || m.delete || m.export || m.approve;
                const canView = fullAccess ? true : (m.view || anyAction);
                const canCreate = fullAccess ? true : (canView && m.create);
                const canEdit = fullAccess ? true : (canView && m.edit);
                const canDelete = fullAccess ? true : (canView && m.delete);
                const canExport = fullAccess ? true : (canView && m.export);
                const canApprove = fullAccess ? true : (canView && m.approve);
                await conn.query(`INSERT INTO user_module_permissions
             (employee_id, module_key, can_view, can_create, can_edit, can_delete, can_export, can_approve, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                    targetEmployeeId,
                    m.moduleKey,
                    canView ? 1 : 0,
                    canCreate ? 1 : 0,
                    canEdit ? 1 : 0,
                    canDelete ? 1 : 0,
                    canExport ? 1 : 0,
                    canApprove ? 1 : 0,
                    actor.id,
                ]);
                const def = MODULE_CATALOG.find((c) => c.key === m.moduleKey);
                if (def) {
                    if (canView)
                        def.actions.view?.forEach((c) => grantedCodes.add(c));
                    if (canCreate)
                        def.actions.create?.forEach((c) => grantedCodes.add(c));
                    if (canEdit)
                        def.actions.edit?.forEach((c) => grantedCodes.add(c));
                    if (canDelete)
                        def.actions.delete?.forEach((c) => grantedCodes.add(c));
                    if (canExport)
                        def.actions.export?.forEach((c) => grantedCodes.add(c));
                    if (canApprove)
                        def.actions.approve?.forEach((c) => grantedCodes.add(c));
                }
            }
            // Add granular ID Card permissions
            if (input.idCardPermissions) {
                for (const [code, allowed] of Object.entries(input.idCardPermissions)) {
                    if (allowed)
                        grantedCodes.add(code);
                }
            }
            if (idCardMode === 'full' || fullAccess) {
                ID_CARD_PERMISSIONS.forEach((p) => grantedCodes.add(p.code));
            }
            else if (idCardMode === 'view_only') {
                grantedCodes.add('id_card.view');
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
            if (input.locationIds !== undefined) {
                await conn.query('DELETE FROM employee_locations WHERE employee_id = ?', [targetEmployeeId]);
                for (const locId of input.locationIds) {
                    await conn.query('INSERT IGNORE INTO employee_locations (employee_id, location_id, granted_by) VALUES (?, ?, ?)', [targetEmployeeId, locId, actor.id]);
                }
            }
            if (input.floorIds !== undefined) {
                await conn.query('DELETE FROM employee_floor_access WHERE employee_id = ?', [targetEmployeeId]);
                for (const fId of input.floorIds) {
                    await conn.query('INSERT IGNORE INTO employee_floor_access (employee_id, floor_id, granted_by) VALUES (?, ?, ?)', [targetEmployeeId, fId, actor.id]);
                }
            }
            if (input.sectionIds !== undefined) {
                await conn.query('DELETE FROM employee_section_access WHERE employee_id = ?', [targetEmployeeId]);
                for (const sId of input.sectionIds) {
                    await conn.query('INSERT IGNORE INTO employee_section_access (employee_id, section_id, granted_by) VALUES (?, ?, ?)', [targetEmployeeId, sId, actor.id]);
                }
            }
            const locScopeSummary = allLocs ? 'ALL_LOCATIONS' : (input.locationIds ?? []).join(',');
            await conn.query(`INSERT INTO permission_change_logs
           (admin_employee_id, target_employee_id, module_key, action_performed, previous_value, new_value, location_scope)
         VALUES (?, ?, ?, ?, ?, ?, ?)`, [
                actor.id,
                targetEmployeeId,
                fullAccess ? 'ALL_MODULES' : 'USER_ACCESS_MATRIX',
                fullAccess ? 'GRANT_FULL_PROJECT_ACCESS' : mode === 'role_default' ? 'RESET_TO_ROLE_DEFAULTS' : 'SAVE_CUSTOM_PERMISSIONS',
                prevProfile ? JSON.stringify({ mode: prevProfile.permission_mode, full: prevProfile.full_project_access, idCardMode: prevProfile.id_card_mode }) : 'role_default',
                JSON.stringify({ mode, fullAccess, idCardMode, grantedModules: input.modules.filter((m) => m.view).length }),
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
        return { ok: true, mode, fullAccess, idCardMode };
    }
}
//# sourceMappingURL=UserAccessService.js.map