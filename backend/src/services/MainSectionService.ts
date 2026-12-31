import { execute, query } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { today } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { headUnitEmployeeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { DepartmentAttendanceService } from './DepartmentAttendanceService.js';

/**
 * The sections a head finds in one list, whichever of their departments they belong to.
 * A department head sees the sections of their departments, those their people work in, and the other
 * sections of the same floors. Seeing the name of a section never opens its people: only employees of
 * the head's own departments are shown, and only linked sections can be changed (HeadUnitService).
 */

interface UnitRow { id: number; scope_type: 'department' | 'section'; location_id: number; location_name: string; department_id: number | null; department_name: string | null; department_floor: number | null; section_id: number | null }
export interface MainSection {
  id: number; name: string; locationId: number; locationName: string; floorId: number | null; floorName: string | null;
  chosen: boolean; unitId: number | null; departmentName: string | null; people: number; others: number;
  headList: { assignmentId: number; employeeId: number; name: string; canSignIn: boolean; canRemove: boolean }[];
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export class MainSectionService {
  private static units(user: AuthUser) {
    return query<UnitRow>(
      `SELECT sa.id, sa.scope_type, sa.location_id, l.name AS location_name, sa.department_id, d.name AS department_name, d.floor_id AS department_floor, sa.section_id
       FROM supervisor_assignments sa JOIN locations l ON l.id = sa.location_id LEFT JOIN departments d ON d.id = sa.department_id
       WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department','section') ORDER BY l.name, d.name`, [user.id]);
  }

  /** Every section this head may see in the list, store by store. */
  private static async reach(user: AuthUser, units: UnitRow[]): Promise<MainSection[]> {
    const team = [0, ...((await headUnitEmployeeIds(user)) ?? [])];
    const out: MainSection[] = [];
    for (const store of [...new Set(units.map((u) => Number(u.location_id)))]) {
      const here = units.filter((u) => Number(u.location_id) === store);
      const departments = [0, ...here.filter((u) => u.scope_type === 'department').map((u) => Number(u.department_id))];
      const own = [0, ...here.filter((u) => u.scope_type === 'section').map((u) => Number(u.section_id))];
      const floors = departments.length > 1 ? await MainSectionService.floorsOf(here, store, departments, team) : [0];
      const rows = await query<Record<string, unknown>>(
        `SELECT s.id, s.name, s.floor_id, f.name AS floor_name, s.department_id, d.name AS department_name, s.is_main,
                (SELECT COUNT(*) FROM employees e WHERE e.section_id = s.id AND e.status = 'active' AND e.location_id = ?) AS everybody,
                (SELECT COUNT(*) FROM employees e WHERE e.section_id = s.id AND e.status = 'active' AND e.location_id = ? AND e.id IN (?)) AS mine
         FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id LEFT JOIN departments d ON d.id = s.department_id
         WHERE s.is_active = 1 AND (COALESCE(s.location_id, f.location_id) = ? OR COALESCE(s.location_id, f.location_id) IS NULL)
           AND (s.id IN (?) OR s.department_id IN (?) OR s.floor_id IN (?)
             ${departments.length > 1 ? "OR EXISTS (SELECT 1 FROM employees e WHERE e.section_id = s.id AND e.status = 'active' AND e.location_id = ? AND e.department_id IN (?))" : ''})
         ORDER BY f.sort_order, f.name, s.name`,
        [store, store, team, store, own, departments, floors, ...(departments.length > 1 ? [store, departments] : [])]);
      const heads = rows.length === 0 ? [] : await query<Record<string, unknown>>(
        `SELECT sa.id, sa.section_id, sa.employee_id, sa.assigned_by, h.full_name, h.app_access FROM supervisor_assignments sa JOIN employees h ON h.id = sa.employee_id AND h.status = 'active'
         WHERE sa.scope_type = 'section' AND sa.is_active = 1 AND sa.location_id = ? AND sa.section_id IN (?) ORDER BY h.full_name`, [store, rows.map((r) => Number(r.id))]);
      out.push(...rows.map((r) => {
        const unit = here.find((u) => (u.scope_type === 'section' ? Number(u.section_id) === Number(r.id) : r.department_id !== null && Number(u.department_id) === Number(r.department_id)));
        return {
          id: Number(r.id), name: String(r.name), locationId: store, locationName: here[0].location_name, floorId: num(r.floor_id), floorName: r.floor_name ? String(r.floor_name) : null,
          chosen: Number(r.is_main) === 1, unitId: unit ? Number(unit.id) : null, departmentName: r.department_name ? String(r.department_name) : null,
          people: Number(r.mine), others: Number(r.everybody) - Number(r.mine),
          headList: heads.filter((h) => Number(h.section_id) === Number(r.id)).map((h) => ({
            assignmentId: Number(h.id), employeeId: Number(h.employee_id), name: String(h.full_name), canSignIn: Number(h.app_access) === 1,
            canRemove: unit?.scope_type === 'department' && Number(h.assigned_by) === user.id,
          })),
        };
      }));
    }
    return out;
  }

  /** The floors of the head's departments and of their sections, and the floor where most of their people work. */
  private static async floorsOf(here: UnitRow[], store: number, departments: number[], team: number[]): Promise<number[]> {
    const [linked, busiest] = await Promise.all([
      query<{ floor_id: number }>('SELECT DISTINCT floor_id FROM mall_sections WHERE is_active = 1 AND floor_id IS NOT NULL AND department_id IN (?) AND (location_id = ? OR location_id IS NULL)', [departments, store]),
      query<{ floor_id: number }>(
        `SELECT COALESCE(s.floor_id, e.floor_id) AS floor_id FROM employees e LEFT JOIN mall_sections s ON s.id = e.section_id
         WHERE e.id IN (?) AND e.location_id = ? AND COALESCE(s.floor_id, e.floor_id) IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT 1`, [team, store]),
    ]);
    return [0, ...here.map((u) => Number(u.department_floor ?? 0)), ...linked.map((r) => Number(r.floor_id)), ...busiest.map((r) => Number(r.floor_id))];
  }

  static async overview(user: AuthUser) {
    const units = await MainSectionService.units(user);
    if (units.length === 0) throw ApiError.forbidden('You do not look after a department or section.');
    const wholes = units.filter((u) => u.scope_type === 'department');
    const sections = await MainSectionService.reach(user, units);
    const stores = [...new Set(wholes.map((u) => Number(u.location_id)))];
    const floors = stores.length === 0 ? [] : await query<{ id: number; name: string; location_id: number | null }>(
      'SELECT id, name, location_id FROM mall_floors WHERE is_active = 1 AND (location_id IN (?) OR location_id IS NULL) ORDER BY sort_order, name', [stores]);
    return {
      canChoose: wholes.length > 0,
      departments: wholes.map((u) => ({
        unitId: Number(u.id), departmentId: Number(u.department_id), name: String(u.department_name ?? ''), locationId: Number(u.location_id), locationName: u.location_name,
        floorId: num(u.department_floor), floors: floors.filter((f) => f.location_id === null || Number(f.location_id) === Number(u.location_id)).map((f) => ({ id: Number(f.id), name: f.name })),
      })),
      sections: sections.map((s) => ({ ...s, main: s.chosen || !sections.some((o) => o.locationId === s.locationId && o.chosen) })),
    };
  }

  /** The chosen ones become the main sections; the others stay sections and can be chosen again. */
  static async choose(user: AuthUser, sectionIds: number[], ip?: string) {
    const units = await MainSectionService.units(user);
    if (!units.some((u) => u.scope_type === 'department')) throw ApiError.forbidden('Only the head of a whole department can choose the main sections.');
    const reach = await MainSectionService.reach(user, units);
    const wanted = new Set(sectionIds);
    if ([...wanted].some((id) => !reach.some((s) => s.id === id))) throw ApiError.forbidden('You can only choose sections of your own departments and floors.');
    const on = reach.filter((s) => wanted.has(s.id) && !s.chosen).map((s) => s.id);
    const off = reach.filter((s) => !wanted.has(s.id) && s.chosen).map((s) => s.id);
    if (on.length > 0) await execute('UPDATE mall_sections SET is_main = 1 WHERE id IN (?)', [on]);
    if (off.length > 0) await execute('UPDATE mall_sections SET is_main = 0 WHERE id IN (?)', [off]);
    if (on.length + off.length > 0) {
      await recordAudit({ actorId: user.id, action: 'store_org.section.main_chosen', entityType: 'mall_section', entityId: on[0] ?? off[0], after: { added: on, removed: off, byHead: true }, ip });
      broadcastEvent('org:structure-updated', { kind: 'section', id: on[0] ?? off[0] });
    }
    return MainSectionService.overview(user);
  }

  /** The head's own people in one section, with what they need every day. */
  static async people(user: AuthUser, sectionId: number) {
    const units = await MainSectionService.units(user);
    const section = (await MainSectionService.reach(user, units)).find((s) => s.id === sectionId);
    if (!section) throw ApiError.forbidden('This section is not on your floors or in your departments.');
    const team = (await headUnitEmployeeIds(user)) ?? [];
    const rows = await query<Record<string, unknown>>(
      `SELECT e.id, e.employee_code, e.full_name, e.photo_url, e.mobile, e.shift_code, e.department_id, d.name AS department_name, g.title AS designation, DATE_FORMAT(e.joining_date, '%Y-%m-%d') AS joining_date
       FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN designations g ON g.id = e.designation_id
       WHERE e.section_id = ? AND e.location_id = ? AND e.status = 'active' AND e.id IN (?) ORDER BY e.full_name`, [sectionId, section.locationId, [0, ...team]]);
    // The same status the attendance page shows, with holidays and approved leave worked out.
    const register = rows.length === 0 ? [] : (await DepartmentAttendanceService.getRegister(user, { date: today(), locationId: section.locationId })).records;
    const status = new Map(register.map((r) => [r.employeeId, r.status]));
    return {
      section,
      people: rows.map((r) => {
        const unit = units.find((u) => (u.scope_type === 'section' ? Number(u.section_id) === sectionId : Number(u.location_id) === section.locationId && Number(u.department_id) === num(r.department_id)));
        return {
          employeeId: Number(r.id), employeeCode: String(r.employee_code), fullName: String(r.full_name), photoUrl: r.photo_url ? String(r.photo_url) : null, designationTitle: r.designation ? String(r.designation) : null,
          shiftCode: r.shift_code ? String(r.shift_code) : null, sectionId, sectionName: section.name, phone: r.mobile ? String(r.mobile) : null, joiningDate: r.joining_date ? String(r.joining_date) : null,
          departmentName: r.department_name ? String(r.department_name) : null, unitId: unit ? Number(unit.id) : null, status: status.get(Number(r.id)) ?? null,
        };
      }),
    };
  }
}
