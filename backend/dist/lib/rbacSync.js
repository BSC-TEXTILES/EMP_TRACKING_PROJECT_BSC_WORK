import { execute, query } from '../db/index.js';
import { PERMISSION_DEFINITIONS, ROLE_DEFINITIONS } from './rbac.js';
/**
 * Brings the live permission catalogue in line with the code on every start.
 *
 * Seed/setup only run once, so permissions and roles added later never reached
 * an existing installation and roles silently lacked access. This is additive:
 *  - missing system roles are created with their full default permissions;
 *  - a permission that is new to this database is granted to every system role
 *    whose definition includes it.
 * Permissions an administrator removed from a role are never re-added, because
 * only permissions created during this run are granted to existing roles.
 */
export async function syncRbac() {
    const existing = new Set((await query('SELECT code FROM permissions')).map((p) => p.code));
    const newPermissions = [];
    for (const permission of PERMISSION_DEFINITIONS) {
        if (existing.has(permission.code)) {
            // The billing permissions were first added without a module, so Roles listed them under an empty name.
            await execute("UPDATE permissions SET module = ?, action = ? WHERE code = ? AND module = ''", [permission.module, permission.action, permission.code]);
            continue;
        }
        await execute('INSERT IGNORE INTO permissions (code, module, action, description) VALUES (?, ?, ?, ?)', [
            permission.code,
            permission.module,
            permission.action,
            permission.description,
        ]);
        newPermissions.push(permission.code);
    }
    const roleRows = await query('SELECT id, slug FROM roles');
    const roleIds = new Map(roleRows.map((r) => [r.slug, Number(r.id)]));
    const newRoles = [];
    for (const role of ROLE_DEFINITIONS) {
        if (roleIds.has(role.slug))
            continue;
        const result = await execute('INSERT IGNORE INTO roles (name, slug, category, level, description, is_system) VALUES (?, ?, ?, ?, ?, 1)', [role.name, role.slug, role.category, role.level, role.description]);
        if (result.insertId) {
            roleIds.set(role.slug, Number(result.insertId));
            newRoles.push(role.slug);
        }
    }
    const permissionIds = new Map((await query('SELECT id, code FROM permissions')).map((p) => [p.code, Number(p.id)]));
    const fresh = new Set(newPermissions);
    for (const role of ROLE_DEFINITIONS) {
        const roleId = roleIds.get(role.slug);
        if (!roleId)
            continue;
        const isNewRole = newRoles.includes(role.slug);
        for (const code of new Set(role.permissions)) {
            if (!isNewRole && !fresh.has(code))
                continue;
            const permissionId = permissionIds.get(code);
            if (permissionId) {
                await execute('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [roleId, permissionId]);
            }
        }
    }
    await linkDefaultSops(roleIds);
    await raiseDataAnalyst(roleIds.get('data_analyst'), permissionIds);
    await grantOnce('junior_admin_sees_store', roleIds.get('junior_admin_manager'), permissionIds.get('attendance.view.all'));
    // HR of a store answers leave, also when they are not the HR Manager.
    await grantOnce('hr_executive_answers_leave', roleIds.get('hr_executive'), permissionIds.get('leave.approve.hr'));
    return { newPermissions, newRoles };
}
/**
 * The Data Analyst became an administrator role. An existing database gets the new permissions and
 * level once; what an administrator changes on the role afterwards is never overridden.
 */
async function raiseDataAnalyst(roleId, permissionIds) {
    const KEY = 'data_analyst_is_admin';
    const role = ROLE_DEFINITIONS.find((r) => r.slug === 'data_analyst');
    if (!roleId || !role)
        return;
    try {
        if ((await query('SELECT 1 FROM system_settings WHERE setting_key = ?', [KEY])).length > 0)
            return;
        for (const code of new Set(role.permissions)) {
            const permissionId = permissionIds.get(code);
            if (permissionId)
                await execute('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [roleId, permissionId]);
        }
        await execute('UPDATE roles SET level = ?, description = ? WHERE id = ? AND level < ?', [role.level, role.description, roleId, role.level]);
        await execute("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, 'true')", [KEY]);
    }
    catch (err) {
        console.warn('[rbac] Data Analyst role not updated:', err);
    }
}
/**
 * Gives an existing role a right it needs for its work, once; an administrator who takes it away again
 * is not overridden. The Junior Admin Manager works for the whole store but saw only people who report
 * to them, which is nobody; an HR Executive is told about leave but could not answer it.
 */
async function grantOnce(key, roleId, permissionId) {
    if (!roleId || !permissionId)
        return;
    try {
        if ((await query('SELECT 1 FROM system_settings WHERE setting_key = ?', [key])).length > 0)
            return;
        await execute('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [roleId, permissionId]);
        await execute("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, 'true')", [key]);
    }
    catch (err) {
        console.warn(`[rbac] ${key} not applied:`, err);
    }
}
/** Code prefix of each default SOP (migration 077) and the role it was written for. */
const DEFAULT_SOP_ROLES = {
    BILL: 'billing_supervisor', CASH: 'cashier_supervisor', SAREE: 'saree_section_supervisor', KIDS: 'kids_supervisor',
    LADIES: 'ladies_supervisor', MENS: 'mens_supervisor', VM: 'visual_merchandising', DA: 'data_analyst',
    FOM: 'floor_operations_manager', ASM: 'assistant_store_manager', JAM: 'junior_admin_manager',
    STK: 'stock_inward_outward_manager', TLR: 'tailors', PCK: 'packing_supervisor', MNT: 'floor_maintenance_supervisor',
};
/**
 * Migration 077 adds the default SOPs before these roles exist on a new database, which
 * left every SOP without a role and therefore shown to everyone. Links them once; a
 * later choice by an administrator to open an SOP to all roles is never overridden.
 */
export async function linkDefaultSops(roleIds) {
    const KEY = 'sop_default_roles_linked';
    try {
        if ((await query('SELECT 1 FROM system_settings WHERE setting_key = ?', [KEY])).length > 0)
            return 0;
        let linked = 0;
        for (const [prefix, slug] of Object.entries(DEFAULT_SOP_ROLES)) {
            const roleId = roleIds.get(slug);
            if (!roleId)
                continue;
            const code = `^SOP-${prefix}-[0-9]$`;
            // Target first, then audience: matching reads these two, and an SOP left on 'everyone' would show to all.
            await execute(`INSERT IGNORE INTO role_sop_targets (template_id, target_type, target_id)
         SELECT id, 'role', ? FROM role_sop_templates WHERE role_id IS NULL AND code REGEXP ?`, [roleId, code]);
            const res = await execute("UPDATE role_sop_templates SET role_id = ?, audience = 'targeted' WHERE role_id IS NULL AND code REGEXP ?", [roleId, code]);
            linked += res.affectedRows;
        }
        await execute("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, 'true')", [KEY]);
        return linked;
    }
    catch (err) {
        console.warn('[rbac] default SOP roles not linked:', err);
        return 0;
    }
}
//# sourceMappingURL=rbacSync.js.map