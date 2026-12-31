import type { PoolConnection } from 'mysql2/promise';
import { query, queryOne, transaction, txQuery, txQueryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { BILLER_DAILY_TASKS, isBiller, isBillingUnit } from '../lib/billing.js';
import { today } from '../lib/dates.js';
import { HOUSEKEEPING_TASK_SET } from '../lib/supplies.js';
import { UNTOUCHED } from '../lib/taskState.js';

/**
 * Changes to the data of a running system that happen once. Each keeps its own key in system_settings,
 * so what an administrator changes afterwards is never overridden. Nothing is deleted.
 */
async function once(key: string, change: (conn: PoolConnection) => Promise<void>): Promise<boolean> {
  if (await queryOne('SELECT 1 AS done FROM system_settings WHERE setting_key = ?', [key])) return false;
  return transaction(async (conn) => {
    await change(conn);
    const [res] = await conn.query("INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, 'true')", [key]);
    return (res as { affectedRows: number }).affectedRows > 0;
  });
}

export const HEADS_ONLY = 'daily_tasks_only_for_heads';
/**
 * Daily tasks go to heads and supervisors only. The sets for all staff of a department (cashiers, CRM,
 * warehouse and any added later) are switched off, and so is the closed warehouse. The Store Manager and
 * their assistant are found by designation, so their sets stay. Work nobody started is put away.
 */
export async function giveDailyTasksToHeadsOnly(): Promise<boolean> {
  return once(HEADS_ONLY, async (conn) => {
    const off = await txQuery<{ id: number; task_set: string }>(conn, `SELECT r.id, r.task_set FROM task_assignment_rules r LEFT JOIN task_assignment_rules b ON b.id = r.base_rule_id
      WHERE r.is_active = 1 AND ((r.recipient = 'staff' AND COALESCE(b.default_key, r.default_key, '') NOT IN ('store_manager', 'assistant_store_manager'))
        OR COALESCE(b.default_key, r.default_key, '') = 'warehouse_manager')`);
    if (off.length === 0) return;
    await conn.query('UPDATE task_assignment_rules SET is_active = 0 WHERE id IN (?)', [off.map((r) => r.id)]);
    const kept = new Set((await txQuery<{ task_set: string }>(conn, 'SELECT DISTINCT task_set FROM task_assignment_rules WHERE is_active = 1')).map((r) => r.task_set));
    const sets = [...new Set(off.map((r) => r.task_set))].filter((s) => !kept.has(s));
    if (sets.length > 0) {
      await conn.query(`UPDATE tasks t JOIN task_templates tt ON tt.id = t.template_id SET t.archived_at = NOW(3)
        WHERE t.generated_key IS NOT NULL AND tt.designation_title IN (?) AND ${UNTOUCHED}`, [sets]);
    }
  });
}

export const BILLER_LIST = 'biller_paid_and_cancelled_bills';
/**
 * The billers' list as asked for in December 2026: paid bills that wait for their customer in place of the
 * delivery bills, no return bills any more, and a number for paid and exchange bills.
 */
export async function renewBillerTasks(): Promise<boolean> {
  return once(BILLER_LIST, async (conn) => {
    for (const n of [9, 11]) {
      const task = BILLER_DAILY_TASKS.find((t) => t.key === `billing_supervisor:any_time:${n}`)!;
      const rows = await txQuery<{ id: number }>(conn, `SELECT o.id FROM task_templates o LEFT JOIN task_templates b ON b.id = o.base_template_id WHERE COALESCE(b.default_key, o.default_key) = ?`, [task.key]);
      if (rows.length === 0) continue;
      const ids = rows.map((r) => r.id);
      const values = [task.title, task.description, task.requiresEvidence, task.evidenceType, task.requiresMetric, task.metricLabel, task.metricUnit];
      const columns = 'title = ?, description = ?, requires_evidence = ?, evidence_type = ?, requires_metric = ?, metric_label = ?, metric_unit = ?';
      await conn.query(`UPDATE task_templates SET ${columns} WHERE id IN (?)`, [...values, ids]);
      await conn.query('UPDATE task_templates SET is_active = 1 WHERE default_key = ?', [task.key]);
      // Today's list was already given out; what is not handed in yet asks for the new work.
      await conn.query(`UPDATE tasks SET ${columns} WHERE template_id IN (?) AND start_date = ? AND archived_at IS NULL AND submitted_at IS NULL AND completed_at IS NULL
        AND status NOT IN ('completed','verified','approved','pending_approval','cancelled')`, [...values, ids, today()]);
    }
    await conn.query("UPDATE task_templates SET is_active = 0 WHERE designation_title = 'Billing Supervisor' AND title REGEXP 'returns? (of )?bill|returned bill'");
  });
}

export const CANCELLED_BILLS = 'biller_cancelled_bills_merged';
/**
 * Two tasks of the billers were about cancelled bills. The one that asks for the number stays; the other is
 * switched off, also where a store has its own version. Handed-in and started work stays as it is.
 */
export async function mergeCancelledBills(): Promise<boolean> {
  return once(CANCELLED_BILLS, async (conn) => {
    const idsOf = async (n: number) => (await txQuery<{ id: number }>(conn, 'SELECT o.id FROM task_templates o LEFT JOIN task_templates b ON b.id = o.base_template_id WHERE COALESCE(b.default_key, o.default_key) = ?', [`billing_supervisor:any_time:${n}`])).map((r) => r.id);
    const [kept, second] = [await idsOf(5), await idsOf(10)];
    if (kept.length === 0) return;
    const { description } = BILLER_DAILY_TASKS.find((t) => t.key === 'billing_supervisor:any_time:5')!;
    // A text an administrator wrote themselves stays.
    await conn.query("UPDATE task_templates SET description = ? WHERE id IN (?) AND description = 'Check every cancelled bill and every correction, and why it was made.'", [description, kept]);
    if (second.length === 0) return;
    await conn.query("UPDATE task_templates SET is_active = 1 WHERE default_key = 'billing_supervisor:any_time:5'");
    await conn.query('UPDATE task_templates SET is_active = 0 WHERE id IN (?)', [second]);
    await conn.query(`UPDATE tasks t SET t.archived_at = NOW(3) WHERE t.template_id IN (?) AND t.start_date >= ? AND ${UNTOUCHED}`, [second, today()]);
  });
}

export const BILLER_DESIGNATION = 'biller_designation_corrected';
const plain = (text: string | null) => (text ?? '').trim().toLowerCase();
/**
 * Heads of the billing counters who were entered as "Section Supervisor" of another department: they are
 * the Billing Supervisor of BILLERS. Only designation, department and a section of the old department change;
 * employee ID, sign-in, role and permissions stay as they are.
 */
export async function correctBillerDesignation(): Promise<number> {
  const changed: { id: number; before: object; after: object }[] = [];
  await once(BILLER_DESIGNATION, async (conn) => {
    const people = await txQuery<{ id: number; slug: string; location_id: number | null; department_id: number | null; department: string | null; designation_id: number | null; designation: string | null; section_id: number | null; section_department: number | null }>(conn,
      `SELECT e.id, r.slug, e.location_id, e.department_id, d.name AS department, e.designation_id, dg.title AS designation, e.section_id, s.department_id AS section_department
       FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN mall_sections s ON s.id = e.section_id
       WHERE e.status = 'active' AND r.slug IN ('billing_supervisor', 'section_supervisor', 'department_head') ORDER BY e.id`);
    for (const p of people) {
      const units = await txQuery<{ department_id: number | null; name: string | null }>(conn,
        `SELECT COALESCE(sa.department_id, s.department_id) AS department_id, COALESCE(d.name, s.name) AS name FROM supervisor_assignments sa
         LEFT JOIN departments d ON d.id = sa.department_id AND sa.scope_type = 'department' LEFT JOIN mall_sections s ON s.id = sa.section_id AND sa.scope_type = 'section'
         WHERE sa.employee_id = ? AND sa.is_active = 1 AND sa.scope_type IN ('department', 'section')`, [p.id]);
      if (!isBiller(p.slug, units.map((u) => u.name ?? '')) || plain(p.designation) !== 'section supervisor') continue;

      const headed = units.find((u) => u.department_id && isBillingUnit(u.name ?? ''))?.department_id ?? null;
      const billing = isBillingUnit(p.department ?? '') ? p.department_id : headed ?? (await txQuery<{ id: number; name: string }>(conn,
        'SELECT id, name FROM departments WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY location_id IS NULL, id', [p.location_id])).find((d) => isBillingUnit(d.name))?.id ?? null;
      let title = await txQueryOne<{ id: number }>(conn, "SELECT id FROM designations WHERE LOWER(TRIM(title)) = 'billing supervisor' ORDER BY is_active DESC, id LIMIT 1");
      if (!title) {
        const [res] = await conn.query("INSERT INTO designations (title, code, level, is_active) VALUES ('Billing Supervisor', 'BILLING_SUPERVISOR', 10, 1)");
        title = { id: (res as { insertId: number }).insertId };
      }
      const after = {
        designationId: Number(title.id), departmentId: billing === null ? p.department_id : Number(billing),
        // A section of the old department would still be shown as theirs.
        sectionId: billing !== null && p.section_department !== null && Number(p.section_department) !== Number(billing) ? null : p.section_id,
      };
      await conn.query('UPDATE employees SET designation_id = ?, department_id = ?, section_id = ? WHERE id = ?', [after.designationId, after.departmentId, after.sectionId, p.id]);
      changed.push({ id: Number(p.id), before: { designationId: p.designation_id, designation: p.designation, departmentId: p.department_id, department: p.department, sectionId: p.section_id }, after });
    }
  });
  for (const c of changed) {
    await recordAudit({ actorId: null, action: 'employee.biller_designation_corrected', entityType: 'employee', entityId: c.id, before: c.before, after: c.after });
  }
  return changed.length;
}

export const HOUSEKEEPING_DESIGNATION = 'housekeeping_supervisor_designation';
/** The new designation, to choose in Employees. An administrator who removes it afterwards is not overridden. */
export async function addHousekeepingDesignation(): Promise<boolean> {
  return once(HOUSEKEEPING_DESIGNATION, async (conn) => {
    if (await txQueryOne(conn, 'SELECT id FROM designations WHERE LOWER(TRIM(title)) = ? LIMIT 1', [HOUSEKEEPING_TASK_SET.toLowerCase()])) return;
    await conn.query("INSERT INTO designations (title, code, level, is_active) VALUES (?, 'HOUSEKEEPING_SUPERVISOR', 9, 1)", [HOUSEKEEPING_TASK_SET]);
  });
}

/** What is already switched, for the tests and the start-up log. */
export const doneUpdates = async () => (await query<{ setting_key: string }>('SELECT setting_key FROM system_settings WHERE setting_key IN (?)', [[HEADS_ONLY, BILLER_LIST, CANCELLED_BILLS, BILLER_DESIGNATION]])).map((r) => r.setting_key);
