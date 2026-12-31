import { execute, query, queryOne } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { BILL_PHOTO } from '../lib/billing.js';
import { ApiError } from '../lib/http.js';
import { HOUSEKEEPING_TASK_SET, PACKING_TASK_SET, supplyDuty } from '../lib/supplies.js';
import { assertLocationAccess, rawAllowedLocationIds, structuralScope } from '../lib/scope.js';
import type { AuthUser } from './AuthService.js';
import { departmentNameKey, normalizeDepartmentName } from './DepartmentImportService.js';

/** head = the department's active head, staff = people of the department, floor = the supervisor of each floor. */
export type RuleRecipient = 'head' | 'staff' | 'floor';
export type TaskSlot = 'morning' | 'operations' | 'evening' | 'closing';
export type TaskPriority = 'critical' | 'high' | 'medium' | 'low';

export interface TaskRule {
  id: number;
  /** The common rule this one replaces in its store; otherwise its own id. */
  baseId: number;
  locationId: number | null;
  taskSet: string;
  recipient: RuleRecipient;
  departmentName: string | null;
  designations: string[];
  isActive: boolean;
}

export interface SetTask {
  id: number;
  baseId: number;
  locationId: number | null;
  taskSet: string;
  title: string;
  description: string | null;
  priority: TaskPriority;
  timeSlot: TaskSlot;
  taskOrder: number;
  requiresEvidence: boolean;
  evidenceType: string | null;
  requiresMetric: boolean;
  metricLabel: string | null;
  metricUnit: string | null;
  isActive: boolean;
}

interface StoreEmployee {
  id: number;
  name: string;
  code: string;
  inStore: boolean;
  isSuperAdmin: boolean;
  departmentId: number | null;
  floorId: number | null;
  sectionId: number | null;
  managerId: number | null;
  designation: string | null;
  /** Packing or housekeeping supervisor, also when they head a section or have only the role. */
  duty: ReturnType<typeof supplyDuty>;
}

export interface PlanPerson {
  employeeId: number;
  name: string;
  code: string;
  designation: string | null;
  why: string;
  warning: string | null;
}

/** One rule applied to one department (or floor) of one store. */
export interface PlanEntry {
  rule: TaskRule;
  departmentId: number | null;
  departmentName: string | null;
  departmentMissing: boolean;
  floorId: number | null;
  floorName: string | null;
  people: PlanPerson[];
  /** Why nobody receives these tasks; null when somebody does. */
  needsPerson: string | null;
  taskCount: number;
}

export interface PlannedTask {
  task: SetTask;
  departmentId: number | null;
  sectionId: number | null;
}

export interface PlannedPerson {
  employeeId: number;
  name: string;
  code: string;
  designation: string | null;
  managerId: number | null;
  departments: string[];
  taskSets: string[];
  warnings: string[];
  tasks: PlannedTask[];
}

export interface StorePlan {
  locationId: number;
  locationName: string;
  storeManagerId: number | null;
  rules: TaskRule[];
  setTasks: SetTask[];
  departments: { id: number; name: string; locationId: number | null }[];
  headsByDepartment: Map<number, { id: number; name: string }[]>;
  entries: PlanEntry[];
  people: Map<number, PlannedPerson>;
}

export const NOT_SET_WARNING = 'Department not set';

const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b) && normalizeDepartmentName(a).toLowerCase() === normalizeDepartmentName(b).toLowerCase();

const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

