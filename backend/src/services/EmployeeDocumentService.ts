import fs from 'node:fs/promises';
import path from 'node:path';
import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { assertEmployeeAccess, headUnitEmployeeIds, locationEmployeeClause } from '../lib/scope.js';
import { inspectUpload } from '../lib/uploadSecurity.js';
import { FileService } from './FileService.js';
import type { AuthUser } from './AuthService.js';

/** What every employee must hand in. */
export const REQUIRED_DOCUMENTS = ['id_photo', 'aadhaar', 'bank_proof'] as const;
export const DOCUMENT_TYPES = [...REQUIRED_DOCUMENTS, 'pan', 'resume', 'offer_letter', 'experience', 'education', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

const TITLES: Record<DocumentType, string> = {
  id_photo: 'Photo for the ID card', aadhaar: 'Aadhaar card', bank_proof: 'Bank passbook copy', pan: 'PAN card', resume: 'Resume',
  offer_letter: 'Offer letter', experience: 'Experience certificate', education: 'Education certificate', other: 'Other document',
};
const IMAGES: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
/** Front and back, or a few passbook pages; more than this is a mistake. */
const MAX_PER_TYPE = 6;

interface DocumentRow {
  id: number; employee_id: number; document_type: string; title: string; file_url: string; file_size_bytes: number; file_type: string;
  storage_key: string | null; status: 'pending' | 'verified' | 'rejected'; notes: string | null; created_at: string; uploaded_by: number | null;
  uploader_name: string | null; verifier_name: string | null; verified_at: string | null; removed_at: string | null;
}

/** Sees and checks the documents of everybody in their stores. */
const managesDocuments = (user: AuthUser): boolean =>
  user.roleSlug === 'super_admin' || user.permissions.includes('*') || user.permissions.includes('employees.manage');

/**
 * Identity and bank papers are not open to everyone who may see an employee: only to the person,
 * to the head of their section or department, and to those who manage employees (HR, Data Analyst, Super Admin).
 */
async function mayOpen(user: AuthUser, employeeId: number): Promise<{ manages: boolean; own: boolean }> {
  if (managesDocuments(user)) {
    await assertEmployeeAccess(user, employeeId, 'employees');
    return { manages: true, own: false };
  }
  if ((await headUnitEmployeeIds(user))?.includes(employeeId) && employeeId !== user.id) return { manages: false, own: false };
  if (employeeId === user.id) return { manages: false, own: true };
  throw ApiError.forbidden('You cannot open the documents of this employee.');
}

const present = (r: DocumentRow, user: AuthUser, manages: boolean) => ({
  id: Number(r.id),
  employeeId: Number(r.employee_id),
  documentType: r.document_type,
  title: r.title,
  // Older entries only hold a typed-in address; anything but a web address is not offered as a link.
  url: r.storage_key ? `/api/employee-documents/files/${r.id}` : /^(https?:\/\/|\/(?!\/))/i.test(r.file_url) ? r.file_url : null,
  fileType: r.file_type,
  fileSizeBytes: Number(r.file_size_bytes ?? 0),
  status: r.status,
  note: r.notes,
  createdAt: r.created_at,
  uploadedBy: r.uploader_name,
  checkedBy: r.verifier_name,
  checkedAt: r.verified_at,
  canRemove: manages || (r.status !== 'verified' && Number(r.uploaded_by) === user.id),
});

export class EmployeeDocumentService {
  /** One row per employee with what was handed in, so missing papers can be seen at once. */
  static async overview(user: AuthUser, filters: { search?: string; locationId?: number; departmentId?: number; sectionId?: number; show?: 'missing' | 'waiting' | 'complete'; missing?: string; sortBy?: 'name_asc' | 'name_desc' | 'code' | 'missing_first'; page: number; pageSize: number }) {
    const where = ["e.status = 'active'"];
    const params: unknown[] = [];
    if (managesDocuments(user)) {
      const scope = await locationEmployeeClause(user, 'e.id');
      where.push(scope.clause);
      params.push(...scope.params);
    } else {
      const team = await headUnitEmployeeIds(user);
      if (!team) throw ApiError.forbidden('Employee documents are open to department heads, HR and administrators.');
      where.push('e.id IN (?)');
      params.push(team);
    }
    for (const [column, value] of [['e.location_id', filters.locationId], ['e.department_id', filters.departmentId], ['e.section_id', filters.sectionId]] as const) {
      if (value) { where.push(`${column} = ?`); params.push(value); }
    }
    if (filters.search) {
      where.push('(e.full_name LIKE ? OR e.employee_code LIKE ?)');
      params.push(`%${filters.search}%`, `%${filters.search}%`);
    }
    // A rejected paper counts as missing: it has to be handed in again.
    const rows = await query<{ id: number; employee_code: string; full_name: string; photo_url: string | null; designation: string | null; department: string | null; store: string | null; kinds: string | null }>(
      `SELECT e.id, e.employee_code, e.full_name, e.photo_url, g.title AS designation, d.name AS department, l.name AS store,
              (SELECT GROUP_CONCAT(DISTINCT CONCAT(ed.document_type, ':', ed.status)) FROM employee_documents ed WHERE ed.employee_id = e.id AND ed.removed_at IS NULL) AS kinds
       FROM employees e
       LEFT JOIN designations g ON g.id = e.designation_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN locations l ON l.id = e.location_id
       WHERE ${where.join(' AND ')}
       ORDER BY e.full_name, e.id`,
      params,
    );
    const all = rows.map((r) => {
      const kinds = new Set((r.kinds ?? '').split(','));
      const state = (type: string) => (kinds.has(`${type}:pending`) ? 'waiting' : kinds.has(`${type}:verified`) ? 'checked' : kinds.has(`${type}:rejected`) ? 'rejected' : 'missing');
      const documents = Object.fromEntries(REQUIRED_DOCUMENTS.map((t) => [t, state(t)])) as Record<(typeof REQUIRED_DOCUMENTS)[number], string>;
      return {
        id: Number(r.id), employeeCode: r.employee_code, fullName: r.full_name, photoUrl: r.photo_url, designation: r.designation, department: r.department, store: r.store,
        documents,
        missing: REQUIRED_DOCUMENTS.filter((t) => documents[t] === 'missing' || documents[t] === 'rejected'),
        waiting: [...kinds].some((k) => k.endsWith(':pending')),
      };
    });
    const shown = all.filter((e) =>
      (!filters.missing || (e.missing as string[]).includes(filters.missing))
      && (filters.show === 'missing' ? e.missing.length > 0 : filters.show === 'waiting' ? e.waiting : filters.show === 'complete' ? e.missing.length === 0 : true));
    // The database already sorts by name; re-sort only when another order is asked for.
    const byName = (a: typeof all[number], b: typeof all[number]) => a.fullName.localeCompare(b.fullName) || a.id - b.id;
    if (filters.sortBy === 'name_desc') shown.sort((a, b) => b.fullName.localeCompare(a.fullName) || a.id - b.id);
    else if (filters.sortBy === 'code') shown.sort((a, b) => a.employeeCode.localeCompare(b.employeeCode, undefined, { numeric: true }) || a.id - b.id);
    else if (filters.sortBy === 'missing_first') shown.sort((a, b) => b.missing.length - a.missing.length || byName(a, b));
    const start = (filters.page - 1) * filters.pageSize;
    return {
      summary: { total: all.length, complete: all.filter((e) => e.missing.length === 0).length, missing: all.filter((e) => e.missing.length > 0).length, waiting: all.filter((e) => e.waiting).length },
      total: shown.length,
      employees: shown.slice(start, start + filters.pageSize),
      canCheck: managesDocuments(user),
    };
  }

  private static async rowFor(id: number): Promise<DocumentRow> {
    const row = await queryOne<DocumentRow>(
      `SELECT ed.*, u.full_name AS uploader_name, v.full_name AS verifier_name FROM employee_documents ed
       LEFT JOIN employees u ON u.id = ed.uploaded_by LEFT JOIN employees v ON v.id = ed.verified_by WHERE ed.id = ? AND ed.removed_at IS NULL`,
      [id],
    );
    if (!row) throw ApiError.notFound('This document is not there any more.');
    return row;
  }

  static async forEmployee(user: AuthUser, employeeId: number) {
    const access = await mayOpen(user, employeeId);
    const employee = await queryOne<{ id: number; employee_code: string; full_name: string; photo_url: string | null }>('SELECT id, employee_code, full_name, photo_url FROM employees WHERE id = ?', [employeeId]);
    if (!employee) throw ApiError.notFound('Employee not found');
    const rows = await query<DocumentRow>(
      `SELECT ed.*, u.full_name AS uploader_name, v.full_name AS verifier_name FROM employee_documents ed
       LEFT JOIN employees u ON u.id = ed.uploaded_by LEFT JOIN employees v ON v.id = ed.verified_by
       WHERE ed.employee_id = ? AND ed.removed_at IS NULL ORDER BY ed.id`,
      [employeeId],
    );
    const bank = await queryOne<{ bank_name: string | null; account_number: string | null; ifsc: string | null }>('SELECT bank_name, account_number, ifsc FROM employee_bank_details WHERE employee_id = ?', [employeeId]);
    return {
      bank: { bankName: bank?.bank_name ?? null, accountNumber: bank?.account_number ?? null, ifsc: bank?.ifsc ?? null },
      employee: { id: Number(employee.id), employeeCode: employee.employee_code, fullName: employee.full_name, photoUrl: employee.photo_url },
      documents: rows.map((r) => present(r, user, access.manages)),
      canAdd: !access.own,
      canCheck: access.manages,
    };
  }

  /** Typed-in bank details, all optional. The audit history says what changed, never the numbers. */
  static async saveBank(user: AuthUser, employeeId: number, input: { bankName: string | null; accountNumber: string | null; ifsc: string | null }) {
    if ((await mayOpen(user, employeeId)).own) throw ApiError.forbidden('Give your bank details to your department head or HR; they add them.');
    const before = await queryOne<{ bank_name: string | null; account_number: string | null; ifsc: string | null }>('SELECT bank_name, account_number, ifsc FROM employee_bank_details WHERE employee_id = ?', [employeeId]);
    await execute(
      `INSERT INTO employee_bank_details (employee_id, bank_name, account_number, ifsc, updated_by) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE bank_name = VALUES(bank_name), account_number = VALUES(account_number), ifsc = VALUES(ifsc), updated_by = VALUES(updated_by)`,
      [employeeId, input.bankName, input.accountNumber, input.ifsc, user.id]);
    const changed = [input.bankName !== (before?.bank_name ?? null) && 'bank name', input.accountNumber !== (before?.account_number ?? null) && 'account number', input.ifsc !== (before?.ifsc ?? null) && 'IFSC'].filter(Boolean);
    if (changed.length > 0) await recordAudit({ actorId: user.id, action: 'employee_bank.saved', entityType: 'employee', entityId: employeeId, after: { changed } });
    return { ok: true };
  }

  static async add(user: AuthUser, employeeId: number, documentType: DocumentType, file: { path: string; mimetype: string; size: number }) {
    try {
      if ((await mayOpen(user, employeeId)).own) throw ApiError.forbidden('Give your documents to your department head or HR; they add them.');
      const extension = file.mimetype === 'application/pdf' ? '.pdf' : IMAGES[file.mimetype];
      if (!extension) throw ApiError.badRequest('Choose a photo (JPG, PNG, WebP) or a PDF.');
      if (documentType === 'id_photo' && extension === '.pdf') throw ApiError.badRequest('The ID card needs a photo, not a PDF.');
      const count = await queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM employee_documents WHERE employee_id = ? AND document_type = ? AND removed_at IS NULL AND status <> 'rejected'", [employeeId, documentType]);
      if (Number(count?.n ?? 0) >= MAX_PER_TYPE) throw ApiError.badRequest(`There are already ${MAX_PER_TYPE} files here. Remove one first.`);
      await inspectUpload(file.path, `document${extension}`, file.mimetype);
      const res = await execute(
        `INSERT INTO employee_documents (employee_id, document_type, title, file_url, storage_key, file_size_bytes, file_type, status, uploaded_by)
         VALUES (?, ?, ?, 'private', ?, ?, ?, 'pending', ?)`,
        [employeeId, documentType, TITLES[documentType], path.basename(file.path), file.size, file.mimetype, user.id],
      );
      await recordAudit({ actorId: user.id, action: 'employee_document.added', entityType: 'employee', entityId: employeeId, after: { documentId: res.insertId, documentType } });
      return { id: res.insertId };
    } catch (error) {
      await fs.unlink(file.path).catch(() => undefined);
      throw error;
    }
  }

  static async check(user: AuthUser, id: number, status: 'verified' | 'rejected', note?: string | null) {
    const row = await EmployeeDocumentService.rowFor(id);
    if (!(await mayOpen(user, Number(row.employee_id))).manages) throw ApiError.forbidden('HR, the Data Analyst or the Super Admin checks documents.');
    if (status === 'rejected' && !note?.trim()) throw ApiError.badRequest('Say what is wrong, so the head can add the right one.');
    await execute('UPDATE employee_documents SET status = ?, verified_by = ?, verified_at = NOW(3), notes = ? WHERE id = ?', [status, user.id, note?.trim() || null, id]);
    await recordAudit({ actorId: user.id, action: `employee_document.${status}`, entityType: 'employee', entityId: Number(row.employee_id), after: { documentId: id, documentType: row.document_type } });
    return { ok: true };
  }

  /** Taken off the list only; the entry and the file stay on the server. */
  static async remove(user: AuthUser, id: number) {
    const row = await EmployeeDocumentService.rowFor(id);
    const { manages } = await mayOpen(user, Number(row.employee_id));
    if (!present(row, user, manages).canRemove) throw ApiError.forbidden('You can remove only what you added yourself and what is not checked yet.');
    await execute('UPDATE employee_documents SET removed_at = NOW(3), removed_by = ? WHERE id = ?', [user.id, id]);
    await recordAudit({ actorId: user.id, action: 'employee_document.removed', entityType: 'employee', entityId: Number(row.employee_id), after: { documentId: id, documentType: row.document_type } });
    return { ok: true };
  }

  static async open(user: AuthUser, id: number) {
    const row = await EmployeeDocumentService.rowFor(id);
    await mayOpen(user, Number(row.employee_id));
    if (!row.storage_key) throw ApiError.notFound('There is no file for this entry.');
    const absolute = FileService.absolutePath(row.storage_key);
    await fs.access(absolute).catch(() => { throw ApiError.notFound('The file is no longer on the server.'); });
    if (Number(row.employee_id) !== user.id) {
      await recordAudit({ actorId: user.id, action: 'employee_document.opened', entityType: 'employee', entityId: Number(row.employee_id), after: { documentId: id, documentType: row.document_type } });
    }
    const extension = row.file_type === 'application/pdf' ? '.pdf' : IMAGES[row.file_type] ?? '';
    return { absolute, mimeType: row.file_type, name: `${row.document_type}-${row.id}${extension}` };
  }
}
