import fs from 'node:fs/promises';
import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds } from '../lib/scope.js';
import type { AuthUser } from './AuthService.js';
import { FileService } from './FileService.js';

/** The ID cards of a department at once, with the photo the heads already took. */

export const mayPrintIdCards = (user: AuthUser): boolean =>
  user.permissions.includes('*') || user.permissions.includes('employees.manage') || user.permissions.includes('id_card.print');

async function scoped(user: AuthUser): Promise<{ sql: string; params: unknown[] }> {
  if (!mayPrintIdCards(user)) throw ApiError.forbidden('You do not have permission to print ID cards.');
  const stores = await allowedLocationIds(user);
  if (stores === null) return { sql: "e.status = 'active'", params: [] };
  return stores.length ? { sql: "e.status = 'active' AND e.location_id IN (?)", params: [stores] } : { sql: '1 = 0', params: [] };
}

/** The newest photo handed in for the card that was not refused. */
const PHOTO_SQL = `(SELECT MAX(p.id) FROM employee_documents p WHERE p.employee_id = e.id AND p.document_type = 'id_photo' AND p.removed_at IS NULL AND p.status <> 'rejected' AND p.storage_key IS NOT NULL)`;

export class IdCardService {
  static async list(user: AuthUser, f: { locationId?: number; departmentId?: number; sectionId?: number; search?: string }) {
    const scope = await scoped(user);
    const where = [scope.sql];
    const params = [...scope.params];
    for (const [column, value] of [['e.location_id', f.locationId], ['e.department_id', f.departmentId], ['e.section_id', f.sectionId]] as const) if (value) { where.push(`${column} = ?`); params.push(value); }
    if (f.search) {
      const like = `%${f.search.replace(/[\\%_]/g, '\\$&')}%`;
      where.push('(e.full_name LIKE ? OR e.employee_code LIKE ?)');
      params.push(like, like);
    }
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.employee_code, e.full_name, e.photo_url, e.blood_group, dg.title AS designation, d.name AS department, l.name AS store, ${PHOTO_SQL} AS photo_id,
              (SELECT MAX(i.printed_at) FROM employee_id_card_prints i WHERE i.employee_id = e.id) AS printed_at
       FROM employees e LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN locations l ON l.id = e.location_id
       WHERE ${where.join(' AND ')} ORDER BY e.full_name, e.id LIMIT 1000`, params);
    const text = (v: unknown) => (v ? String(v) : null);
    return {
      employees: rows.map((r) => ({
        id: Number(r.id), employeeCode: String(r.employee_code), fullName: String(r.full_name), designation: text(r.designation), department: text(r.department), store: text(r.store), bloodGroup: text(r.blood_group),
        photoUrl: r.photo_id ? `/api/id-cards/${r.id}/photo` : text(r.photo_url), printed: Boolean(r.printed_at),
      })),
    };
  }

  static async photo(user: AuthUser, employeeId: number) {
    const scope = await scoped(user);
    const row = await queryOne<{ storage_key: string; file_type: string }>(
      `SELECT p.storage_key, p.file_type FROM employees e JOIN employee_documents p ON p.id = ${PHOTO_SQL} WHERE e.id = ? AND ${scope.sql}`, [employeeId, ...scope.params]);
    if (!row) throw ApiError.notFound('There is no photo for this ID card.');
    const absolute = FileService.absolutePath(row.storage_key);
    await fs.access(absolute).catch(() => { throw ApiError.notFound('The photo is no longer on the server.'); });
    return { absolute, mimeType: row.file_type };
  }

  static async printed(user: AuthUser, employeeIds: number[], ip?: string) {
    const scope = await scoped(user);
    const rows = await query<{ id: number }>(`SELECT e.id FROM employees e WHERE e.id IN (?) AND ${scope.sql}`, [employeeIds, ...scope.params]);
    if (rows.length === 0) return { printed: 0 };
    await execute(`INSERT INTO employee_id_card_prints (employee_id, printed_by) VALUES ${rows.map(() => '(?, ?)').join(', ')}`, rows.flatMap((r) => [Number(r.id), user.id]));
    await recordAudit({ actorId: user.id, action: 'id_card.printed', entityType: 'employee', after: { employeeIds: rows.map((r) => Number(r.id)) }, ip });
    return { printed: rows.length };
  }
}
