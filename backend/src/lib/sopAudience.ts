import { query } from '../db/index.js';

export const SOP_TARGET_TYPES = ['location', 'floor', 'department', 'section', 'designation', 'role', 'employee'] as const;
export type SopTargetType = (typeof SOP_TARGET_TYPES)[number];
export type SopAudience = 'everyone' | 'targeted';
export interface SopTarget {
  type: SopTargetType;
  id: number;
}

/**
 * THE rule for who gets an SOP, as an SQL condition on a template `t` and an employee `e`.
 * Every screen and check uses it, so a list, a count and a permission can never disagree.
 *
 *  - 'everyone' reaches everyone;
 *  - a named employee always gets the SOP;
 *  - otherwise the person must match at least one value in EVERY target type used
 *    (OR inside a type, AND between types);
 *  - only employees named: only they get it;
 *  - 'targeted' with no targets left reaches nobody.
 *
 * Section and department also match the units a person heads (supervisor_assignments).
 * `source` is the table holding the targets; the preview passes unsaved ones.
 */
export function sopAppliesSql(source = 'role_sop_targets'): string {
  // The Super Admin only follows the work, so no SOP applies to them.
  return `(e.role_id NOT IN (SELECT sr.id FROM roles sr WHERE sr.slug = 'super_admin') AND (t.audience = 'everyone'
    OR EXISTS (SELECT 1 FROM ${source} n WHERE n.template_id = t.id AND n.target_type = 'employee' AND n.target_id = e.id)
    OR (EXISTS (SELECT 1 FROM ${source} g WHERE g.template_id = t.id AND g.target_type <> 'employee')
      AND NOT EXISTS (
        SELECT 1 FROM ${source} g WHERE g.template_id = t.id AND g.target_type <> 'employee'
          AND NOT EXISTS (
            SELECT 1 FROM ${source} m WHERE m.template_id = t.id AND m.target_type = g.target_type AND (
              (m.target_type = 'location' AND m.target_id = e.location_id)
              OR (m.target_type = 'floor' AND m.target_id = e.floor_id)
              OR (m.target_type = 'designation' AND m.target_id = e.designation_id)
              OR (m.target_type = 'role' AND m.target_id = e.role_id)
              OR (m.target_type = 'department' AND (m.target_id = e.department_id OR EXISTS (
                SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = e.id AND sa.is_active = 1
                  AND sa.scope_type = 'department' AND sa.department_id = m.target_id)))
              OR (m.target_type = 'section' AND (m.target_id = e.section_id OR EXISTS (
                SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = e.id AND sa.is_active = 1
                  AND sa.scope_type = 'section' AND sa.section_id = m.target_id)))
            ))))))`;
}

/** Active employees who would get an SOP with this audience, by the same rule, before it is saved. */
export async function previewSopAudience(audience: SopAudience, targets: SopTarget[]) {
  if (audience === 'targeted' && targets.length === 0) return [];
  // Types are checked against the fixed list and ids are integers, so nothing typed by a user reaches the SQL text.
  const rows = targets
    .filter((x) => SOP_TARGET_TYPES.includes(x.type) && Number.isSafeInteger(x.id))
    .map((x) => `SELECT 1 AS template_id, '${x.type}' AS target_type, ${x.id} AS target_id`);
  const chosen = rows.length ? rows.join(' UNION ALL ') : "SELECT 1 AS template_id, '' AS target_type, 0 AS target_id FROM DUAL WHERE 1 = 0";
  return query<{ id: number; full_name: string; employee_code: string; role_name: string; location_name: string | null }>(
    `WITH chosen AS (${chosen})
     SELECT e.id, e.full_name, e.employee_code, r.name AS role_name, l.name AS location_name
     FROM employees e
     JOIN (SELECT 1 AS id, '${audience === 'everyone' ? 'everyone' : 'targeted'}' AS audience) t
     JOIN roles r ON r.id = e.role_id
     LEFT JOIN locations l ON l.id = e.location_id
     WHERE e.status = 'active' AND ${sopAppliesSql('chosen')}
     ORDER BY e.full_name, e.id`,
  );
}
