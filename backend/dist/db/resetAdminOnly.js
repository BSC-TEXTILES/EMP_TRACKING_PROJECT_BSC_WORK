import { transaction } from './index.js';
import { broadcastEvent } from '../realtime/io.js';
/**
 * Removes all operational, demo, employee, floor, section, department, designation,
 * attendance, grooming, stock, sales, and audit data, leaving ONLY:
 * - Super Admin employee account(s) and their active sessions
 * - Core roles, permissions, and system_settings
 * - The Super Admin's primary location (if any) so the UI shell stays valid
 */
export async function resetDatabaseToAdminOnly(actorId) {
    const result = await transaction(async (conn) => {
        const [adminRows] = await conn.query(`SELECT e.id, e.location_id
       FROM employees e
       JOIN roles r ON r.id = e.role_id
       WHERE r.slug = 'super_admin' AND e.status <> 'deleted'`);
        const admins = adminRows;
        if (admins.length === 0) {
            throw new Error('Cannot reset: no active super_admin account found.');
        }
        const adminIds = admins.map((a) => Number(a.id));
        const adminMarks = adminIds.map(() => '?').join(',');
        const keepLocId = admins.find((a) => a.location_id)?.location_id ?? null;
        const [empCountRows] = await conn.query(`SELECT COUNT(*) AS cnt FROM employees WHERE id NOT IN (${adminMarks})`, adminIds);
        const removedEmployees = Number(empCountRows[0]?.cnt ?? 0);
        const [desigCountRows] = await conn.query('SELECT COUNT(*) AS cnt FROM designations');
        const removedDesignations = Number(desigCountRows[0]?.cnt ?? 0);
        await conn.query('SET FOREIGN_KEY_CHECKS = 0');
        try {
            const truncateIfExists = async (table) => {
                try {
                    await conn.query(`TRUNCATE TABLE \`${table}\``);
                }
                catch {
                    try {
                        await conn.query(`DELETE FROM \`${table}\``);
                    }
                    catch {
                        // table may not exist in this deployment
                    }
                }
            };
            const tablesToClear = [
                'attendance_breaks',
                'attendance_change_log',
                'attendance_logs',
                'attendance',
                'employee_grooming_checklists',
                'grooming_checklist_policies',
                'holiday_locations',
                'holidays',
                'leave_requests',
                'leave_balances',
                'task_comments',
                'task_assignments',
                'tasks',
                'ticket_messages',
                'tickets',
                'issue_comments',
                'issues',
                'notifications',
                'chat_messages',
                'chat_participants',
                'chat_threads',
                'internal_emails',
                'daily_reports',
                'department_eod_reports',
                'mall_stock_items',
                'mall_sales_records',
                'mall_daily_checklists',
                'store_audit_sops',
                'role_sop_assignments',
                'supervisor_assignments',
                'org_assignment_audit',
                'location_audit_logs',
                'permission_audit_logs',
                'activity_logs',
                'activity_sessions',
                'employee_locations',
                'location_hr_assignments',
                'employee_group_members',
                'workforce_groups',
                'mall_sections',
                'mall_floors',
                'departments',
                'designations',
                'audit_logs',
            ];
            for (const table of tablesToClear) {
                await truncateIfExists(table);
            }
            // Remove all non-super-admin sessions and employees
            await conn.query(`DELETE FROM employee_sessions WHERE employee_id NOT IN (${adminMarks})`, adminIds);
            await conn.query(`DELETE FROM employees WHERE id NOT IN (${adminMarks})`, adminIds);
            // Clear org/designation references on the kept super_admin account(s)
            await conn.query(`UPDATE employees
         SET department_id = NULL,
             designation_id = NULL,
             manager_id = NULL,
             hr_representative_id = NULL,
             group_id = NULL,
             team_leader_id = NULL,
             floor_id = NULL,
             section_id = NULL,
             location_id = ?
         WHERE id IN (${adminMarks})`, [keepLocId, ...adminIds]);
            // Keep only the single primary location (if any) so the admin shell stays valid
            if (keepLocId) {
                await conn.query('DELETE FROM locations WHERE id <> ?', [keepLocId]);
                await conn.query('UPDATE locations SET is_active = 1 WHERE id = ?', [keepLocId]);
            }
            else {
                await conn.query('DELETE FROM locations');
            }
            await conn.query(`INSERT INTO system_settings (setting_key, setting_value, updated_by)
         VALUES ('admin_only_mode', '1', ?)
         ON DUPLICATE KEY UPDATE setting_value = '1', updated_by = VALUES(updated_by)`, [actorId ?? adminIds[0]]);
        }
        finally {
            await conn.query('SET FOREIGN_KEY_CHECKS = 1');
        }
        return {
            keptAdmins: admins.length,
            removedEmployees,
            removedDesignations,
        };
    });
    try {
        broadcastEvent('employees:updated', { reset: true });
        broadcastEvent('departments:updated', { reset: true });
        broadcastEvent('mall:updated', { reset: true });
        broadcastEvent('org:structure-updated', { reset: true });
    }
    catch {
        // ignore if socket server is not initialized (CLI mode)
    }
    return result;
}
//# sourceMappingURL=resetAdminOnly.js.map