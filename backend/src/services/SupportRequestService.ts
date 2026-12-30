import { execute, query, queryOne, transaction, txExecute } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { parseUtc, toIso } from '../lib/dates.js';
import { ApiError } from '../lib/http.js';
import { getSelectedLocationId } from '../lib/locationContext.js';
import { allowedLocationIds, storeManagerIds, visibleEmployeeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { bagSizesOf, CarryBagService } from './CarryBagService.js';
import { ownUnit } from './HeadUnitService.js';
import { NotificationService } from './NotificationService.js';

/**
 * What a head needs from somebody else: HR, the maintenance head, or the Junior Admin Manager and HR
 * for stationery. It goes to that person of the store by itself; after a day without an answer to the
 * store manager, then to the Super Admin. Stationery comes from the list of what the store has;
 * what is not there, or not enough of it, becomes a purchase request.
 * The packing supervisor asks for carry bags by size, the housekeeping supervisor for housekeeping
 * materials; both only from the Junior Admin Manager. Bags handed over are added to the bags in hand.
 */

export const SUPPORT_KINDS = ['hr', 'maintenance', 'stationery', 'bags', 'housekeeping'] as const;
export type SupportKind = (typeof SUPPORT_KINDS)[number];
/** Things that are handed over, unlike a question or a repair. */
export const isSupply = (kind: SupportKind): boolean => kind === 'stationery' || kind === 'bags' || kind === 'housekeeping';
/** Kinds with a list of what the store has, kept by the Junior Admin Manager. */
export const LISTED_KINDS = ['stationery', 'housekeeping'] as const;
export type ListedKind = (typeof LISTED_KINDS)[number];
export const SUPPORT_ANSWERS = ['in_progress', 'done', 'declined'] as const;
const LABEL: Record<SupportKind, string> = { hr: 'HR request', maintenance: 'Maintenance request', stationery: 'Stationery request', bags: 'Carry bags request', housekeeping: 'Housekeeping request' };
const SEES_ALL = new Set(['super_admin', 'data_analyst', 'company_owner']);
const HOUR = 3_600_000;
/** What can be wrong; the text is what everybody reads. */
export const PROBLEMS = {
  lights: 'Lights', electrical: 'Electrical, switch or socket', cooling: 'AC or fan', plumbing: 'Water or plumbing', furniture: 'Rack, furniture or display', door: 'Door, lock or shutter',
  lift: 'Lift or escalator', building: 'Floor, wall or ceiling', computer: 'Computer, printer or billing', cctv: 'CCTV or alarm', cleaning: 'Cleaning', other: 'Something else',
} as const;
export type Problem = keyof typeof PROBLEMS;
export const MAX_PHOTOS = 3;
const labelOf = (r: { kind: SupportKind; is_purchase?: unknown }) => (Number(r.is_purchase) ? 'Purchase request' : LABEL[r.kind]);
const HANDLER: Record<SupportKind, string> = { hr: 'HR', maintenance: 'Maintenance head', stationery: 'Junior Admin Manager or HR', bags: 'Junior Admin Manager', housekeeping: 'Junior Admin Manager' };

const ids = (rows: { id: number }[]) => rows.map((r) => Number(r.id));
const superAdmins = async () => ids(await query<{ id: number }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.slug = 'super_admin' AND e.status = 'active'"));

const HR_ROLES = ['hr_manager', 'hr', 'hr_executive'];
const HR = "r.slug IN ('hr_manager','hr','hr_executive')";
/** Who does this work: first the people of that store, else the same role elsewhere, else the store's managers. */
async function handlers(kind: SupportKind, locationId: number): Promise<number[]> {
  const who = {
    hr: HR,
    maintenance: "(r.slug = 'floor_maintenance_supervisor' OR dg.title LIKE '%maintenance%' OR (d.name LIKE '%maintenance%' AND EXISTS (SELECT 1 FROM supervisor_assignments sa WHERE sa.employee_id = e.id AND sa.is_active = 1 AND sa.department_id = d.id)))",
    // Either of them accepts and hands over; the first answer counts.
    stationery: `(r.slug = 'junior_admin_manager' OR ${HR})`,
    bags: "r.slug = 'junior_admin_manager'",
    housekeeping: "r.slug = 'junior_admin_manager'",
  }[kind];
  const rows = await query<{ id: number; here: number }>(
    `SELECT e.id, (e.location_id = ? OR EXISTS (SELECT 1 FROM employee_locations el WHERE el.employee_id = e.id AND el.location_id = ?)
        OR EXISTS (SELECT 1 FROM location_hr_assignments lh WHERE lh.employee_id = e.id AND lh.location_id = ?)) AS here
     FROM employees e JOIN roles r ON r.id = e.role_id LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id
     WHERE e.status = 'active' AND e.app_access = 1 AND ${who}`, [locationId, locationId, locationId]);
  const here = ids(rows.filter((r) => Number(r.here)));
  if (here.length > 0) return here;
  if (rows.length > 0) return ids(rows);
  const managers = await storeManagerIds(locationId);
  return managers.length > 0 ? managers : superAdmins();
}

interface Row { id: number; kind: SupportKind; location_id: number; raised_by: number; status: string; subject: string; is_purchase: number; items: unknown }
/** One line of a request; `itemId` when it is in the stationery list of the store. */
export interface ItemLine { name?: string; quantity: number; itemId?: number | null }
interface StoredItem { name: string; quantity: number; itemId?: number }
export interface NewRequest {
  kind: SupportKind; unitId?: number | null; subject?: string | null; details?: string | null; items?: ItemLine[]; urgent?: boolean;
  employeeIds?: number[]; floorId?: number | null; sectionId?: number | null; problem?: Problem | null; photoIds?: number[];
}
const jsonList = <T>(value: unknown): T[] => ((typeof value === 'string' ? JSON.parse(value) : value) ?? []) as T[];
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** The store, department and section a request is asked for: the chosen unit of a head, else the person's own place. */
async function placeOf(user: AuthUser, unitId?: number | null) {
  const unit = unitId ? await ownUnit(user, unitId) : null;
  const locationId = unit?.locationId ?? (user.locationId ? Number(user.locationId) : null);
  if (!locationId) throw ApiError.badRequest('No store is set for you. Ask your administrator.');
  if (unit) return { unit, locationId, departmentId: unit.departmentId, sectionId: unit.sectionId };
  const own = await queryOne<{ department_id: number | null; section_id: number | null }>('SELECT department_id, section_id FROM employees WHERE id = ?', [user.id]);
  return { unit, locationId, departmentId: num(own?.department_id), sectionId: num(own?.section_id) };
}
type Place = Awaited<ReturnType<typeof placeOf>>;

/** The employees an HR request can be about: the head's unit, or whoever this person sees in the store. */
async function peopleOf(user: AuthUser, place: Place) {
  const { unit, locationId } = place;
  const visible = unit ? null : await visibleEmployeeIds(user, 'employees');
  const where = ["e.status = 'active'", 'e.location_id = ?', 'e.id <> ?'];
  const params: unknown[] = [locationId, user.id];
  if (unit) { where.push(unit.scope === 'section' ? 'e.section_id = ?' : 'e.department_id = ?'); params.push(unit.scope === 'section' ? unit.sectionId : unit.departmentId); }
  if (visible) { where.push('e.id IN (?)'); params.push([0, ...visible]); }
  const rows = await query<{ id: number; full_name: string; employee_code: string; title: string | null }>(
    `SELECT e.id, e.full_name, e.employee_code, g.title FROM employees e LEFT JOIN designations g ON g.id = e.designation_id WHERE ${where.join(' AND ')} ORDER BY e.full_name LIMIT 2000`, params);
  return rows.map((r) => ({ id: Number(r.id), name: r.full_name, code: r.employee_code, designation: r.title }));
}

const floorsOf = async (locationId: number) => (await query<{ id: number; name: string }>(
  'SELECT id, name FROM mall_floors WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY sort_order, name', [locationId])).map((f) => ({ id: Number(f.id), name: f.name }));
const sectionsOf = async (locationId: number) => (await query<{ id: number; name: string; floor_id: number | null; department_id: number | null }>(
  `SELECT s.id, s.name, s.floor_id, s.department_id FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
   WHERE s.is_active = 1 AND COALESCE(s.location_id, f.location_id, ?) = ? ORDER BY s.name`, [locationId, locationId]))
  .map((s) => ({ id: Number(s.id), name: s.name, floorId: num(s.floor_id), departmentId: num(s.department_id) }));
const itemsOf = async (kind: ListedKind, locationId: number) => (await query<{ id: number; name: string; quantity: number }>(
  'SELECT id, name, quantity FROM stationery_items WHERE location_id = ? AND kind = ? AND is_active = 1 ORDER BY name', [locationId, kind])).map((i) => ({ id: Number(i.id), name: i.name, quantity: Number(i.quantity) }));

export class SupportRequestService {
  /** What the forms offer: the people, floors, sections, stationery, materials and bag sizes of the place it is asked for. */
  static async form(user: AuthUser, unitId?: number | null) {
    const place = await placeOf(user, unitId);
    const [people, floors, sections, stationery, housekeeping, bags, department] = await Promise.all([
      peopleOf(user, place), floorsOf(place.locationId), sectionsOf(place.locationId), itemsOf('stationery', place.locationId),
      user.housekeeping ? itemsOf('housekeeping', place.locationId) : [], user.packing ? bagSizesOf(place.locationId) : [],
      place.departmentId ? queryOne<{ floor_id: number | null }>('SELECT floor_id FROM departments WHERE id = ?', [place.departmentId]) : null,
    ]);
    const section = sections.find((x) => x.id === place.sectionId);
    const inDepartment = [...new Set(sections.filter((x) => x.departmentId === place.departmentId && x.floorId).map((x) => x.floorId))];
    const floorId = section?.floorId ?? num(department?.floor_id) ?? (inDepartment.length === 1 ? inDepartment[0] : null);
    return {
      people, floors, sections: sections.map(({ departmentId, ...x }) => ({ ...x, own: departmentId !== null && departmentId === place.departmentId })), stationery, housekeeping, bags,
      place: { floorId: floors.some((f) => f.id === floorId) ? floorId : null, sectionId: section?.id ?? null },
      problems: Object.entries(PROBLEMS).map(([value, label]) => ({ value, label })), maxPhotos: MAX_PHOTOS,
    };
  }

  static async create(user: AuthUser, input: NewRequest, ip?: string) {
    const place = await placeOf(user, input.unitId);
    const { locationId } = place;
    const lines = (input.items ?? []).filter((i) => i.itemId || i.name?.trim());
    const base = { details: input.details?.trim() || null, urgent: input.urgent ? 1 : 0, departmentId: place.departmentId, sectionId: place.sectionId };

    if (input.kind === 'bags') {
      if (!user.packing) throw ApiError.forbidden('Only the packing supervisor asks for carry bags.');
      if (lines.length === 0) throw ApiError.badRequest('Write how many bags you need of at least one size.');
      const sizes = await bagSizesOf(locationId);
      const items: StoredItem[] = [];
      for (const line of lines) {
        const written = line.name?.replace(/\s+/g, ' ').trim() ?? '';
        const size = line.itemId ? sizes.find((s) => s.id === line.itemId) : sizes.find((s) => s.name.toLowerCase() === written.toLowerCase());
        if (line.itemId && !size) throw ApiError.badRequest('One of these sizes is no longer in the list. Open the form again.');
        if (written.length > 40) throw ApiError.badRequest('Write the size in a few words.');
        const item = size ? { name: size.name, quantity: line.quantity, itemId: size.id } : { name: written, quantity: line.quantity };
        if (items.some((i) => i.name.toLowerCase() === item.name.toLowerCase())) throw ApiError.badRequest(`${item.name} is there twice.`);
        items.push(item);
      }
      const id = await SupportRequestService.insert(user, locationId, { ...base, kind: 'bags', items, subject: items.map((i) => `${i.quantity} ${i.name}`).join(', ').slice(0, 200) }, ip);
      return { id, ids: [id] };
    }

    if (input.kind === 'stationery' || input.kind === 'housekeeping') {
      const { kind } = input;
      if (kind === 'housekeeping' && !user.housekeeping) throw ApiError.forbidden('Only the housekeeping supervisor asks for housekeeping materials.');
      if (lines.length === 0) throw ApiError.badRequest('Write at least one thing you need.');
      const list = await itemsOf(kind, locationId);
      const [given, toBuy]: [StoredItem[], StoredItem[]] = [[], []];
      for (const line of lines) {
        if (!line.itemId) {
          // Until the store has a list, everything is asked for in words, as before.
          (list.length > 0 ? toBuy : given).push({ name: line.name!.trim(), quantity: line.quantity });
          continue;
        }
        const item = list.find((i) => i.id === line.itemId);
        if (!item) throw ApiError.badRequest('One of these things is no longer in the list. Open the form again.');
        if (given.some((g) => g.itemId === item.id)) throw ApiError.badRequest(`${item.name} is there twice.`);
        if (line.quantity > item.quantity) throw ApiError.badRequest(item.quantity === 0 ? `No ${item.name} are left. Ask to buy them.` : `Only ${item.quantity} of ${item.name} are left. Ask to buy the rest.`);
        given.push({ name: item.name, quantity: line.quantity, itemId: item.id });
      }
      // Two requests, because the one can be handed over today and the other waits for the shop.
      const made: number[] = [];
      for (const [items, purchase] of [[given, false], [toBuy, true]] as const) {
        if (items.length === 0) continue;
        made.push(await SupportRequestService.insert(user, locationId, { ...base, kind, purchase, items, subject: items.map((i) => `${i.quantity} ${i.name}`).join(', ').slice(0, 200) }, ip));
      }
      return { id: made[0], ids: made };
    }

    const subject = input.subject?.trim() ?? '';
    if (subject.length < 3) throw ApiError.badRequest('Write in a few words what you need.');
    if (input.kind === 'hr') {
      const about = [...new Set(input.employeeIds ?? [])];
      if (about.length > 0) {
        const allowed = new Set((await peopleOf(user, place)).map((p) => p.id));
        if (about.some((id) => !allowed.has(id))) throw ApiError.forbidden('You can only choose employees of your own team.');
      }
      const id = await SupportRequestService.insert(user, locationId, { ...base, kind: 'hr', subject, employeeIds: about }, ip);
      return { id, ids: [id] };
    }

    let { sectionId } = base;
    let floorId = input.floorId ?? null;
    if (floorId && !(await floorsOf(locationId)).some((f) => f.id === floorId)) throw ApiError.badRequest('Choose a floor of your store.');
    if (input.sectionId) {
      const section = (await sectionsOf(locationId)).find((x) => x.id === input.sectionId);
      if (!section) throw ApiError.badRequest('Choose a section of your store.');
      if (floorId && section.floorId && section.floorId !== floorId) throw ApiError.badRequest('This section is on another floor.');
      floorId ??= section.floorId;
      sectionId = section.id;
    } else if (floorId) sectionId = null;
    const photoIds = [...new Set(input.photoIds ?? [])];
    if (photoIds.length > MAX_PHOTOS) throw ApiError.badRequest(`Send at most ${MAX_PHOTOS} photos.`);
    if (photoIds.length > 0) {
      const own = await query<{ id: number }>("SELECT id FROM files WHERE id IN (?) AND owner_id = ? AND mime_type LIKE 'image/%' AND scan_status IN ('clean','validated')", [photoIds, user.id]);
      if (own.length !== photoIds.length) throw ApiError.badRequest('One of the photos could not be used. Take it again.');
    }
    const items = lines.map((i) => ({ name: i.name?.trim() ?? '', quantity: i.quantity })).filter((i) => i.name);
    const id = await SupportRequestService.insert(user, locationId, { ...base, kind: 'maintenance', subject, items, sectionId, floorId, problem: input.problem ?? null, photoIds }, ip);
    return { id, ids: [id] };
  }

  private static async insert(user: AuthUser, locationId: number, r: {
    kind: SupportKind; subject: string; details: string | null; urgent: number; departmentId: number | null; sectionId: number | null; items?: StoredItem[];
    floorId?: number | null; problem?: string | null; employeeIds?: number[]; photoIds?: number[]; purchase?: boolean;
  }, ip?: string): Promise<number> {
    const json = (list?: unknown[]) => (list?.length ? JSON.stringify(list) : null);
    const id = Number((await execute(
      `INSERT INTO support_requests (kind, location_id, department_id, section_id, floor_id, problem, subject, details, items, employee_ids, photo_ids, is_purchase, urgent, raised_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.kind, locationId, r.departmentId, r.sectionId, r.floorId ?? null, r.problem ?? null, r.subject, r.details, json(r.items), json(r.employeeIds), json(r.photoIds), r.purchase ? 1 : 0, r.urgent, user.id])).insertId);
    // Something that costs money is told to the managers of the store at once. Housekeeping materials go to the Junior Admin Manager only.
    const to = [...new Set([...(await handlers(r.kind, locationId)), ...(r.purchase && r.kind === 'stationery' ? await storeManagerIds(locationId) : [])])].filter((x) => x !== user.id);
    if (to.length > 0) {
      await NotificationService.notify({
        employeeIds: to, type: 'approval', priority: r.urgent ? 'high' : 'normal', link: '/support-requests', actorId: user.id,
        title: `${labelOf({ kind: r.kind, is_purchase: r.purchase })}${r.urgent ? ', urgent' : ''}`, body: `${user.fullName}: ${r.subject}`,
      });
    }
    await recordAudit({ actorId: user.id, action: 'support_request.created', entityType: 'support_request', entityId: id, after: { kind: r.kind, subject: r.subject, items: r.items, employeeIds: r.employeeIds, purchase: r.purchase }, ip });
    broadcastEvent('support:updated', { id });
    return id;
  }

  private static async mayAnswer(user: AuthUser, r: Pick<Row, 'kind' | 'location_id' | 'raised_by'>, cache = new Map<string, number[]>()): Promise<boolean> {
    if (r.raised_by === user.id) return false;
    if (SEES_ALL.has(user.roleSlug)) return true;
    const key = `${r.kind}:${r.location_id}`;
    if (!cache.has(key)) cache.set(key, [...(await handlers(r.kind, r.location_id)), ...(await storeManagerIds(r.location_id))]);
    return cache.get(key)!.includes(user.id);
  }

  /** What this person asked for, and what they have to answer. */
  static async list(user: AuthUser) {
    const allowed = SEES_ALL.has(user.roleSlug) ? null : await allowedLocationIds(user);
    // A store without its own HR, maintenance head or Junior Admin Manager is served by the one of another store.
    const elsewhere: number[] = [];
    const cache = new Map<string, number[]>();
    if (allowed !== null && getSelectedLocationId() === null) {
      const others = await query<{ kind: SupportKind; location_id: number }>("SELECT DISTINCT kind, location_id FROM support_requests WHERE status IN ('open','in_progress') AND location_id NOT IN (?)", [[0, ...allowed]]);
      for (const o of others) if (await SupportRequestService.mayAnswer(user, { kind: o.kind, location_id: Number(o.location_id), raised_by: 0 }, cache)) elsewhere.push(Number(o.location_id));
    }
    const places = allowed === null ? null : [...allowed, ...elsewhere];
    const inStores = places === null ? '' : places.length ? 'AND (q.raised_by = ? OR q.location_id IN (?))' : 'AND q.raised_by = ?';
    const rows = await query<Record<string, unknown>>(
      `SELECT q.*, e.full_name, e.employee_code, l.name AS store, COALESCE(s.name, d.name) AS unit, f.name AS floor,
              (SELECT x.sent_to FROM request_escalations x WHERE x.kind = 'support' AND x.request_id = q.id ORDER BY x.step DESC LIMIT 1) AS sent_to
       FROM support_requests q JOIN employees e ON e.id = q.raised_by JOIN locations l ON l.id = q.location_id
       LEFT JOIN departments d ON d.id = q.department_id LEFT JOIN mall_sections s ON s.id = q.section_id LEFT JOIN mall_floors f ON f.id = q.floor_id
       WHERE (q.status IN ('open','in_progress') OR q.updated_at > DATE_SUB(NOW(3), INTERVAL 60 DAY)) ${inStores}
       ORDER BY q.status IN ('open','in_progress') DESC, q.urgent DESC, q.created_at DESC LIMIT 300`,
      places === null ? [] : places.length ? [user.id, places] : [user.id]);
    const seen: { row: Record<string, unknown>; canAnswer: boolean }[] = [];
    for (const row of rows) {
      const canAnswer = await SupportRequestService.mayAnswer(user, { kind: row.kind as SupportKind, location_id: Number(row.location_id), raised_by: Number(row.raised_by) }, cache);
      if (canAnswer || Number(row.raised_by) === user.id) seen.push({ row, canAnswer });
    }
    // Who has it first and where it goes when nobody answers, with the names of today.
    const lines = new Map<string, { role: string; names: string }[]>();
    const turn = new Map<string, { role: string; to: number[] }[]>();
    for (const { row } of seen) {
      const key = `${row.kind}:${row.location_id}`;
      if (lines.has(key)) continue;
      const kind = row.kind as SupportKind;
      const steps = [{ role: HANDLER[kind], to: await handlers(kind, Number(row.location_id)) }, { role: 'Store Manager', to: await storeManagerIds(Number(row.location_id)) }, { role: 'Super Admin', to: await superAdmins() }].filter((s) => s.to.length > 0)
        // Without such a person in any store the managers have it from the start.
        .filter((s, i, all) => i > 0 || !all.slice(1).some((o) => o.to.join() === s.to.join()));
      turn.set(key, steps);
      const names = new Map((await query<{ id: number; full_name: string }>('SELECT id, full_name FROM employees WHERE id IN (?)', [[0, ...steps.flatMap((s) => s.to)]])).map((e) => [Number(e.id), e.full_name]));
      lines.set(key, steps.map((s) => ({ role: s.role, names: `${s.to.slice(0, 2).map((id) => names.get(id)).join(', ')}${s.to.length > 2 ? ` and ${s.to.length - 2} more` : ''}` })));
    }
    const updates = seen.length === 0 ? [] : await query<{ request_id: number; status: string; note: string | null; created_at: string; full_name: string }>(
      'SELECT u.request_id, u.status, u.note, u.created_at, e.full_name FROM support_request_updates u JOIN employees e ON e.id = u.employee_id WHERE u.request_id IN (?) ORDER BY u.id', [seen.map((s) => Number(s.row.id))]);
    const aboutIds = [...new Set(seen.flatMap((s) => jsonList<number>(s.row.employee_ids)))];
    const about = new Map(aboutIds.length === 0 ? [] : (await query<{ id: number; full_name: string; employee_code: string }>('SELECT id, full_name, employee_code FROM employees WHERE id IN (?)', [aboutIds]))
      .map((e) => [Number(e.id), { id: Number(e.id), name: e.full_name, code: e.employee_code }]));
    return {
      managesStationery: (await SupportRequestService.listStores(user, 'stationery')).length > 0,
      managesHousekeeping: (await SupportRequestService.listStores(user, 'housekeeping')).length > 0,
      requests: seen.map(({ row: r, canAnswer }) => ({
        id: Number(r.id), kind: r.kind as SupportKind, subject: String(r.subject), details: r.details ? String(r.details) : null,
        items: jsonList<StoredItem>(r.items), purchase: Number(r.is_purchase) === 1,
        people: jsonList<number>(r.employee_ids).flatMap((id) => about.get(Number(id)) ?? []), photoIds: jsonList<number>(r.photo_ids),
        problem: r.problem ? PROBLEMS[r.problem as Problem] ?? null : null, floorName: r.floor ? String(r.floor) : null,
        urgent: Number(r.urgent) === 1, status: String(r.status), storeName: String(r.store), unitName: r.unit ? String(r.unit) : null,
        raisedBy: String(r.full_name), raisedById: Number(r.raised_by), raisedByCode: String(r.employee_code), mine: Number(r.raised_by) === user.id, createdAt: toIso(String(r.created_at)) ?? '', sentTo: r.sent_to ? String(r.sent_to) : null,
        line: lines.get(`${r.kind}:${r.location_id}`) ?? [],
        canAnswer: canAnswer && ['open', 'in_progress'].includes(String(r.status)),
        // Waits for this very person: it came to them first, it was passed on to them, or it costs money of their store.
        myTurn: canAnswer && r.status === 'open' && (turn.get(`${r.kind}:${r.location_id}`) ?? []).some((s, i) =>
          s.to.includes(user.id) && (i === 0 || r.sent_to === s.role || (r.sent_to === 'Super Admin' && s.role === 'Store Manager') || (s.role === 'Store Manager' && Number(r.is_purchase) === 1 && r.kind === 'stationery'))),
        updates: updates.filter((u) => Number(u.request_id) === Number(r.id)).map((u) => ({ status: u.status, note: u.note, by: u.full_name, at: toIso(u.created_at) ?? '' })),
      })),
    };
  }

  static async answer(user: AuthUser, id: number, input: { status: (typeof SUPPORT_ANSWERS)[number] | 'cancelled'; note?: string | null }, ip?: string, onlyOpen = false) {
    const r = await queryOne<Row>('SELECT id, kind, location_id, raised_by, status, subject, is_purchase, items FROM support_requests WHERE id = ?', [id]);
    const row = r && { ...r, location_id: Number(r.location_id), raised_by: Number(r.raised_by) };
    if (!row || !(row.raised_by === user.id || await SupportRequestService.mayAnswer(user, row))) throw ApiError.notFound('Request not found.');
    if ((input.status === 'cancelled') !== (row.raised_by === user.id)) throw ApiError.forbidden(input.status === 'cancelled' ? 'Only the person who asked can take it back.' : 'Someone else must answer your own request.');
    const note = input.note?.trim() || null;
    if (input.status === 'declined' && !note) throw ApiError.badRequest('Say why not, so they know.');
    await transaction(async (conn) => {
      const done = await txExecute(conn, "UPDATE support_requests SET status = ?, handled_by = ?, handled_at = NOW(3) WHERE id = ? AND status IN (?)", [input.status, user.id, id, onlyOpen ? ['open'] : ['open', 'in_progress']]);
      if (done.affectedRows === 0) throw ApiError.conflict(onlyOpen ? 'Somebody else has already answered this request.' : 'This request is already finished.');
      await txExecute(conn, 'INSERT INTO support_request_updates (request_id, status, note, employee_id) VALUES (?, ?, ?, ?)', [id, input.status, note, user.id]);
      // Handed over: that many fewer are left in the store, and that many more bags are at the packing counters.
      if (input.status === 'done' && row.kind === 'bags') await CarryBagService.receive(conn, row.location_id, jsonList<StoredItem>(row.items), user.id);
      if (input.status === 'done' && (row.kind === 'stationery' || row.kind === 'housekeeping')) {
        for (const i of jsonList<StoredItem>(row.items)) if (i.itemId) await txExecute(conn, 'UPDATE stationery_items SET quantity = IF(quantity > ?, quantity - ?, 0), updated_by = ? WHERE id = ?', [i.quantity, i.quantity, user.id, i.itemId]);
      }
    });
    if (row.raised_by !== user.id) {
      const word = { in_progress: isSupply(row.kind) ? 'is accepted' : 'is being worked on', done: row.kind === 'bags' ? 'is handed over' : isSupply(row.kind) ? 'is ready for you' : 'is done', declined: 'was not accepted', cancelled: '' }[input.status];
      await NotificationService.notify({ employeeIds: [row.raised_by], type: 'approval', priority: 'normal', link: '/support-requests', actorId: user.id, title: `${labelOf(row)} ${word}`, body: `${row.subject}${note ? `. ${note}` : ''}` });
    }
    await recordAudit({ actorId: user.id, action: 'support_request.answered', entityType: 'support_request', entityId: id, before: { status: row.status }, after: { status: input.status, note }, ip });
    broadcastEvent('support:updated', { id });
    if (row.kind === 'bags' && input.status === 'done') broadcastEvent('bags:updated', { locationId: row.location_id });
    return { ok: true };
  }

  // ---------------------------------------------------------------- stationery and housekeeping materials of a store
  /** The stores whose list this person keeps: the Junior Admin Manager, the store's managers, and whoever sees everything. */
  private static async listStores(user: AuthUser, kind: ListedKind): Promise<{ id: number; name: string }[]> {
    // HR accepts and hands over, but does not change what the store has.
    if (HR_ROLES.includes(user.roleSlug)) return [];
    const allowed = await allowedLocationIds(user);
    if (allowed !== null && allowed.length === 0) return [];
    const stores = (await query<{ id: number; name: string }>(`SELECT id, name FROM locations WHERE is_active = 1 AND code <> 'ALL'${allowed ? ' AND id IN (?)' : ''} ORDER BY name`, allowed ? [allowed] : []))
      .map((l) => ({ id: Number(l.id), name: l.name }));
    const mine: { id: number; name: string }[] = [];
    for (const l of stores) if (await SupportRequestService.mayAnswer(user, { kind, location_id: l.id, raised_by: 0 })) mine.push(l);
    return mine;
  }

  static async stock(user: AuthUser, kind: ListedKind, locationId?: number | null) {
    const stores = await SupportRequestService.listStores(user, kind);
    if (stores.length === 0) throw ApiError.forbidden('The Junior Admin Manager keeps this list.');
    const store = locationId ? stores.find((l) => l.id === locationId) : stores.find((l) => l.id === Number(user.locationId)) ?? stores[0];
    if (!store) throw ApiError.forbidden('You do not keep the list of this store.');
    return { stores, locationId: store.id, items: await itemsOf(kind, store.id) };
  }

  static async addStock(user: AuthUser, kind: ListedKind, locationId: number, items: { name: string; quantity: number }[], ip?: string) {
    const have = await SupportRequestService.stock(user, kind, locationId);
    const names = new Set(have.items.map((i) => i.name.toLowerCase()));
    const fresh = items.map((i) => ({ name: i.name.replace(/\s+/g, ' ').trim(), quantity: i.quantity }));
    for (const { name } of fresh) {
      if (names.has(name.toLowerCase())) throw ApiError.conflict(`${name} is already in the list. Change its number there.`);
      names.add(name.toLowerCase());
    }
    // Something taken off the list earlier comes back under its name.
    for (const i of fresh) {
      await execute('INSERT INTO stationery_items (location_id, kind, name, quantity, updated_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), quantity = VALUES(quantity), is_active = 1, updated_by = VALUES(updated_by)',
        [locationId, kind, i.name, i.quantity, user.id]);
    }
    await recordAudit({ actorId: user.id, action: `${kind}.added`, entityType: 'location', entityId: locationId, after: { items: fresh }, ip });
    return SupportRequestService.stock(user, kind, locationId);
  }

  static async changeStock(user: AuthUser, id: number, input: { quantity?: number; active?: boolean }, ip?: string) {
    const item = await queryOne<{ location_id: number; kind: ListedKind; name: string; quantity: number }>('SELECT location_id, kind, name, quantity FROM stationery_items WHERE id = ? AND is_active = 1', [id]);
    if (!item) throw ApiError.notFound('This is no longer in the list.');
    const locationId = Number(item.location_id);
    await SupportRequestService.stock(user, item.kind, locationId);
    await execute('UPDATE stationery_items SET quantity = ?, is_active = ?, updated_by = ? WHERE id = ?', [input.quantity ?? item.quantity, input.active === false ? 0 : 1, user.id, id]);
    await recordAudit({ actorId: user.id, action: `${item.kind}.changed`, entityType: 'stationery_item', entityId: id, before: { name: item.name, quantity: Number(item.quantity) }, after: input, ip });
    return SupportRequestService.stock(user, item.kind, locationId);
  }

  /** Used by FileService: a photo of a request is seen by whoever asked and whoever answers. */
  static async mayReadPhoto(user: AuthUser, fileId: number): Promise<boolean> {
    const r = await queryOne<Row>('SELECT id, kind, location_id, raised_by FROM support_requests WHERE photo_ids IS NOT NULL AND JSON_CONTAINS(photo_ids, ?) LIMIT 1', [String(fileId)]);
    return Boolean(r) && (Number(r!.raised_by) === user.id || SupportRequestService.mayAnswer(user, { kind: r!.kind, location_id: Number(r!.location_id), raised_by: Number(r!.raised_by) }));
  }

  /** A request nobody answered for a day goes to the store manager, after another day to the Super Admin. */
  static async escalate(now = new Date()): Promise<number> {
    const open = await query<{ id: number; location_id: number; subject: string; kind: SupportKind; is_purchase: number; raised_by: number; since: string; steps: number }>(
      `SELECT q.id, q.location_id, q.subject, q.kind, q.is_purchase, q.raised_by,
              COALESCE((SELECT MAX(x.created_at) FROM request_escalations x WHERE x.kind = 'support' AND x.request_id = q.id), q.created_at) AS since,
              (SELECT COUNT(*) FROM request_escalations x WHERE x.kind = 'support' AND x.request_id = q.id) AS steps
       FROM support_requests q WHERE q.status = 'open'`);
    let moved = 0;
    for (const r of open) {
      if (now.getTime() - parseUtc(r.since)!.getTime() < 24 * HOUR) continue;
      const managers = (await storeManagerIds(Number(r.location_id))).filter((id) => id !== Number(r.raised_by));
      const rungs = [{ name: 'Store Manager', to: managers }, { name: 'Super Admin', to: await superAdmins() }].filter((x) => x.to.length > 0);
      const next = rungs[Number(r.steps)];
      if (!next) continue;
      const taken = await execute("INSERT IGNORE INTO request_escalations (kind, request_id, step, sent_to, created_at) VALUES ('support', ?, ?, ?, ?)", [r.id, Number(r.steps) + 1, next.name, now.toISOString().slice(0, 23).replace('T', ' ')]);
      if (taken.affectedRows === 0) continue;
      moved += 1;
      await NotificationService.notify({ employeeIds: next.to, type: 'approval', priority: 'high', link: '/support-requests', title: `${labelOf(r)}: nobody answered it`, body: r.subject });
    }
    return moved;
  }
}
