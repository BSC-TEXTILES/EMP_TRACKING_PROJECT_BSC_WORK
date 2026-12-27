import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { headUnitEmployeeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { EmployeeMasterService } from './EmployeeMasterService.js';
import { normalizeSectionName } from './SectionImportService.js';
import { StoreOrgService } from './StoreOrgService.js';

/**
 * What a head may change in their own department or section: its sections, the information of
 * their people, and their own daily checklist. Everything is checked here against the units the
 * signed-in person heads; the store, the department and the roles stay with the administrators.
 */

export interface HeadUnitRow { id: number; scope: 'department' | 'section'; locationId: number; departmentId: number | null; sectionId: number | null }

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function ownUnit(user: AuthUser, unitId: number): Promise<HeadUnitRow> {
  const row = await queryOne<Record<string, unknown>>(
    `SELECT sa.id, sa.scope_type, sa.location_id, COALESCE(sa.department_id, s.department_id) AS department_id, sa.section_id
     FROM supervisor_assignments sa LEFT JOIN mall_sections s ON s.id = sa.section_id
     WHERE sa.id = ? AND sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department','section')`, [unitId, user.id]);
  if (!row) throw ApiError.forbidden('You do not look after this department or section.');
  return {
    id: Number(row.id), scope: row.scope_type === 'section' ? 'section' : 'department', locationId: Number(row.location_id),
    departmentId: num(row.department_id), sectionId: row.scope_type === 'section' ? num(row.section_id) : null,
  };
}

/** The sections of a unit: all of a department, or the one a section head looks after. */
const unitSections = (u: HeadUnitRow) => (u.scope === 'section'
  ? { clause: 's.id = ?', params: [u.sectionId] }
  : { clause: 's.department_id = ? AND (s.location_id = ? OR s.location_id IS NULL)', params: [u.departmentId, u.locationId] });

const USUAL_CHECKS = [
  'Section is clean and swept', 'Lights and fans are working', 'Stock is arranged by size and price', 'Price tags are on every piece',
  'Display and mannequins are neat', 'Trial room is clean', 'Damaged pieces are kept aside', 'Lights and fans are switched off at closing',
];

export class HeadUnitService {
  // ---------------------------------------------------------------- sections
  static async sections(user: AuthUser, unitId: number) {
    const u = await ownUnit(user, unitId);
    const own = unitSections(u);
    // Sections where people of the department work but which were never linked to it (or to another one)
    // are listed too, as My Team shows them. Only linked ones can be changed here.
    const mine = "e.section_id = s.id AND e.status = 'active' AND e.department_id = ? AND e.location_id = ?";
    const whole = u.scope === 'department';
    const rows = await query<Record<string, unknown>>(
      `SELECT s.id, s.name, s.floor_id, f.name AS floor_name, (${own.clause}) AS linked,
              IF(${own.clause}, (SELECT COUNT(*) FROM employees e WHERE e.section_id = s.id AND e.status = 'active'), (SELECT COUNT(*) FROM employees e WHERE ${mine})) AS people,
              (SELECT GROUP_CONCAT(h.full_name ORDER BY h.full_name SEPARATOR ', ') FROM supervisor_assignments sa JOIN employees h ON h.id = sa.employee_id AND h.status = 'active'
                WHERE sa.section_id = s.id AND sa.scope_type = 'section' AND sa.is_active = 1) AS heads
       FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
       WHERE s.is_active = 1 AND (${own.clause}${whole ? ` OR EXISTS (SELECT 1 FROM employees e WHERE ${mine})` : ''}) ORDER BY s.name`,
      [...own.params, ...own.params, u.departmentId, u.locationId, ...own.params, ...(whole ? [u.departmentId, u.locationId] : [])]);
    const floors = await query<{ id: number; name: string }>('SELECT id, name FROM mall_floors WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY sort_order, name', [u.locationId]);
    return {
      canAdd: u.scope === 'department' && u.departmentId !== null,
      floors: floors.map((f) => ({ id: Number(f.id), name: f.name })),
      sections: rows.map((r) => ({
        id: Number(r.id), name: String(r.name), linked: Number(r.linked) === 1, floorId: num(r.floor_id), floorName: r.floor_name ? String(r.floor_name) : null,
        people: Number(r.people), heads: r.heads ? String(r.heads) : null,
      })),
    };
  }

  static async addSection(user: AuthUser, unitId: number, input: { name: string; floorId: number }, ip?: string) {
    const u = await ownUnit(user, unitId);
    if (u.scope !== 'department' || !u.departmentId) throw ApiError.forbidden('Only the head of a whole department can add a section.');
    const floor = await queryOne<{ id: number }>('SELECT id FROM mall_floors WHERE id = ? AND is_active = 1 AND (location_id = ? OR location_id IS NULL)', [input.floorId, u.locationId]);
    if (!floor) throw ApiError.badRequest('Choose a floor of your store.');
    const name = normalizeSectionName(input.name);
    await StoreOrgService.assertUniqueSectionName(u.locationId, input.floorId, name, null);
    const store = await queryOne<{ code: string }>('SELECT code FROM locations WHERE id = ?', [u.locationId]);
    const base = `${store?.code ?? 'S'}-${name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10) || 'SEC'}`;
    let id = 0;
    for (let n = 1; !id; n += 1) {
      const code = n === 1 ? base : `${base}-${n}`;
      if (await queryOne('SELECT id FROM mall_sections WHERE code = ?', [code])) continue;
      id = Number((await execute('INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, is_active) VALUES (?, ?, ?, ?, ?, 1)', [u.locationId, input.floorId, u.departmentId, name, code])).insertId);
    }
    await recordAudit({ actorId: user.id, action: 'store_org.section.created', entityType: 'mall_section', entityId: id, after: { name, floorId: input.floorId, departmentId: u.departmentId, byHead: true }, ip });
    broadcastEvent('org:structure-updated', { kind: 'section', id });
    return { id };
  }

  static async renameSection(user: AuthUser, unitId: number, sectionId: number, rawName: string, ip?: string) {
    const u = await ownUnit(user, unitId);
    const own = unitSections(u);
    const before = await queryOne<{ id: number; name: string; floor_id: number | null; location_id: number | null }>(
      `SELECT s.id, s.name, s.floor_id, s.location_id FROM mall_sections s WHERE s.id = ? AND s.is_active = 1 AND ${own.clause}`, [sectionId, ...own.params]);
    if (!before) throw ApiError.forbidden('This section is not in your department.');
    const name = normalizeSectionName(rawName);
    if (name === before.name) return { id: sectionId, name };
    await StoreOrgService.assertUniqueSectionName(num(before.location_id), num(before.floor_id), name, sectionId);
    await execute('UPDATE mall_sections SET name = ? WHERE id = ?', [name, sectionId]);
    await recordAudit({ actorId: user.id, action: 'store_org.section.updated', entityType: 'mall_section', entityId: sectionId, before: { name: before.name }, after: { name, byHead: true }, ip });
    broadcastEvent('org:structure-updated', { kind: 'section', id: sectionId });
    return { id: sectionId, name };
  }

  /** Puts people of the department into one of its sections; the same rules as changing one person. */
  static async putPeople(user: AuthUser, unitId: number, sectionId: number, employeeIds: number[], ip?: string) {
    const u = await ownUnit(user, unitId);
    if (u.scope !== 'department') throw ApiError.forbidden('Only the head of a whole department can move people between sections.');
    const section = await queryOne<{ id: number }>('SELECT s.id FROM mall_sections s WHERE s.id = ? AND s.is_active = 1 AND s.department_id = ? AND (s.location_id = ? OR s.location_id IS NULL)', [sectionId, u.departmentId, u.locationId]);
    if (!section) throw ApiError.forbidden('This section is not in your department.');
    let moved = 0;
    const refused: string[] = [];
    for (const id of [...new Set(employeeIds)]) {
      const e = await queryOne<{ full_name: string; section_id: number | null; department_id: number | null; location_id: number | null }>('SELECT full_name, section_id, department_id, location_id FROM employees WHERE id = ?', [id]);
      if (!e || num(e.department_id) !== u.departmentId || num(e.location_id) !== u.locationId) throw ApiError.forbidden('You can only do this for an employee of your own team.');
      if (num(e.section_id) === sectionId) continue;
      try {
        await HeadUnitService.updateEmployee(user, id, { sectionId }, ip);
        moved += 1;
      } catch (err) {
        // Heads and managers stay where the administrators put them; the others still move.
        if (!(err instanceof ApiError)) throw err;
        refused.push(e.full_name);
      }
    }
    return { moved, refused };
  }

  // ---------------------------------------------------------------- employees
  /** One of the head's own people. Other heads and everybody above are left to the administrators. */
  private static async person(user: AuthUser, employeeId: number) {
    if (employeeId === user.id) throw ApiError.forbidden('Your own information is under My Details.');
    if (!((await headUnitEmployeeIds(user)) ?? []).includes(employeeId)) throw ApiError.forbidden('You can only do this for an employee of your own team.');
    const row = await queryOne<Record<string, unknown>>(
      `SELECT e.id, e.employee_code, e.full_name, e.mobile, e.gender, DATE_FORMAT(e.date_of_birth, '%Y-%m-%d') AS date_of_birth, DATE_FORMAT(e.joining_date, '%Y-%m-%d') AS joining_date,
              e.blood_group, e.pan_number, e.uan_number, e.address, e.emergency_contact, e.designation_id, e.section_id, e.department_id, e.location_id, e.app_access, e.shift_code,
              l.name AS location_name, d.name AS department_name, r.level AS role_level,
              EXISTS(SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = e.id AND sa.is_active = 1) AS is_head
       FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN departments d ON d.id = e.department_id
       WHERE e.id = ? AND e.status = 'active'`, [employeeId]);
    if (!row) throw ApiError.notFound('Employee not found.');
    if (Number(row.is_head) || Number(row.role_level) >= (user.roleLevel ?? 0)) throw ApiError.forbidden('The information of heads and managers is changed by the administrators.');
    return row;
  }

  /** The sections this person can be put into: those of the departments the head runs as a whole. */
  private static async sectionsFor(user: AuthUser, departmentId: number | null, locationId: number | null) {
    if (!departmentId || !locationId) return [];
    const runs = await queryOne("SELECT id FROM supervisor_assignments WHERE employee_id = ? AND is_active = 1 AND scope_type = 'department' AND department_id = ? AND location_id = ?", [user.id, departmentId, locationId]);
    if (!runs) return [];
    return (await query<{ id: number; name: string; floor_id: number | null }>(
      'SELECT id, name, floor_id FROM mall_sections WHERE department_id = ? AND is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY name', [departmentId, locationId]))
      .map((s) => ({ id: Number(s.id), name: s.name, floorId: num(s.floor_id) }));
  }

  static async employee(user: AuthUser, employeeId: number) {
    const e = await HeadUnitService.person(user, employeeId);
    const text = (k: string) => (e[k] ? String(e[k]) : null);
    const [sections, designations] = await Promise.all([
      HeadUnitService.sectionsFor(user, num(e.department_id), num(e.location_id)),
      query<{ id: number; title: string }>('SELECT id, title FROM designations WHERE is_active = 1 OR id = ? ORDER BY title', [num(e.designation_id) ?? 0]),
    ]);
    return {
      employee: {
        id: employeeId, employeeCode: String(e.employee_code), fullName: String(e.full_name), phone: text('mobile'), gender: text('gender'), dateOfBirth: text('date_of_birth'),
        joiningDate: text('joining_date'), bloodGroup: text('blood_group'), panNumber: text('pan_number'), uanNumber: text('uan_number'), address: text('address'), emergencyContact: text('emergency_contact'),
        designationId: num(e.designation_id), sectionId: num(e.section_id), shiftCode: text('shift_code'), locationName: text('location_name'), departmentName: text('department_name'),
        phoneLocked: Number(e.app_access) === 1,
      },
      sections: sections.map(({ id, name }) => ({ id, name })),
      designations: designations.map((d) => ({ id: Number(d.id), title: d.title })),
    };
  }

  static async updateEmployee(user: AuthUser, employeeId: number, input: Record<string, unknown> & { address?: string | null; emergencyContact?: string | null; sectionId?: number | null; phone?: string | null }, ip?: string) {
    const e = await HeadUnitService.person(user, employeeId);
    const { address, emergencyContact, ...master } = input;
    // The number is what this person signs in with; whoever changes it could take over the account.
    if (master.phone !== undefined && Number(e.app_access) === 1 && String(master.phone ?? '').replace(/\D/g, '').slice(-10) !== String(e.mobile ?? '').replace(/\D/g, '').slice(-10)) {
      throw ApiError.forbidden('This person signs in with this phone number. Ask an administrator to change it.');
    }
    if (master.sectionId !== undefined && num(master.sectionId) !== num(e.section_id)) {
      const to = (await HeadUnitService.sectionsFor(user, num(e.department_id), num(e.location_id))).find((s) => s.id === Number(master.sectionId));
      if (!to) throw ApiError.badRequest('Choose a section of your own department.');
      if (to.floorId) master.floorId = to.floorId;
    } else delete master.sectionId;
    await EmployeeMasterService.updateByHead(user, employeeId, master, ip);
    const next = { address: address === undefined ? e.address : address?.trim() || null, emergency_contact: emergencyContact === undefined ? e.emergency_contact : emergencyContact?.trim() || null };
    if (next.address !== (e.address ?? null) || next.emergency_contact !== (e.emergency_contact ?? null)) {
      await execute('UPDATE employees SET address = ?, emergency_contact = ? WHERE id = ?', [next.address ?? null, next.emergency_contact ?? null, employeeId]);
      await recordAudit({ actorId: user.id, action: 'employee.contact_updated', entityType: 'employee', entityId: employeeId, before: { address: e.address, emergencyContact: e.emergency_contact }, after: { address: next.address, emergencyContact: next.emergency_contact }, ip });
      broadcastEvent('employees:updated', { id: employeeId });
    }
    return HeadUnitService.employee(user, employeeId);
  }

  // ---------------------------------------------------------------- daily checklist
  /** A section head's list belongs to the section; a department head's to the whole department. */
  private static listOf(u: HeadUnitRow) {
    return u.scope === 'section' ? { clause: 'i.section_id = ?', params: [u.sectionId] } : { clause: 'i.location_id = ? AND i.department_id = ? AND i.section_id IS NULL', params: [u.locationId, u.departmentId] };
  }

  static async checklist(user: AuthUser, unitId: number, date: string) {
    if (!isValidIsoDate(date)) throw ApiError.badRequest('Select a valid date.');
    const list = HeadUnitService.listOf(await ownUnit(user, unitId));
    const rows = await query<Record<string, unknown>>(
      `SELECT i.id, i.title, i.is_active, m.done, m.note, m.marked_at, e.full_name AS marked_by
       FROM section_checklist_items i LEFT JOIN section_checklist_marks m ON m.item_id = i.id AND m.work_date = ? LEFT JOIN employees e ON e.id = m.marked_by
       WHERE ${list.clause} AND (i.is_active = 1 OR m.id IS NOT NULL) ORDER BY i.id`, [date, ...list.params]);
    return {
      date, canMark: date === today(), usual: rows.length === 0 ? USUAL_CHECKS : [],
      items: rows.map((r) => ({ id: Number(r.id), title: String(r.title), active: Number(r.is_active) === 1, done: Number(r.done ?? 0) === 1, note: r.note ? String(r.note) : null, markedBy: r.marked_by ? String(r.marked_by) : null })),
    };
  }

  static async addChecks(user: AuthUser, unitId: number, titles: string[], ip?: string) {
    const u = await ownUnit(user, unitId);
    const list = HeadUnitService.listOf(u);
    const have = new Set((await query<{ title: string }>(`SELECT i.title FROM section_checklist_items i WHERE ${list.clause} AND i.is_active = 1`, list.params)).map((r) => r.title.toLowerCase()));
    const fresh = [...new Set(titles.map((t) => t.replace(/\s+/g, ' ').trim()))].filter((t) => t && !have.has(t.toLowerCase()));
    if (fresh.length === 0) throw ApiError.conflict('This is already in your checklist.');
    for (const title of fresh) await execute('INSERT INTO section_checklist_items (location_id, department_id, section_id, title, created_by) VALUES (?, ?, ?, ?, ?)', [u.locationId, u.departmentId, u.sectionId, title, user.id]);
    await recordAudit({ actorId: user.id, action: 'section_checklist.added', entityType: 'supervisor_assignment', entityId: u.id, after: { titles: fresh }, ip });
    return { added: fresh.length };
  }

  private static async check(user: AuthUser, unitId: number, itemId: number) {
    const list = HeadUnitService.listOf(await ownUnit(user, unitId));
    const item = await queryOne<{ id: number; title: string }>(`SELECT i.id, i.title FROM section_checklist_items i WHERE i.id = ? AND i.is_active = 1 AND ${list.clause}`, [itemId, ...list.params]);
    if (!item) throw ApiError.notFound('This is no longer in your checklist.');
    return item;
  }

  /** Taking a line off the list keeps the days it was ticked on. */
  static async changeCheck(user: AuthUser, unitId: number, itemId: number, input: { title?: string; active?: boolean }, ip?: string) {
    const item = await HeadUnitService.check(user, unitId, itemId);
    await execute('UPDATE section_checklist_items SET title = ?, is_active = ? WHERE id = ?', [input.title?.trim() || item.title, input.active === false ? 0 : 1, itemId]);
    await recordAudit({ actorId: user.id, action: 'section_checklist.changed', entityType: 'section_checklist_item', entityId: itemId, before: { title: item.title }, after: input, ip });
    return { ok: true };
  }

  static async markCheck(user: AuthUser, unitId: number, itemId: number, input: { done: boolean; note?: string | null }) {
    await HeadUnitService.check(user, unitId, itemId);
    await execute(
      `INSERT INTO section_checklist_marks (item_id, work_date, done, note, marked_by) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE done = VALUES(done), note = VALUES(note), marked_by = VALUES(marked_by)`, [itemId, today(), input.done ? 1 : 0, input.note?.trim() || null, user.id]);
    return { ok: true };
  }
}
