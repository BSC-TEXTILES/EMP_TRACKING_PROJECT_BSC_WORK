import ExcelJS from 'exceljs';
import { execute, query, queryOne, transaction } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { isValidIsoDate } from '../lib/calendar.js';
import { ANSWER_TYPES, checkAnswer, NA, readAnswer } from '../lib/checklistAnswers.js';
import { formatDateDDMMYYYY, formatDateTime24, formatTime24, toIso, today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { pdfReport } from '../lib/pdfReport.js';
import { headUnitEmployeeIds, storeManagerIds } from '../lib/scope.js';
import { HOUSEKEEPING_CHECKS, namesHousekeeping, namesPacking, PACKING_CHECKS } from '../lib/supplies.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { EmployeeMasterService } from './EmployeeMasterService.js';
import { NotificationService } from './NotificationService.js';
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

/** Ideas to tap one by one; no list is put in front of everybody. */
const USUAL_CHECKS = [
  'Section is clean and swept', 'Lights and fans are working', 'Stock is arranged by size and price', 'Price tags are on every piece',
  'Display and mannequins are neat', 'Trial room is clean', 'Damaged pieces are kept aside', 'Lights and fans are switched off at closing',
];

/** Billing counters have no goods to arrange. */
const BILLER_CHECKS = USUAL_CHECKS.filter((c) => /clean and swept|Lights and fans/.test(c));

/** The checklist of the company for the Kids sections and departments. */
export const KIDS_SECTION_CHECKS = [
  'Ensure all racks are neat and properly arranged.',
  'Check size-wise product arrangement.',
  'Ensure proper folding of garments.',
  'Check price tags and barcode labels.',
  'Check stock availability.',
  'Refill empty shelves and racks.',
  'Ensure all products are properly displayed.',
  'Check for damaged or defective products.',
  'Maintain cleanliness in the section.',
  'Ensure trial room cleanliness.',
  'Check promotional displays and offers.',
  'Maintain proper customer service.',
  'Complete daily stock replenishment.',
  'Ensure closing activities are completed.',
];

/** Lists of the company for one kind of unit. They are put into its checklist; everybody else gets ideas to tap one by one. */
type ReadyList = 'packing' | 'housekeeping' | 'kids';
const READY_LISTS: Record<ReadyList, { titles: string[]; answerType: string }> = {
  packing: { titles: PACKING_CHECKS, answerType: 'progress' },
  housekeeping: { titles: HOUSEKEEPING_CHECKS, answerType: 'done' },
  kids: { titles: KIDS_SECTION_CHECKS, answerType: 'done' },
};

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
    const heads = rows.length === 0 ? [] : await query<Record<string, unknown>>(
      `SELECT sa.id, sa.section_id, sa.employee_id, sa.assigned_by, h.full_name, h.app_access FROM supervisor_assignments sa JOIN employees h ON h.id = sa.employee_id AND h.status = 'active'
       WHERE sa.scope_type = 'section' AND sa.is_active = 1 AND sa.location_id = ? AND sa.section_id IN (?) ORDER BY h.full_name`, [u.locationId, rows.map((r) => Number(r.id))]);
    const floors = await query<{ id: number; name: string }>('SELECT id, name FROM mall_floors WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY sort_order, name', [u.locationId]);
    return {
      canAdd: u.scope === 'department' && u.departmentId !== null,
      floors: floors.map((f) => ({ id: Number(f.id), name: f.name })),
      sections: rows.map((r) => ({
        id: Number(r.id), name: String(r.name), linked: Number(r.linked) === 1, floorId: num(r.floor_id), floorName: r.floor_name ? String(r.floor_name) : null,
        people: Number(r.people), heads: r.heads ? String(r.heads) : null,
        headList: heads.filter((h) => Number(h.section_id) === Number(r.id)).map((h) => ({ assignmentId: Number(h.id), employeeId: Number(h.employee_id), name: String(h.full_name), canSignIn: Number(h.app_access) === 1, canRemove: whole && Number(h.assigned_by) === user.id })),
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
    // Where main sections are chosen, a section somebody adds themselves belongs to them.
    if (await queryOne('SELECT id FROM mall_sections WHERE is_main = 1 AND is_active = 1 AND location_id = ? AND (floor_id = ? OR department_id = ?) LIMIT 1', [u.locationId, input.floorId, u.departmentId])) {
      await execute('UPDATE mall_sections SET is_main = 1 WHERE id = ?', [id]);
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

  /** Packing and housekeeping go by the supervisor and, when they head several units, by its name; Kids by the name alone. */
  private static async readyListOf(user: AuthUser, u: HeadUnitRow): Promise<ReadyList | null> {
    const units = await query<{ id: number; name: string | null }>(
      `SELECT sa.id, COALESCE(s.name, d.name) AS name FROM supervisor_assignments sa LEFT JOIN mall_sections s ON s.id = sa.section_id AND sa.scope_type = 'section' LEFT JOIN departments d ON d.id = sa.department_id AND sa.scope_type = 'department'
       WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department','section')`, [user.id]);
    const name = units.find((x) => Number(x.id) === u.id)?.name;
    const isFor = (duty: boolean | undefined, named: (unit: string | null | undefined) => boolean) => Boolean(duty) && (named(name) || !units.some((x) => named(x.name)));
    if (isFor(user.packing, namesPacking)) return 'packing';
    if (isFor(user.housekeeping, namesHousekeeping)) return 'housekeeping';
    return /\bkids?\b/i.test(name ?? '') ? 'kids' : null;
  }

  /** Puts the list of the company into a unit, once: what its head changes or takes off afterwards stays that way. */
  private static async giveReadyList(user: AuthUser, u: HeadUnitRow, ready: ReadyList): Promise<void> {
    const key = `${ready}_checklist:${HeadUnitService.keyOf(u)}`;
    const { titles, answerType } = READY_LISTS[ready];
    if (await queryOne('SELECT 1 AS given FROM system_settings WHERE setting_key = ?', [key])) return;
    const list = HeadUnitService.listOf(u);
    await transaction(async (conn) => {
      // Two phones can open the page at once; the second waits here and then finds it given.
      const [claim] = await conn.query("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, 'true')", [key]);
      if ((claim as { affectedRows: number }).affectedRows === 0) return;
      const [rows] = await conn.query(`SELECT i.title FROM section_checklist_items i WHERE ${list.clause} AND i.is_active = 1`, list.params);
      const have = new Set((rows as { title: string }[]).map((r) => r.title.toLowerCase()));
      const lines = titles.filter((t) => !have.has(t.toLowerCase())).map((t) => [u.locationId, u.departmentId, u.sectionId, t, answerType, user.id]);
      if (lines.length > 0) await conn.query('INSERT INTO section_checklist_items (location_id, department_id, section_id, title, answer_type, created_by) VALUES ?', [lines]);
    });
  }

  /** Who the packing report goes to: the Assistant Store Managers and Store Managers of the store. */
  private static async reportReaders(user: AuthUser, locationId: number): Promise<{ id: number; name: string }[]> {
    const ids = (await storeManagerIds(locationId)).filter((id) => id !== user.id);
    if (ids.length === 0) return [];
    const names = new Map((await query<{ id: number; full_name: string }>('SELECT id, full_name FROM employees WHERE id IN (?)', [ids])).map((e) => [Number(e.id), e.full_name]));
    return ids.map((id) => ({ id, name: names.get(id) ?? '' }));
  }

  static async checklist(user: AuthUser, unitId: number, date: string) {
    if (!isValidIsoDate(date)) throw ApiError.badRequest('Select a valid date.');
    const u = await ownUnit(user, unitId);
    const list = HeadUnitService.listOf(u);
    const submission = await HeadUnitService.submissionOf(u, date);
    const ready = await HeadUnitService.readyListOf(user, u);
    if (ready && date === today() && !submission) await HeadUnitService.giveReadyList(user, u, ready);
    const packing = ready === 'packing';
    const rows = await query<Record<string, unknown>>(
      `SELECT i.id, i.title, i.answer_type, i.is_active, m.done, m.answer, m.note, m.marked_at, e.full_name AS marked_by
       FROM section_checklist_items i LEFT JOIN section_checklist_marks m ON m.item_id = i.id AND m.work_date = ? LEFT JOIN employees e ON e.id = m.marked_by
       WHERE ${list.clause} AND (i.is_active = 1 OR m.done = 1 OR m.answer IS NOT NULL) ORDER BY i.id`, [date, ...list.params]);
    const suggestedChecks = ready ? READY_LISTS[ready].titles : user.biller ? BILLER_CHECKS : USUAL_CHECKS;
    return {
      date, submission, canMark: date === today() && !submission, answerTypes: ANSWER_TYPES,
      remarks: submission ? submission.remarks : await HeadUnitService.remarksOf(u, date), ready, packing, reportTo: packing ? (await HeadUnitService.reportReaders(user, u.locationId)).map((p) => p.name) : [],
      usual: suggestedChecks.filter((title) => !rows.some((r) => String(r.title).toLowerCase() === title.toLowerCase())),
      items: rows.map((r) => {
        const read = readAnswer(String(r.answer_type), Number(r.done ?? 0) === 1, r.answer ? String(r.answer) : null);
        const open = read.result === 'open';
        return {
          id: Number(r.id), title: String(r.title), answerType: String(r.answer_type), active: Number(r.is_active) === 1, ...read, done: read.result === 'done',
          markedAt: open ? null : toIso(r.marked_at as string | null), note: r.note ? String(r.note) : null, markedBy: !open && r.marked_by ? String(r.marked_by) : null,
        };
      }),
    };
  }

  /** One key for the list of a section or of a whole department in a store. */
  private static keyOf = (u: HeadUnitRow) => (u.scope === 'section' ? `section:${u.sectionId}` : `department:${u.locationId}:${u.departmentId}`);

  private static async submissionOf(u: HeadUnitRow, date: string) {
    const row = await queryOne<{ remarks: string | null; submitted_at: string; full_name: string | null }>(
      'SELECT d.remarks, d.submitted_at, e.full_name FROM section_checklist_days d LEFT JOIN employees e ON e.id = d.submitted_by WHERE d.unit_key = ? AND d.work_date = ? AND d.submitted_at IS NOT NULL', [HeadUnitService.keyOf(u), date]);
    return row ? { at: toIso(row.submitted_at) ?? '', by: row.full_name ?? '', remarks: row.remarks } : null;
  }

  /** What was written when the day was sent, also after it was opened again. */
  private static async remarksOf(u: HeadUnitRow, date: string): Promise<string | null> {
    return (await queryOne<{ remarks: string | null }>('SELECT remarks FROM section_checklist_days WHERE unit_key = ? AND work_date = ?', [HeadUnitService.keyOf(u), date]))?.remarks ?? null;
  }

  /** A submitted day stays as it was reported until its head opens it again. */
  private static async assertOpen(u: HeadUnitRow) {
    if (await HeadUnitService.submissionOf(u, today())) throw ApiError.conflict("Today's checklist is already submitted. Open it again to change it.");
  }

  static async submitChecklist(user: AuthUser, unitId: number, remarks: string | null, ip?: string) {
    const u = await ownUnit(user, unitId);
    await HeadUnitService.assertOpen(u);
    const { items, packing } = await HeadUnitService.checklist(user, unitId, today());
    if (items.length === 0) throw ApiError.badRequest('Your checklist is empty.');
    await execute(
      `INSERT INTO section_checklist_days (unit_key, work_date, remarks, submitted_by, submitted_at) VALUES (?, ?, ?, ?, NOW(3))
       ON DUPLICATE KEY UPDATE remarks = VALUES(remarks), submitted_by = VALUES(submitted_by), submitted_at = VALUES(submitted_at)`, [HeadUnitService.keyOf(u), today(), remarks?.trim() || null, user.id]);
    await recordAudit({ actorId: user.id, action: 'section_checklist.submitted', entityType: 'supervisor_assignment', entityId: u.id, after: { date: today(), done: items.filter((i) => i.done).length, wip: items.filter((i) => i.result === 'wip').length, na: items.filter((i) => i.result === 'na').length, open: items.filter((i) => i.result === 'open').length, lines: items.length }, ip });
    if (packing) await HeadUnitService.sendPackingReport(user, u, items, remarks?.trim() || null);
    return HeadUnitService.checklist(user, unitId, today());
  }

  /** Tells the managers of the store; the link opens the whole day with every answer and remark. */
  private static async sendPackingReport(user: AuthUser, u: HeadUnitRow, items: { result: string }[], issues: string | null) {
    const count = (result: string) => items.filter((i) => i.result === result).length;
    const store = await queryOne<{ name: string }>('SELECT name FROM locations WHERE id = ?', [u.locationId]);
    await NotificationService.notify({
      employeeIds: (await HeadUnitService.reportReaders(user, u.locationId)).map((p) => p.id), type: 'daily_report_packing', actorId: user.id,
      title: `Packing report: ${store?.name ?? ''}, ${formatDateDDMMYYYY(today())}`,
      body: [`${user.fullName}: ${count('done')} completed, ${count('wip')} WIP, ${count('not_done')} not completed${count('open') ? `, ${count('open')} not answered` : ''}.`, issues && `Issues and follow-up: ${issues}`].filter(Boolean).join(' '),
      link: `/heads-work?view=people&person=${user.id}&date=${today()}`,
    });
  }

  static async reopenChecklist(user: AuthUser, unitId: number, ip?: string) {
    const u = await ownUnit(user, unitId);
    const done = await execute('UPDATE section_checklist_days SET submitted_at = NULL WHERE unit_key = ? AND work_date = ? AND submitted_at IS NOT NULL', [HeadUnitService.keyOf(u), today()]);
    if (done.affectedRows === 0) throw ApiError.conflict('This checklist is not submitted.');
    await recordAudit({ actorId: user.id, action: 'section_checklist.reopened', entityType: 'supervisor_assignment', entityId: u.id, after: { date: today() }, ip });
    return HeadUnitService.checklist(user, unitId, today());
  }

  /** Today's list has to be submitted first; an earlier day can always be downloaded and says whether it was. */
  static async exportChecklist(user: AuthUser, unitId: number, date: string, format: 'pdf' | 'xlsx', ip?: string) {
    const u = await ownUnit(user, unitId);
    const day = await HeadUnitService.checklist(user, unitId, date);
    if (date > today()) throw ApiError.badRequest('Choose today or a day before.');
    if (date === today() && !day.submission) throw ApiError.conflict('Submit the checklist first.');
    if (day.items.length === 0) throw ApiError.badRequest('Nothing was ticked on this day.');
    const place = await queryOne<{ store: string; department: string | null; section: string | null }>(
      'SELECT l.name AS store, (SELECT name FROM departments WHERE id = ?) AS department, (SELECT name FROM mall_sections WHERE id = ?) AS section FROM locations l WHERE l.id = ?', [u.departmentId, u.sectionId, u.locationId]);
    const name = place?.section ?? place?.department ?? 'Checklist';
    const done = day.items.filter((i) => i.done);
    const notDone = day.items.filter((i) => i.result === 'not_done' || i.result === 'open');
    const started = day.items.filter((i) => i.result === 'wip');
    const left = day.items.filter((i) => i.result === NA);
    const counted = done.length + started.length + notDone.length;
    const score = `${done.length} of ${counted} done${started.length ? `, ${started.length} WIP` : ''}${left.length ? `, ${left.length} NA` : ''}`;
    const word = (i: (typeof day.items)[number]) => i.label ?? 'Not answered';
    const { submission } = day;
    const noted = day.items.some((i) => i.note);
    const remarks = day.packing ? 'Issues and follow-up' : 'Remarks';
    const sent = submission ? `Submitted by ${submission.by}, ${formatDateTime24(submission.at)}` : 'Not submitted';
    const time = (at: string | null) => (at ? formatTime24(at).slice(0, 5) : '');
    const filename = `BSC-checklist-${name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${date}.${format}`;
    await recordAudit({ actorId: user.id, action: 'section_checklist.exported', entityType: 'supervisor_assignment', entityId: u.id, after: { date, format }, ip });
    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Checklist');
      ws.addRow([`BSC Textiles, daily checklist: ${name}, ${place?.store ?? ''}`]).font = { bold: true, size: 13 };
      ws.addRow([`${formatDateDDMMYYYY(date)}. ${score}. ${sent}`]);
      if (submission?.remarks) ws.addRow([`${remarks}: ${submission.remarks}`]);
      ws.addRow([]);
      ws.addRow(['No.', 'What to check', 'Answer', 'Time', 'By', ...(noted ? ['Remark'] : [])]).font = { bold: true };
      day.items.forEach((i, n) => ws.addRow([n + 1, i.title, word(i), time(i.markedAt), i.markedBy ?? '', ...(noted ? [i.note ?? ''] : [])]));
      [6, 60, 24, 10, 30, ...(noted ? [50] : [])].forEach((w, n) => { ws.getColumn(n + 1).width = w; });
      return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    }
    const buffer = await pdfReport('portrait', (r) => {
      r.title(name, [[place?.store, place?.section ? place.department : null].filter(Boolean).join('   ·   '), `${formatDateDDMMYYYY(date)}   ·   ${sent}`], submission ? 'Submitted' : 'Not submitted', day.packing ? 'DAILY PACKING REPORT' : 'DAILY CHECKLIST');
      r.rings([{ label: 'Checklist done', percent: counted ? (done.length / counted) * 100 : 100, note: score }]);
      if (submission?.remarks) r.quote(remarks, submission.remarks);
      // A typed answer can be long, so only the fixed answers are shown as a coloured label.
      const list = (heading: string, note: string, lines: typeof day.items, tone: 'good' | 'warn' | 'bad' | 'quiet') => {
        if (lines.length === 0) return;
        r.heading(heading, note);
        r.table(noted ? [['What to check', 36], ['Answer', 15], ['Time', 8], ['By', 16], ['Remark', 25]] : [['What to check', 46], ['Answer', 20], ['Time', 9], ['By', 25]], lines.map((i) => [
          i.title, tone === 'good' && ['number', 'text'].includes(i.answerType) ? word(i) : { chip: word(i), tone }, time(i.markedAt), i.markedBy ?? '', ...(noted ? [i.note ?? ''] : [])]));
      };
      list('Not done', `${notDone.length} open`, notDone, 'bad');
      list('Work in progress', `${started.length} WIP`, started, 'warn');
      list('Done', `${done.length} done`, done, 'good');
      list('Not applicable today', `${left.length} NA`, left, 'quiet');
    });
    return { buffer, filename, contentType: 'application/pdf' };
  }

  static async addChecks(user: AuthUser, unitId: number, titles: string[], ip?: string, answerType = 'done') {
    const u = await ownUnit(user, unitId);
    await HeadUnitService.assertOpen(u);
    const list = HeadUnitService.listOf(u);
    const have = new Set((await query<{ title: string }>(`SELECT i.title FROM section_checklist_items i WHERE ${list.clause} AND i.is_active = 1`, list.params)).map((r) => r.title.toLowerCase()));
    const fresh = [...new Set(titles.map((t) => t.replace(/\s+/g, ' ').trim()))].filter((t) => t && !have.has(t.toLowerCase()));
    if (fresh.length === 0) throw ApiError.conflict('This is already in your checklist.');
    for (const title of fresh) await execute('INSERT INTO section_checklist_items (location_id, department_id, section_id, title, answer_type, created_by) VALUES (?, ?, ?, ?, ?, ?)', [u.locationId, u.departmentId, u.sectionId, title, answerType, user.id]);
    await recordAudit({ actorId: user.id, action: 'section_checklist.added', entityType: 'supervisor_assignment', entityId: u.id, after: { titles: fresh, answerType }, ip });
    return { added: fresh.length };
  }

  private static async check(user: AuthUser, unitId: number, itemId: number) {
    const u = await ownUnit(user, unitId);
    await HeadUnitService.assertOpen(u);
    const list = HeadUnitService.listOf(u);
    const item = await queryOne<{ id: number; title: string; answer_type: string }>(`SELECT i.id, i.title, i.answer_type FROM section_checklist_items i WHERE i.id = ? AND i.is_active = 1 AND ${list.clause}`, [itemId, ...list.params]);
    if (!item) throw ApiError.notFound('This is no longer in your checklist.');
    return item;
  }

  /** Taking a line off the list keeps the days it was ticked on. */
  static async changeCheck(user: AuthUser, unitId: number, itemId: number, input: { title?: string; answerType?: string; active?: boolean }, ip?: string) {
    const item = await HeadUnitService.check(user, unitId, itemId);
    await execute('UPDATE section_checklist_items SET title = ?, answer_type = ?, is_active = ? WHERE id = ?', [input.title?.trim() || item.title, input.answerType ?? item.answer_type, input.active === false ? 0 : 1, itemId]);
    await recordAudit({ actorId: user.id, action: 'section_checklist.changed', entityType: 'section_checklist_item', entityId: itemId, before: { title: item.title, answerType: item.answer_type }, after: input, ip });
    return { ok: true };
  }

  static async markCheck(user: AuthUser, unitId: number, itemId: number, input: { answer?: string | null; done?: boolean; note?: string | null }) {
    const item = await HeadUnitService.check(user, unitId, itemId);
    const note = input.note?.trim() || null;
    if (input.note !== undefined && input.answer === undefined && input.done === undefined) {
      // Only the remark: the answer, its time and who gave it stay.
      await execute(
        `INSERT INTO section_checklist_marks (item_id, work_date, done, note, marked_by) VALUES (?, ?, 0, ?, ?)
         ON DUPLICATE KEY UPDATE note = VALUES(note), marked_at = marked_at`, [itemId, today(), note, user.id]);
      return { ok: true };
    }
    // A phone that still has the page of before only sends done or not.
    const mark = input.answer === undefined ? { answer: null, done: input.done === true } : checkAnswer(item.answer_type, input.answer);
    if (typeof mark === 'string') throw ApiError.badRequest(mark);
    await execute(
      `INSERT INTO section_checklist_marks (item_id, work_date, done, answer, note, marked_by) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE done = VALUES(done), answer = VALUES(answer), ${input.note === undefined ? '' : 'note = VALUES(note), '}marked_by = VALUES(marked_by)`, [itemId, today(), mark.done ? 1 : 0, mark.answer, note, user.id]);
    return { ok: true };
  }
}