function parseDesignations(raw: unknown): string[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(String(raw));
    return Array.isArray(list) ? list.map((item) => String(item).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function isFullAdmin(user: AuthUser): boolean {
  return user.roleSlug === 'super_admin' || (user.permissions ?? []).includes('*') || (user.roleLevel ?? 0) >= 80;
}

const isStoreManager = (user: AuthUser) => ['store_manager', 'location_manager'].includes(user.roleSlug);

/** Creating the day's tasks for a store: task-assign permission and that store. All stores only for people who have all stores. */
export async function assertCanGenerate(user: AuthUser, locationId: number | null): Promise<void> {
  const perms = user.permissions ?? [];
  const allowed = user.roleSlug === 'super_admin' || perms.includes('*') || perms.includes('tasks.assign');
  if (!allowed) throw ApiError.forbidden('You do not have permission to assign the daily tasks.');
  if (locationId === null) {
    if ((await rawAllowedLocationIds(user)) !== null) throw ApiError.forbidden('Choose one of your stores. Only people with access to all stores can do this for all stores.');
  } else {
    await assertLocationAccess(user, locationId);
  }
  if (isFullAdmin(user) || isStoreManager(user)) return;
  // A section, department or floor head manages part of a store, not the whole store.
  const { floorIds, departmentIds, sectionIds } = await structuralScope(user);
  if (floorIds !== null || departmentIds !== null || sectionIds !== null) {
    throw ApiError.forbidden('Only a store manager or an administrator can assign the daily tasks of a whole store.');
  }
}

/** "Who does what" is for administrators and Store Managers, in their own stores. */
export async function assertCanManageRules(user: AuthUser, locationId: number | null): Promise<void> {
  if (!isFullAdmin(user) && !isStoreManager(user)) throw ApiError.forbidden('Only administrators and Store Managers can see or change who does what.');
  if (locationId === null) {
    if ((await rawAllowedLocationIds(user)) !== null) throw ApiError.forbidden('Only people with access to all stores can change this for all stores.');
  } else {
    await assertLocationAccess(user, locationId);
  }
}

const RULE_COLUMNS = 'id, base_rule_id, location_id, task_set, recipient, department_name, designations, is_active, sort_order';

function toRule(row: Record<string, unknown>): TaskRule {
  return {
    id: Number(row.id),
    baseId: Number(row.base_rule_id ?? row.id),
    locationId: num(row.location_id),
    taskSet: String(row.task_set),
    recipient: String(row.recipient) as RuleRecipient,
    departmentName: row.department_name ? String(row.department_name) : null,
    designations: parseDesignations(row.designations),
    isActive: Number(row.is_active) === 1,
  };
}

function toSetTask(row: Record<string, unknown>): SetTask {
  return {
    id: Number(row.id),
    baseId: Number(row.base_template_id ?? row.id),
    locationId: num(row.location_id),
    taskSet: String(row.designation_title),
    title: String(row.title),
    description: row.description ? String(row.description) : null,
    priority: String(row.priority) as TaskPriority,
    timeSlot: String(row.time_slot) as TaskSlot,
    taskOrder: Number(row.task_order),
    requiresEvidence: Number(row.requires_evidence) === 1,
    evidenceType: row.evidence_type ? String(row.evidence_type) : null,
    requiresMetric: Number(row.requires_metric) === 1,
    metricLabel: row.metric_label ? String(row.metric_label) : null,
    metricUnit: row.metric_unit ? String(row.metric_unit) : null,
    isActive: Number(row.is_active) === 1,
  };
}

/** Common rows, with a store's own version taking the place of the common one it was made from. */
function forStore<T extends { id: number; baseId: number; locationId: number | null }>(rows: T[]): T[] {
  const replaced = new Set(rows.filter((row) => row.locationId !== null && row.baseId !== row.id).map((row) => row.baseId));
  return rows.filter((row) => row.locationId !== null || !replaced.has(row.id));
}

export class TaskRuleService {
  static async rulesFor(locationId: number): Promise<TaskRule[]> {
    const rows = await query<Record<string, unknown>>(
      `SELECT ${RULE_COLUMNS} FROM task_assignment_rules WHERE location_id IS NULL OR location_id = ? ORDER BY sort_order, id`,
      [locationId],
    );
    return forStore(rows.map(toRule));
  }

  static async tasksFor(locationId: number): Promise<SetTask[]> {
    const rows = await query<Record<string, unknown>>(
      `SELECT * FROM task_templates WHERE location_id IS NULL OR location_id = ?
       ORDER BY designation_title, FIELD(time_slot, 'morning','operations','evening','closing'), task_order, id`,
      [locationId],
    );
    return forStore(rows.map(toSetTask));
  }

  /** Active stores, without the "All locations" placeholder. */
  static async storeIds(): Promise<number[]> {
    const rows = await query<{ id: number }>("SELECT id FROM locations WHERE is_active = 1 AND code <> 'ALL' ORDER BY id");
    return rows.map((row) => Number(row.id));
  }

  /**
   * Applies the rules to one store: who receives which tasks today, and which sets have nobody.
   * Generation, preview, "Who does what" and the clean-up all use this one answer.
   */
  static async plan(locationId: number): Promise<StorePlan> {
    const [store, rules, setTasks, departmentRows, floorRows, employeeRows, supervisorRows, managerRow] = await Promise.all([
      queryOne<{ id: number; name: string }>('SELECT id, name FROM locations WHERE id = ?', [locationId]),
      TaskRuleService.rulesFor(locationId),
      TaskRuleService.tasksFor(locationId),
      query<{ id: number; name: string; location_id: number | null }>(
        'SELECT id, name, location_id FROM departments WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY location_id IS NULL, name, id',
        [locationId],
      ),
      query<{ id: number; name: string; supervisor_employee_id: number | null }>(
        'SELECT id, name, supervisor_employee_id FROM mall_floors WHERE is_active = 1 AND location_id = ? ORDER BY sort_order, id',
        [locationId],
      ),
      query<Record<string, unknown>>(
        `SELECT e.id, e.full_name, e.employee_code, e.location_id, e.department_id, e.floor_id, e.section_id, e.manager_id,
                dg.title AS designation, r.slug AS role_slug,
                (SELECT GROUP_CONCAT(COALESCE(hd.name, hs.name) SEPARATOR '\n') FROM supervisor_assignments h LEFT JOIN departments hd ON hd.id = h.department_id AND h.scope_type = 'department'
                   LEFT JOIN mall_sections hs ON hs.id = h.section_id AND h.scope_type = 'section' WHERE h.employee_id = e.id AND h.location_id = ? AND h.is_active = 1) AS headed
         FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN designations dg ON dg.id = e.designation_id
         WHERE e.status = 'active' AND (e.location_id = ?
            OR e.id IN (SELECT sa.employee_id FROM supervisor_assignments sa WHERE sa.location_id = ? AND sa.is_active = 1)
            OR e.id IN (SELECT f.supervisor_employee_id FROM mall_floors f WHERE f.location_id = ? AND f.supervisor_employee_id IS NOT NULL))
         ORDER BY e.id`,
        [locationId, locationId, locationId, locationId],
      ),
      query<{ employee_id: number; scope_type: string; department_id: number | null; floor_id: number | null }>(
        `SELECT employee_id, scope_type, department_id, floor_id FROM supervisor_assignments
         WHERE location_id = ? AND is_active = 1 AND scope_type IN ('department','floor') ORDER BY is_primary DESC, id`,
        [locationId],
      ),
      queryOne<{ id: number }>(
        `SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id
         WHERE e.status = 'active' AND e.location_id = ? AND r.slug = 'store_manager' ORDER BY e.id LIMIT 1`,
        [locationId],
      ),
    ]);
    if (!store) throw ApiError.notFound('Store not found.');

    const employees = new Map<number, StoreEmployee>();
    for (const row of employeeRows) {
      employees.set(Number(row.id), {
        id: Number(row.id),
        name: String(row.full_name),
        code: String(row.employee_code),
        inStore: Number(row.location_id) === locationId,
        isSuperAdmin: row.role_slug === 'super_admin',
        departmentId: num(row.department_id),
        floorId: num(row.floor_id),
        sectionId: num(row.section_id),
        managerId: num(row.manager_id),
        designation: row.designation ? String(row.designation) : null,
        duty: supplyDuty({ roleSlug: String(row.role_slug), designationTitle: row.designation as string | null, units: String(row.headed ?? '').split('\n') }),
      });
    }
    // The Super Admin runs the system; daily store work never goes to them.
    const staff = [...employees.values()].filter((e) => e.inStore && !e.isSuperAdmin);
    const departments = departmentRows.map((d) => ({ id: Number(d.id), name: String(d.name), locationId: num(d.location_id) }));

    const headsByDepartment = new Map<number, { id: number; name: string }[]>();
    const floorHeads = new Map<number, number[]>();
    const push = <T>(map: Map<number, T[]>, key: number, value: T) => map.set(key, [...(map.get(key) ?? []), value]);
    for (const row of supervisorRows) {
      const person = employees.get(Number(row.employee_id));
      if (!person) continue;
      if (row.scope_type === 'department' && row.department_id) {
        const list = headsByDepartment.get(Number(row.department_id)) ?? [];
        if (!list.some((h) => h.id === person.id)) push(headsByDepartment, Number(row.department_id), { id: person.id, name: person.name });
      }
      if (row.scope_type === 'floor' && row.floor_id) push(floorHeads, Number(row.floor_id), person.id);
    }
    for (const floor of floorRows) {
      if (floor.supervisor_employee_id && !floorHeads.has(Number(floor.id))) floorHeads.set(Number(floor.id), [Number(floor.supervisor_employee_id)]);
    }

    const matchDepartments = (name: string | null) => {
      const key = departmentNameKey(name);
      return key ? departments.filter((d) => departmentNameKey(d.name) === key) : [];
    };
    const realHeads = (ids: number[]) =>
      [...new Set(ids.flatMap((id) => (headsByDepartment.get(id) ?? []).map((h) => h.id)))]
        .map((id) => employees.get(id)!)
        .filter((e) => !e.isSuperAdmin);
    const person = (e: StoreEmployee, why: string, warning: string | null = null): PlanPerson => ({
      employeeId: e.id, name: e.name, code: e.code, designation: e.designation, why, warning,
    });

    const activeRules = rules.filter((rule) => rule.isActive);
    const headRules = activeRules.filter((rule) => rule.recipient === 'head');
    /** Departments (ids) whose head set belongs to the same task set: a stand-in placed there is not borrowed by another one. */
    const setDepartments = new Map<string, Set<number>>();
    for (const rule of headRules) {
      const ids = setDepartments.get(rule.taskSet) ?? new Set<number>();
      for (const d of matchDepartments(rule.departmentName)) ids.add(d.id);
      setDepartments.set(rule.taskSet, ids);
    }

    const headPeople = (rule: TaskRule): PlanPerson[] => {
      const ids = matchDepartments(rule.departmentName).map((d) => d.id);
      const heads = realHeads(ids);
      const duty = rule.taskSet === PACKING_TASK_SET ? 'packing' : rule.taskSet === HOUSEKEEPING_TASK_SET ? 'housekeeping' : null;
      if (duty) {
        // Everybody who supervises it, also with the role only or as head of a section: a store can have one for each shift.
        const others = staff.filter((e) => e.duty[duty] && !heads.includes(e));
        return [...heads.map((e) => person(e, 'Department head')), ...others.map((e) => person(e, `Works as ${rule.taskSet}`))];
      }
      if (heads.length > 0) return heads.map((e) => person(e, 'Department head'));
      const standIns = staff.filter((e) => same(e.designation, rule.taskSet));
      const inside = standIns.find((e) => e.departmentId !== null && ids.includes(e.departmentId));
      if (inside) return [person(inside, `No head set: has the designation ${rule.taskSet}`)];
      const elsewhere = setDepartments.get(rule.taskSet) ?? new Set<number>();
      const free = standIns.filter((e) => e.departmentId === null || !elsewhere.has(e.departmentId));
      const chosen = free.find((e) => e.departmentId === null) ?? free[0];
      return chosen
        ? [person(chosen, `No head set: has the designation ${rule.taskSet}`, chosen.departmentId === null ? NOT_SET_WARNING : 'Works in another department')]
        : [];
    };

    const staffPeople = (rule: TaskRule): PlanPerson[] => {
      const ids = matchDepartments(rule.departmentName).map((d) => d.id);
      const key = departmentNameKey(rule.departmentName);
      // The head already has the head's tasks of this department, so not the staff's as well.
      const headSet = new Set(
        headRules.filter((r) => departmentNameKey(r.departmentName) === key).flatMap((r) => headPeople(r).map((p) => p.employeeId)),
      );
      const pool = staff.filter((e) => !headSet.has(e.id));
      if (rule.designations.length === 0) {
        return pool.filter((e) => e.departmentId !== null && ids.includes(e.departmentId)).map((e) => person(e, 'Works in this department'));
      }
      const fits = pool.filter((e) => rule.designations.some((title) => same(title, e.designation)));
      const list = [
        ...fits.filter((e) => e.departmentId !== null && ids.includes(e.departmentId)).map((e) => person(e, `Designation ${e.designation}`)),
        ...fits.filter((e) => e.departmentId === null).map((e) => person(e, `Designation ${e.designation}`, NOT_SET_WARNING)),
      ];
      if (list.length > 0) return list;
      return pool
        .filter((e) => same(e.designation, rule.taskSet))
        .map((e) => person(e, `Designation ${e.designation}`, 'Works in another department'));
    };

    const floorPeople = (rule: TaskRule, floorId: number): PlanPerson[] => {
      const assigned = [...new Set(floorHeads.get(floorId) ?? [])].map((id) => employees.get(id)).filter((e): e is StoreEmployee => Boolean(e && !e.isSuperAdmin));
      if (assigned.length > 0) return assigned.map((e) => person(e, 'Floor supervisor'));
      const fits = staff.filter((e) => rule.designations.some((title) => same(title, e.designation)));
      const here = fits.filter((e) => e.floorId === floorId);
      if (here.length > 0) return here.map((e) => person(e, `Designation ${e.designation}`));
      return fits.filter((e) => e.floorId === null).map((e) => person(e, `Designation ${e.designation}`, 'Floor not set'));
    };

    const activeTasks = setTasks.filter((task) => task.isActive);
    const tasksOf = (set: string) => activeTasks.filter((task) => same(task.taskSet, set));
    const entries: PlanEntry[] = [];
    for (const rule of activeRules) {
      const taskCount = tasksOf(rule.taskSet).length;
      if (rule.recipient === 'floor') {
        for (const floor of floorRows) {
          const people = floorPeople(rule, Number(floor.id));
          entries.push({
            rule, departmentId: null, departmentName: null, departmentMissing: false,
            floorId: Number(floor.id), floorName: String(floor.name), people, taskCount,
            needsPerson: people.length ? null : `No supervisor is set for this floor and nobody on it has the designation ${rule.designations.join(' or ')}.`,
          });
        }
        continue;
      }
      const found = matchDepartments(rule.departmentName);
      const people = rule.recipient === 'head' ? headPeople(rule) : staffPeople(rule);
      const who = rule.recipient === 'head' ? rule.taskSet : rule.designations.join(' or ');
      let needsPerson: string | null = null;
      if (people.length === 0) {
        if (found.length === 0) needsPerson = `This store has no department called ${rule.departmentName}.`;
        else if (rule.recipient === 'head' && found.some((d) => headsByDepartment.has(d.id))) needsPerson = 'The head is the Super Admin, who gets no daily tasks. Set a head who works in the store.';
        else if (rule.recipient === 'head') needsPerson = `No head is set and nobody in this store has the designation ${who}.`;
        else needsPerson = who ? `Nobody has the designation ${who}.` : 'Nobody works in this department.';
      }
      entries.push({
        rule, departmentId: found[0]?.id ?? null, departmentName: found[0]?.name ?? rule.departmentName, departmentMissing: found.length === 0,
        floorId: null, floorName: null, people, needsPerson, taskCount,
      });
    }

    const people = new Map<number, PlannedPerson>();
    for (const entry of entries) {
      const tasks = tasksOf(entry.rule.taskSet);
      for (const p of entry.people) {
        const employee = employees.get(p.employeeId)!;
        const row = people.get(p.employeeId) ?? {
          employeeId: p.employeeId, name: p.name, code: p.code, designation: p.designation, managerId: employee.managerId,
          departments: [], taskSets: [], warnings: [], tasks: [],
        };
        const place = entry.departmentName ?? entry.floorName;
        if (place && !row.departments.includes(place)) row.departments.push(place);
        if (!row.taskSets.includes(entry.rule.taskSet)) row.taskSets.push(entry.rule.taskSet);
        if (p.warning && !row.warnings.includes(p.warning)) row.warnings.push(p.warning);
        const departmentId = entry.departmentId ?? employee.departmentId;
        for (const task of tasks) {
          // Heading two departments with the same set still means one copy of each task.
          if (row.tasks.some((t) => t.task.baseId === task.baseId)) continue;
          row.tasks.push({ task, departmentId, sectionId: departmentId === employee.departmentId ? employee.sectionId : null });
        }
        people.set(p.employeeId, row);
      }
    }

    return {
      locationId, locationName: String(store.name), storeManagerId: managerRow ? Number(managerRow.id) : null,
      rules, setTasks, departments, headsByDepartment, entries, people,
    };
  }

  // ------------------------------------------------------------------ "Who does what"
  static async whoDoesWhat(user: AuthUser, locationId: number) {
    await assertCanManageRules(user, locationId);
    const plan = await TaskRuleService.plan(locationId);
    const counts = await query<{ department_id: number; total: number }>(
      "SELECT department_id, COUNT(*) AS total FROM employees WHERE status = 'active' AND location_id = ? AND department_id IS NOT NULL GROUP BY department_id",
      [locationId],
    );
    const staffCount = new Map(counts.map((row) => [Number(row.department_id), Number(row.total)]));

    type SetRow = {
      ruleId: number; taskSet: string; recipient: RuleRecipient; designations: string[]; departmentName: string | null;
      isActive: boolean; storeOnly: boolean; floorName: string | null; people: PlanPerson[]; taskCount: number; needsPerson: string | null;
    };
    const setRow = (rule: TaskRule, entry?: PlanEntry): SetRow => ({
      ruleId: rule.id, taskSet: rule.taskSet, recipient: rule.recipient, designations: rule.designations, departmentName: rule.departmentName,
      isActive: rule.isActive, storeOnly: rule.locationId !== null, floorName: entry?.floorName ?? null, people: entry?.people ?? [],
      taskCount: entry?.taskCount ?? plan.setTasks.filter((t) => t.isActive && same(t.taskSet, rule.taskSet)).length,
      needsPerson: entry?.needsPerson ?? null,
    });

    const usedKeys = new Set(plan.rules.map((rule) => departmentNameKey(rule.departmentName)).filter(Boolean));
    const groups = new Map<string, { id: number | null; name: string; missing: boolean; heads: { id: number; name: string }[]; staffCount: number; sets: SetRow[] }>();
    for (const d of plan.departments) {
      const key = departmentNameKey(d.name);
      const heads = plan.headsByDepartment.get(d.id) ?? [];
      const total = staffCount.get(d.id) ?? 0;
      // A common department is listed only where this store uses it.
      if (d.locationId === null && !usedKeys.has(key) && heads.length === 0 && total === 0) continue;
      const group = groups.get(key) ?? { id: d.id, name: d.name, missing: false, heads: [], staffCount: 0, sets: [] };
      group.heads.push(...heads.filter((h) => !group.heads.some((x) => x.id === h.id)));
      group.staffCount += total;
      groups.set(key, group);
    }
    const floors: SetRow[] = [];
    for (const rule of plan.rules) {
      const own = plan.entries.filter((entry) => entry.rule.id === rule.id);
      if (rule.recipient === 'floor') {
        if (own.length === 0) floors.push(setRow(rule));
        else floors.push(...own.map((entry) => setRow(rule, entry)));
        continue;
      }
      const key = departmentNameKey(rule.departmentName);
      if (!groups.has(key)) groups.set(key, { id: null, name: rule.departmentName ?? 'No department', missing: true, heads: [], staffCount: 0, sets: [] });
      groups.get(key)!.sets.push(setRow(rule, own[0]));
    }

    return {
      locationId, locationName: plan.locationName,
      canChangeAllStores: isFullAdmin(user) && (await rawAllowedLocationIds(user)) === null,
      departments: [...groups.values()].sort((a, b) => Number(a.missing) - Number(b.missing) || Number(b.sets.length > 0) - Number(a.sets.length > 0) || a.name.localeCompare(b.name)),
      floors,
      needsPerson: plan.entries.filter((e) => e.needsPerson && e.taskCount > 0).map((e) => ({
        ruleId: e.rule.id, taskSet: e.rule.taskSet, recipient: e.rule.recipient, departmentId: e.departmentId, departmentMissing: e.departmentMissing,
        place: e.floorName ?? e.departmentName ?? '', reason: e.needsPerson!,
      })),
      warnings: [...plan.people.values()].filter((p) => p.warnings.length > 0).map((p) => ({ employeeId: p.employeeId, name: p.name, taskSets: p.taskSets, warnings: p.warnings })),
      setTasks: plan.setTasks,
      designations: (await query<{ title: string }>('SELECT DISTINCT title FROM designations ORDER BY title')).map((row) => String(row.title)),
    };
  }

  /** `locationId` null changes the common rule; otherwise only this store's own version is written. */
  static async saveRule(
    user: AuthUser,
    ruleId: number,
    input: { locationId: number | null; departmentName?: string; designations?: string[]; isActive?: boolean },
    ip?: string,
  ): Promise<{ id: number }> {
    await assertCanManageRules(user, input.locationId);
    const row = await queryOne<Record<string, unknown>>(`SELECT ${RULE_COLUMNS} FROM task_assignment_rules WHERE id = ?`, [ruleId]);
    if (!row) throw ApiError.notFound('Rule not found.');
    let rule = toRule(row);
    if (rule.locationId !== null) {
      await assertCanManageRules(user, rule.locationId);
      if (input.locationId === null && rule.baseId === rule.id) throw ApiError.badRequest('This task set belongs to one store only.');
      if (input.locationId !== null && input.locationId !== rule.locationId) throw ApiError.badRequest('This rule belongs to another store.');
      // "All stores" from a store's own version means the common rule it came from.
      if (input.locationId === null) rule = toRule((await queryOne<Record<string, unknown>>(`SELECT ${RULE_COLUMNS} FROM task_assignment_rules WHERE id = ?`, [rule.baseId]))!);
    }
    const departmentName = rule.recipient === 'floor' ? null : normalizeDepartmentName(input.departmentName ?? rule.departmentName);
    if (rule.recipient !== 'floor') {
      if (!departmentName) throw ApiError.badRequest('Choose a department.');
      if (input.departmentName !== undefined) await TaskRuleService.assertDepartmentExists(departmentName, input.locationId);
    }
    const designations = input.designations ? [...new Set(input.designations.map((d) => d.trim()).filter(Boolean))] : rule.designations;
    if (rule.recipient === 'floor' && designations.length === 0) throw ApiError.badRequest('Choose at least one designation.');
    // Emptying the list would silently give a designation's tasks to the whole department.
    if (rule.recipient === 'staff' && rule.designations.length > 0 && designations.length === 0) throw ApiError.badRequest('Choose at least one designation.');
    const isActive = input.isActive ?? rule.isActive;
    const values = [departmentName, designations.length ? JSON.stringify(designations) : null, isActive ? 1 : 0, user.id];

    let id = rule.id;
    if (input.locationId !== null && rule.locationId === null) {
      await execute(
        `INSERT INTO task_assignment_rules (base_rule_id, location_id, task_set, recipient, department_name, designations, is_active, updated_by, sort_order)
         SELECT id, ?, task_set, recipient, ?, ?, ?, ?, sort_order FROM task_assignment_rules WHERE id = ?
         ON DUPLICATE KEY UPDATE department_name = VALUES(department_name), designations = VALUES(designations), is_active = VALUES(is_active), updated_by = VALUES(updated_by)`,
        [input.locationId, ...values, rule.id],
      );
      id = Number((await queryOne<{ id: number }>('SELECT id FROM task_assignment_rules WHERE base_rule_id = ? AND location_id = ?', [rule.id, input.locationId]))!.id);
    } else {
      await execute('UPDATE task_assignment_rules SET department_name = ?, designations = ?, is_active = ?, updated_by = ? WHERE id = ?', [...values, rule.id]);
    }
    await recordAudit({
      actorId: user.id, action: 'task_rule.changed', entityType: 'task_rule', entityId: id,
      before: rule, after: { locationId: input.locationId, departmentName, designations, isActive }, ip,
    });
    return { id };
  }

  private static async assertDepartmentExists(name: string, locationId: number | null): Promise<void> {
    const rows = await query<{ name: string }>(
      `SELECT name FROM departments WHERE is_active = 1 ${locationId === null ? '' : 'AND (location_id = ? OR location_id IS NULL)'}`,
      locationId === null ? [] : [locationId],
    );
    if (!rows.some((row) => departmentNameKey(row.name) === departmentNameKey(name))) throw ApiError.badRequest('This department does not exist in the store.');
  }

  /** Adds a task to a set, or to a department that has none yet (a new set for its head or staff is then made). */
  static async addTask(
    user: AuthUser,
    input: SetTaskInput & { locationId: number | null; taskSet?: string; departmentName?: string; recipient?: 'head' | 'staff' },
    ip?: string,
  ): Promise<{ id: number }> {
    await assertCanManageRules(user, input.locationId);
    let taskSet = input.taskSet?.trim();
    if (taskSet) {
      const known = await queryOne<{ task_set: string }>(
        'SELECT task_set FROM task_assignment_rules WHERE task_set = ? AND (location_id IS NULL OR location_id = ?) LIMIT 1',
        [taskSet, input.locationId],
      );
      if (!known) throw ApiError.badRequest('This task set does not exist.');
      taskSet = known.task_set;
    } else {
      const name = normalizeDepartmentName(input.departmentName);
      if (!name || !input.recipient) throw ApiError.badRequest('Choose a department and who should do the task.');
      await TaskRuleService.assertDepartmentExists(name, input.locationId);
      taskSet = `${name} ${input.recipient === 'head' ? 'head' : 'staff'}`.slice(0, 100);
      const existing = await queryOne<{ id: number }>(
        'SELECT id FROM task_assignment_rules WHERE task_set = ? AND (location_id IS NULL OR location_id = ?) LIMIT 1',
        [taskSet, input.locationId],
      );
      if (!existing) {
        await execute(
          'INSERT INTO task_assignment_rules (location_id, task_set, recipient, department_name, updated_by) VALUES (?, ?, ?, ?, ?)',
          [input.locationId, taskSet, input.recipient, name, user.id],
        );
      }
    }
    await TaskRuleService.assertTitleFree(input.locationId, input.title, null);
    const order = await queryOne<{ next: number }>(
      'SELECT COALESCE(MAX(task_order), 0) + 1 AS next FROM task_templates WHERE designation_title = ? AND time_slot = ?', [taskSet, input.timeSlot]);
    const res = await execute(
      `INSERT INTO task_templates (designation_title, location_id, time_slot, task_order, title, description, priority, requires_evidence, evidence_type,
         requires_metric, metric_label, metric_unit, is_active, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [taskSet, input.locationId, input.timeSlot, Number(order?.next ?? 1), input.title.trim(), input.description?.trim() || null, input.priority,
        input.requiresEvidence ? 1 : 0, input.requiresEvidence ? 'photo' : null, input.requiresMetric ? 1 : 0,
        input.requiresMetric ? input.metricLabel?.trim() || 'Number' : null, input.requiresMetric ? input.metricUnit?.trim() || null : null, user.id],
    );
    await recordAudit({ actorId: user.id, action: 'task_template.added', entityType: 'task_template', entityId: res.insertId, after: { ...input, taskSet }, ip });
    return { id: res.insertId };
  }

  /** Edits or switches a task on or off, for every store or (as the store's own copy) for one store. Never deletes. */
  static async saveTask(
    user: AuthUser,
    taskId: number,
    input: Partial<SetTaskInput> & { locationId: number | null; isActive?: boolean },
    ip?: string,
  ): Promise<{ id: number }> {
    await assertCanManageRules(user, input.locationId);
    const load = async (id: number) => {
      const row = await queryOne<Record<string, unknown>>('SELECT * FROM task_templates WHERE id = ?', [id]);
      if (!row) throw ApiError.notFound('Task not found.');
      return toSetTask(row);
    };
    let task = await load(taskId);
    if (task.locationId !== null) {
      await assertCanManageRules(user, task.locationId);
      if (input.locationId === null && task.baseId === task.id) throw ApiError.badRequest('This task belongs to one store only.');
      if (input.locationId !== null && input.locationId !== task.locationId) throw ApiError.badRequest('This task belongs to another store.');
      if (input.locationId === null) task = await load(task.baseId);
    }
    const next = {
      title: (input.title ?? task.title).trim(),
      description: (input.description === undefined ? task.description : input.description)?.trim() || null,
      priority: input.priority ?? task.priority,
      timeSlot: input.timeSlot ?? task.timeSlot,
      requiresEvidence: input.requiresEvidence ?? task.requiresEvidence,
      requiresMetric: input.requiresMetric ?? task.requiresMetric,
      metricLabel: input.metricLabel === undefined ? task.metricLabel : input.metricLabel?.trim() || null,
      metricUnit: input.metricUnit === undefined ? task.metricUnit : input.metricUnit?.trim() || null,
      isActive: input.isActive ?? task.isActive,
    };
    if (!same(next.title, task.title)) await TaskRuleService.assertTitleFree(input.locationId, next.title, task.baseId);
    const values = [
      next.title, next.description, next.priority, next.timeSlot, next.requiresEvidence ? 1 : 0, next.requiresEvidence ? task.evidenceType ?? 'photo' : task.evidenceType === BILL_PHOTO ? BILL_PHOTO : null,
      next.requiresMetric ? 1 : 0, next.requiresMetric ? next.metricLabel ?? 'Number' : null, next.requiresMetric ? next.metricUnit : null, next.isActive ? 1 : 0, user.id,
    ];
    const columns = ['title', 'description', 'priority', 'time_slot', 'requires_evidence', 'evidence_type', 'requires_metric', 'metric_label', 'metric_unit', 'is_active', 'updated_by'];
    let id = task.id;
    if (input.locationId !== null && task.locationId === null) {
      await execute(
        `INSERT INTO task_templates (base_template_id, location_id, designation_title, task_order, ${columns.join(', ')})
         VALUES (?, ?, ?, ?, ${columns.map(() => '?').join(', ')})
         ON DUPLICATE KEY UPDATE ${columns.map((c) => `${c} = VALUES(${c})`).join(', ')}`,
        [task.id, input.locationId, task.taskSet, task.taskOrder, ...values],
      );
      id = Number((await queryOne<{ id: number }>('SELECT id FROM task_templates WHERE base_template_id = ? AND location_id = ?', [task.id, input.locationId]))!.id);
    } else {
      await execute(`UPDATE task_templates SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...values, task.id]);
    }
    await recordAudit({ actorId: user.id, action: 'task_template.changed', entityType: 'task_template', entityId: id, before: task, after: { ...next, locationId: input.locationId }, ip });
    return { id };
  }

  /** Titles identify a task on a person's list, so two different daily tasks may not share one. */
  private static async assertTitleFree(locationId: number | null, title: string, exceptBaseId: number | null): Promise<void> {
    const row = await queryOne<{ id: number }>(
      `SELECT id FROM task_templates WHERE title = ? AND is_active = 1 ${locationId === null ? '' : 'AND (location_id IS NULL OR location_id = ?)'}
         AND (? IS NULL OR COALESCE(base_template_id, id) <> ?) LIMIT 1`,
      [title.trim(), ...(locationId === null ? [] : [locationId]), exceptBaseId, exceptBaseId],
    );
    if (row) throw ApiError.conflict('Another daily task already has this name. Choose a different name.');
  }
}

export interface SetTaskInput {
  title: string;
  description?: string | null;
  priority: TaskPriority;
  timeSlot: TaskSlot;
  requiresEvidence?: boolean;
  requiresMetric?: boolean;
  metricLabel?: string | null;
  metricUnit?: string | null;
}
