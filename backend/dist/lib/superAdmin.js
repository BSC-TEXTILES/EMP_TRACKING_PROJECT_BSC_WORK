import { query, queryOne } from '../db/index.js';
import { ApiError } from './http.js';
const isSuper = async (employeeIds) => employeeIds.length === 0 ? new Set() : new Set((await query("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.id IN (?)", [employeeIds])).map((r) => Number(r.id)));
/** The Super Admin follows everybody's work and gets none. Use this where a person was chosen by name. */
export async function assertNoSuperAdmin(employeeIds) {
    if ((await isSuper(employeeIds)).size > 0)
        throw ApiError.badRequest('The Super Admin only follows the work and gets no tasks. Choose someone else.');
}
/** The same rule where a whole group was chosen: the Super Admin is left out of it. */
export async function withoutSuperAdmin(employeeIds) {
    const found = await isSuper(employeeIds);
    return employeeIds.filter((id) => !found.has(id));
}
/**
 * There is exactly one Super Admin account (startup keeps it, see index.ts). Every path that
 * writes employees.role_id calls this, so nobody else can be given the role from the app and
 * the account cannot lose it.
 */
export async function assertSingleSuperAdmin(roleId, employeeIds = []) {
    if (!roleId)
        return;
    const role = await queryOne('SELECT slug, level FROM roles WHERE id = ?', [roleId]);
    const superIds = new Set((await query("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active'")).map((r) => Number(r.id)));
    if (role && (role.slug === 'super_admin' || Number(role.level) >= 100)) {
        if (employeeIds.length === 0 || employeeIds.some((id) => !superIds.has(id))) {
            throw ApiError.forbidden('Only one person can be Super Admin. Choose another role.');
        }
        return;
    }
    if (superIds.size <= 1 && employeeIds.some((id) => superIds.has(id))) {
        throw ApiError.forbidden('This is the only Super Admin account. Its role cannot be changed.');
    }
}
//# sourceMappingURL=superAdmin.js.map