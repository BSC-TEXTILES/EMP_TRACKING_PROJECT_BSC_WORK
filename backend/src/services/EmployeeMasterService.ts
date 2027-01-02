import { today } from '../lib/dates.js';
import ExcelJS from 'exceljs';
import { execute, pool, query, queryOne, transaction, txExecute, txQuery } from '../db/index.js';
import type { PoolConnection } from 'mysql2/promise';
import { recordAudit } from '../lib/audit.js';
import { hashPassword } from '../lib/crypto.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertEmployeeAccess, canViewAll, headUnitEmployeeIds, locationEmployeeClause, visibleEmployeeIds } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';
import { departmentNameKey } from './DepartmentImportService.js';
import { EmployeeService } from './EmployeeService.js';
import { MAX_IMPORT_ROWS, readSpreadsheetTable } from './SectionImportService.js';
import { StoreOrgService } from './StoreOrgService.js';

/**
 * Employee master: the 18 employee fields, completeness ("Unfilled Data"),
 * Excel/CSV import that keeps every employee row, exports and change history.
 *
 * Missing information is always stored as NULL. Nothing is ever filled with a
 * placeholder; the UI shows "Missing" for a NULL value.
 */

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

/** The 18 fields, in display order. COMPLETENESS_FIELDS decide Complete / Incomplete. */
export const EMPLOYEE_FIELDS = [
  { key: 'employeeCode', label: 'Emp ID' },
  { key: 'fullName', label: 'Emp Name' },
  { key: 'joiningDate', label: 'DOJ' },
  { key: 'gender', label: 'Gender' },
  { key: 'dateOfBirth', label: 'DOB' },
  { key: 'email', label: 'Email ID' },
  { key: 'phone', label: 'Phone No' },
  { key: 'bloodGroup', label: 'Blood Group' },
  { key: 'employmentStatus', label: 'Employment Status' },
  { key: 'panNumber', label: 'PAN No' },
  { key: 'uanNumber', label: 'UAN No' },
  { key: 'section', label: 'Section' },
  { key: 'location', label: 'Location' },
  { key: 'division', label: 'Division' },
  { key: 'designation', label: 'Designation' },
  { key: 'floor', label: 'Floor' },
  { key: 'department', label: 'Department' },
  { key: 'shift', label: 'Shift' },
] as const;

export type FieldKey = (typeof EMPLOYEE_FIELDS)[number]['key'];
/** Fields that can be missing (Emp ID and Emp Name are always present on a saved record). */
export const COMPLETENESS_FIELDS: readonly FieldKey[] = ['phone', 'bloodGroup', 'section', 'location', 'division', 'designation', 'floor', 'department', 'shift'];
/** Fields that may be empty without making the record Incomplete. */
const OPTIONAL_FIELDS = ['joiningDate', 'gender', 'dateOfBirth', 'panNumber', 'uanNumber'] as const satisfies readonly FieldKey[];
/** Government ID numbers: shown only to users who can manage employee records. */
const SENSITIVE_FIELDS: readonly FieldKey[] = ['panNumber', 'uanNumber'];
const LABEL: Record<FieldKey, string> = Object.fromEntries(EMPLOYEE_FIELDS.map((f) => [f.key, f.label])) as Record<FieldKey, string>;

/** SQL that is true when the field is missing for employee alias `e`. */
const MISSING_SQL: Record<string, string> = {
  phone: "(e.mobile IS NULL OR e.mobile = '')",
  bloodGroup: "(e.blood_group IS NULL OR e.blood_group = '')",
  section: 'e.section_id IS NULL',
  location: 'e.location_id IS NULL',
  division: "(e.division IS NULL OR e.division = '')",
  designation: 'e.designation_id IS NULL',
  floor: 'e.floor_id IS NULL',
  department: 'e.department_id IS NULL',
  shift: "(e.shift_code IS NULL OR e.shift_code = '')",
  joiningDate: 'e.joining_date IS NULL',
  gender: 'e.gender IS NULL',
  dateOfBirth: 'e.date_of_birth IS NULL',
  panNumber: "(e.pan_number IS NULL OR e.pan_number = '')",
  uanNumber: "(e.uan_number IS NULL OR e.uan_number = '')",
};
const MISSING_COUNT_SQL = `(${COMPLETENESS_FIELDS.map((k) => `(${MISSING_SQL[k]})`).join(' + ')})`;
const ACTIVE_RECORD_SQL = "e.status NOT IN ('deleted', 'rejected')";

const RECORD_SELECT = `
  SELECT e.id, e.employee_code, e.full_name, e.mobile, e.blood_group, e.division, e.shift_code, e.status,
         e.email, e.joining_date, e.gender, e.date_of_birth, e.pan_number, e.uan_number, r.slug AS role_slug,
         e.location_id, l.code AS location_code, l.name AS location_name,
         e.floor_id, f.name AS floor_name, f.code AS floor_code,
         e.section_id, s.name AS section_name,
         e.department_id, dp.name AS department_name,
         e.designation_id, dg.title AS designation_title,
         e.import_hints_json, e.created_at, e.updated_at,
         ${MISSING_COUNT_SQL} AS missing_count
  FROM employees e
  LEFT JOIN locations l ON l.id = e.location_id
  LEFT JOIN mall_floors f ON f.id = e.floor_id
  LEFT JOIN mall_sections s ON s.id = e.section_id
  LEFT JOIN departments dp ON dp.id = e.department_id
  LEFT JOIN designations dg ON dg.id = e.designation_id
  LEFT JOIN roles r ON r.id = e.role_id`;

type Gender = 'male' | 'female' | 'other';

interface RecordRow {
  id: number; employee_code: string; full_name: string; mobile: string | null; blood_group: string | null;
  division: string | null; shift_code: string | null; status: string;
  email: string; joining_date: string | null; gender: Gender | null; date_of_birth: string | null;
  pan_number: string | null; uan_number: string | null; role_slug: string | null;
  location_id: number | null; location_code: string | null; location_name: string | null;
  floor_id: number | null; floor_name: string | null; floor_code: string | null;
  section_id: number | null; section_name: string | null;
  department_id: number | null; department_name: string | null;
  designation_id: number | null; designation_title: string | null;
  import_hints_json: string | null; created_at: string; updated_at: string; missing_count: number;
}

export interface EmployeeRecord {
  id: number;
  employeeCode: string;
  fullName: string;
  joiningDate: string | null;
  gender: Gender | null;
  dateOfBirth: string | null;
  email: string;
  phone: string | null;
  bloodGroup: string | null;
  sectionId: number | null; sectionName: string | null;
  locationId: number | null; locationCode: string | null; locationName: string | null;
  division: string | null;
  designationId: number | null; designationTitle: string | null;
  floorId: number | null; floorName: string | null;
  departmentId: number | null; departmentName: string | null;
  shift: string | null;
  /** Null for users who may not see them (see SENSITIVE_FIELDS). */
  panNumber: string | null;
  uanNumber: string | null;
  status: string;
  missingFields: FieldKey[];
  complete: boolean;
  importHints: Partial<Record<FieldKey, string>>;
  createdAt: string;
  updatedAt: string;
}

function parseHints(raw: string | null): Partial<Record<FieldKey, string>> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function missingOf(r: { mobile: string | null; blood_group: string | null; section_id: number | null; location_id: number | null; division: string | null; designation_id: number | null; floor_id: number | null; department_id: number | null; shift_code: string | null }): FieldKey[] {
  const out: FieldKey[] = [];
  if (!r.mobile) out.push('phone');
  if (!r.blood_group) out.push('bloodGroup');
  if (r.section_id == null) out.push('section');
  if (r.location_id == null) out.push('location');
  if (!r.division) out.push('division');
  if (r.designation_id == null) out.push('designation');
  if (r.floor_id == null) out.push('floor');
  if (r.department_id == null) out.push('department');
  if (!r.shift_code) out.push('shift');
  return out;
}

const isoDate = (v: string | null) => (v ? String(v).slice(0, 10) : null);

/** Optional fields that are still empty on the record. */
function emptyOptionalOf(r: RecordRow): FieldKey[] {
  const value = { joiningDate: r.joining_date, gender: r.gender, dateOfBirth: r.date_of_birth, panNumber: r.pan_number, uanNumber: r.uan_number };
  return OPTIONAL_FIELDS.filter((k) => !value[k]);
}

function toRecord(r: RecordRow, showSensitive: boolean): EmployeeRecord {
  const missingFields = missingOf(r);
  const hints = parseHints(r.import_hints_json);
  // A hint is only useful while the field is still empty.
  const empty = [...missingFields, ...emptyOptionalOf(r)];
  for (const k of Object.keys(hints) as FieldKey[]) {
    if (!empty.includes(k) || (!showSensitive && SENSITIVE_FIELDS.includes(k))) delete hints[k];
  }
  return {
    id: Number(r.id),
    employeeCode: r.employee_code,
    fullName: r.full_name,
    joiningDate: isoDate(r.joining_date),
    gender: r.gender || null,
    dateOfBirth: isoDate(r.date_of_birth),
    email: r.email,
    phone: r.mobile || null,
    bloodGroup: r.blood_group || null,
    sectionId: r.section_id == null ? null : Number(r.section_id), sectionName: r.section_name,
    locationId: r.location_id == null ? null : Number(r.location_id), locationCode: r.location_code, locationName: r.location_name,
    division: r.division || null,
    designationId: r.designation_id == null ? null : Number(r.designation_id), designationTitle: r.designation_title,
    floorId: r.floor_id == null ? null : Number(r.floor_id), floorName: r.floor_name,
    departmentId: r.department_id == null ? null : Number(r.department_id), departmentName: r.department_name,
    shift: r.shift_code || null,
    panNumber: showSensitive ? r.pan_number || null : null,
    uanNumber: showSensitive ? r.uan_number || null : null,
    status: r.status,
    missingFields,
    complete: missingFields.length === 0,
    importHints: hints,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

// ------------------------------------------------------------- normalizers

/** 10-digit Indian mobile from any common format, or null when it is not one. */
export function normalizePhone(raw: unknown): string | null {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^\d{10}$/.test(d) ? d : null;
}

/** "A+", "a +ve", "AB Positive", "O neg" → canonical group, or null when unrecognised. */
export function normalizeBloodGroup(raw: unknown): string | null {
  const s = String(raw ?? '').toUpperCase().replace(/\s+/g, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/^(.+[+-])VE$/, '$1');
  const m = /^(AB|A|B|O)(\+|-|POS|NEG|POSITIVE|NEGATIVE)$/.exec(s);
  if (!m) return null;
  const sign = m[2] === '+' || m[2].startsWith('POS') ? '+' : '-';
  return `${m[1]}${sign}`;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * YYYY-MM-DD from an Excel date cell or serial, or from text written day first
 * (31-12-2024, 31/12/24, 31 Dec 2024). Null when it is not a real calendar date;
 * month-first text such as 12/31/2024 is refused rather than guessed.
 */
export function normalizeDate(raw: unknown): string | null {
  const s = String(raw ?? '').trim().replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*([AP]M)?Z?$/i, '');
  let y = 0, mo = 0, d = 0;
  let m: RegExpExecArray | null;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86_400_000).toISOString().slice(0, 10);
  }
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(s))) [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[-/. ]*([a-z]{3,9})[-/., ]*(\d{4}|\d{2})$/i.exec(s))) {
    [d, mo, y] = [Number(m[1]), MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, Number(m[3])];
  } else return null;
  // Two-digit years are the most recent matching year (98 → 1998, 21 → 2021).
  if (y < 100) y += y > new Date().getUTCFullYear() % 100 ? 1900 : 2000;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

const isFuture = (date: string) => date > today();

export function normalizeGender(raw: unknown): Gender | null {
  const s = lc(raw).replace(/\.$/, '');
  if (['m', 'male', 'man', 'gents'].includes(s)) return 'male';
  if (['f', 'female', 'woman', 'ladies'].includes(s)) return 'female';
  return ['o', 'other', 'others', 'transgender'].includes(s) ? 'other' : null;
}

/** PAN: five letters, four digits, one letter. */
export function normalizePan(raw: unknown): string | null {
  const s = String(raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z]{5}\d{4}[A-Z]$/.test(s) ? s : null;
}

/** UAN: 12 digits. */
export function normalizeUan(raw: unknown): string | null {
  const s = String(raw ?? '').replace(/[\s-]/g, '');
  return /^\d{12}$/.test(s) ? s : null;
}

const EMPLOYED_WORDS = new Set(['active', 'working', 'employed', 'current', 'present', 'confirmed', 'permanent', 'probation', 'probationary', 'on probation', 'trainee', 'on roll', 'on rolls', 'notice period', 'on notice', 'serving notice']);
const LEFT_WORDS = new Set(['inactive', 'in active', 'in-active', 'not active', 'not working', 'resigned', 'left', 'relieved', 'terminated', 'exited', 'exit', 'absconded', 'absconding', 'retired', 'suspended', 'deceased', 'expired', 'ex employee', 'ex-employee']);

/** Employment Status text → account status, or null when the wording is not known. */
export function normalizeEmploymentStatus(raw: unknown): 'active' | 'inactive' | null {
  const s = lc(raw);
  if (EMPLOYED_WORDS.has(s)) return 'active';
  return LEFT_WORDS.has(s) ? 'inactive' : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The part before @ of the login e-mail generated for an employee without one. */
const generatedLocal = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '') || 'employee';
const isGeneratedEmail = (email: string, code: string) =>
  new RegExp(`^${generatedLocal(code)}(\\.\\d+)?@bsctextiles\\.in$`).test(email.toLowerCase());

const clean = (raw: unknown, max: number) => {
  const v = String(raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
};
const lc = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const EMPTY_WORDS = new Set(['', '-', '--', 'na', 'n/a', 'nil', 'none', 'null', 'missing', 'not provided', '0']);
const isBlank = (v: unknown) => EMPTY_WORDS.has(lc(v));

const FLOOR_ALIAS: Record<string, string> = {
  '0f': 'gf', gf: 'gf', 'ground floor': 'gf', ground: 'gf', g: 'gf',
  '1f': '1f', ff: '1f', 'first floor': '1f', first: '1f',
  '2f': '2f', sf: '2f', 'second floor': '2f', second: '2f',
  '3f': '3f', tf: '3f', 'third floor': '3f', third: '3f',
};

// --------------------------------------------------------------- permissions

function canManage(user: AuthUser): boolean {
  const p = user.permissions ?? [];
  return user.roleSlug === 'super_admin' || p.includes('*') || p.includes('employees.manage');
}
function canView(user: AuthUser): boolean {
  const p = user.permissions ?? [];
  return canManage(user) || p.includes('employees.view.all') || p.includes('employees.view.team') || p.includes('employees.view.own');
}
function assertManage(user: AuthUser) {
  if (!canManage(user)) throw ApiError.forbidden('Only HR and authorized administrators can change employee records.');
}

/** Creating floors, sections, departments or designations needs the structure permission, not only HR's. */
function canCreateMasters(user: AuthUser): boolean {
  const p = user.permissions ?? [];
  return user.roleSlug === 'super_admin' || p.includes('*') || p.includes('org.manage');
}

/** A free code such as SHI-HOME-FURNISHING (then -2, -3 …), at most `max` characters. */
async function freeCode(table: 'departments' | 'mall_sections' | 'mall_floors' | 'designations', base: string, max: number, locationId?: number): Promise<string> {
  const stem = base.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'NEW';
  for (let i = 1; ; i += 1) {
    const tag = i === 1 ? '' : `-${i}`;
    const code = `${stem.slice(0, max - tag.length).replace(/-+$/, '')}${tag}`;
    const taken = await queryOne<{ id: number }>(`SELECT id FROM ${table} WHERE code = ?${locationId ? ' AND location_id = ?' : ''}`, locationId ? [code, locationId] : [code]);
    if (!taken) return code;
  }
}

async function createMaster(user: AuthUser, it: { field: MatchField; name: string; code?: string | null; locationId?: number | null; floorId?: number | null }, ip?: string): Promise<number> {
  const store = it.locationId ? await queryOne<{ code: string }>('SELECT code FROM locations WHERE id = ? AND is_active = 1', [it.locationId]) : null;
  if (it.locationId && !store) throw ApiError.badRequest('Choose an active location.');
  const locationId = Number(it.locationId);
  switch (it.field) {
    case 'location':
      if (!it.code?.trim()) throw ApiError.badRequest('Enter a short code for the new location, e.g. BEL.');
      return Number(await EmployeeService.createLocation(user, { name: it.name, code: it.code }));
    case 'floor':
      return Number((await StoreOrgService.createFloor(user, { locationId, name: it.name, code: it.code?.trim() || await freeCode('mall_floors', it.name, 24, locationId), sortOrder: 99 }, ip)).id);
    case 'section':
      if (!it.floorId) throw ApiError.badRequest('Choose the floor of the new section.');
      return Number((await StoreOrgService.createSection(user, { locationId, floorId: it.floorId, name: it.name, code: it.code?.trim() || await freeCode('mall_sections', `${store!.code}-${it.name}`, 24) }, ip)).id);
    case 'department':
      return Number((await StoreOrgService.createDepartment(user, { locationId, name: it.name, code: it.code?.trim() || await freeCode('departments', `${store!.code}-${it.name}`, 24) }, ip)).id);
    case 'designation':
      return Number(await EmployeeService.createDesignation(user, { title: it.name, code: it.code?.trim() || await freeCode('designations', `GEN-${it.name}`, 32) }));
  }
}

/** WHERE fragment limiting employees (alias e) to what the user may see. */
async function scopeClause(user: AuthUser): Promise<{ clause: string; params: unknown[] }> {
  if (!canView(user)) throw ApiError.forbidden('You do not have permission to view employee records.');
  if (canViewAll(user, 'employees')) return locationEmployeeClause(user, 'e.id');
  // A section or department head sees the active people of that unit.
  if ((user.permissions ?? []).includes('employees.view.team')) {
    const unit = await headUnitEmployeeIds(user);
    if (unit !== null) return { clause: `e.id IN (${unit.map(() => '?').join(',')})`, params: unit };
  }
  // Managers (team view) assigned to particular stores, floors or sections see the
  // employees there. Without such an assignment they keep their reporting tree only.
  if ((user.permissions ?? []).includes('employees.view.team') && (await allowedLocationIds(user)) !== null) {
    return locationEmployeeClause(user, 'e.id');
  }
  const ids = await visibleEmployeeIds(user, 'employees');
  if (ids === null) return { clause: '1 = 1', params: [] };
  if (ids.length === 0) return { clause: '1 = 0', params: [] };
  return { clause: `e.id IN (${ids.map(() => '?').join(',')})`, params: ids };
}

// ------------------------------------------------------------------ filters

export interface RecordFilters {
  search?: string;
  bloodGroup?: string;
  division?: string;
  shift?: string;
  locationId?: string;
  floorId?: string;
  sectionId?: string;
  departmentId?: string;
  designationId?: string;
  completeness?: 'complete' | 'incomplete';
  missingField?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

const SORTS: Record<string, string> = {
  employeeCode: 'e.employee_code', fullName: 'e.full_name', phone: 'e.mobile', bloodGroup: 'e.blood_group',
  section: 's.name', location: 'l.code', division: 'e.division', designation: 'dg.title', floor: 'f.name',
  department: 'dp.name', shift: 'e.shift_code', joiningDate: 'e.joining_date', gender: 'e.gender', dateOfBirth: 'e.date_of_birth',
  email: 'e.email', employmentStatus: 'e.status', updatedAt: 'e.updated_at',
};
SORTS.missing = MISSING_COUNT_SQL;
/** Emp IDs in counting order (2, 10, 100), whether or not they have a letter prefix. */
const CODE_ORDER = (dir: string) =>
  `REGEXP_REPLACE(e.employee_code, '[0-9].*$', '') ${dir}, CAST(COALESCE(REGEXP_SUBSTR(e.employee_code, '[0-9]+'), '0') AS DECIMAL(30,0)) ${dir}, e.employee_code ${dir}`;

function buildWhere(filters: RecordFilters, scope: { clause: string; params: unknown[] }) {
  const where: string[] = [ACTIVE_RECORD_SQL, scope.clause];
  const params: unknown[] = [...scope.params];
  const s = filters.search?.trim();
  if (s) {
    const like = `%${s.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    where.push('(e.employee_code LIKE ? OR e.full_name LIKE ? OR e.mobile LIKE ?)');
    params.push(like, like, like);
  }
  const text = (value: string | undefined, column: string, missingKey: string) => {
    if (!value) return;
    if (value === 'missing') where.push(MISSING_SQL[missingKey]);
    else { where.push(`${column} = ?`); params.push(value); }
  };
  text(filters.bloodGroup, 'e.blood_group', 'bloodGroup');
  text(filters.division, 'e.division', 'division');
  text(filters.shift, 'e.shift_code', 'shift');
  const id = (value: string | undefined, column: string, missingKey: string) => {
    if (!value) return;
    if (value === 'missing') { where.push(MISSING_SQL[missingKey]); return; }
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) throw ApiError.badRequest(`Invalid filter value "${value}".`);
    where.push(`${column} = ?`);
    params.push(n);
  };
  id(filters.locationId, 'e.location_id', 'location');
  id(filters.floorId, 'e.floor_id', 'floor');
  id(filters.sectionId, 'e.section_id', 'section');
  id(filters.departmentId, 'e.department_id', 'department');
  id(filters.designationId, 'e.designation_id', 'designation');
  if (filters.completeness === 'complete') where.push(`${MISSING_COUNT_SQL} = 0`);
  if (filters.completeness === 'incomplete') where.push(`${MISSING_COUNT_SQL} > 0`);
  if (filters.missingField) {
    const sql = MISSING_SQL[filters.missingField];
    if (!sql) throw ApiError.badRequest('Unknown field.');
    where.push(sql);
  }
  return { sql: where.join(' AND '), params };
}

// ------------------------------------------------------------------ masters

interface Masters {
  locations: { id: number; code: string; name: string; is_active: number }[];
  floors: { id: number; location_id: number | null; code: string; name: string; is_active: number }[];
  sections: { id: number; location_id: number | null; floor_id: number | null; code: string; name: string; is_active: number }[];
  departments: { id: number; location_id: number | null; code: string; name: string; is_active: number }[];
  designations: { id: number; code: string | null; title: string; is_active: number }[];
}

async function loadMasters(): Promise<Masters> {
  const [locations, floors, sections, departments, designations] = await Promise.all([
    query<Masters['locations'][number]>('SELECT id, code, name, is_active FROM locations'),
    query<Masters['floors'][number]>('SELECT id, location_id, code, name, is_active FROM mall_floors'),
    query<Masters['sections'][number]>('SELECT id, location_id, floor_id, code, name, is_active FROM mall_sections'),
    query<Masters['departments'][number]>('SELECT id, location_id, code, name, is_active FROM departments'),
    query<Masters['designations'][number]>('SELECT id, code, title, is_active FROM designations'),
  ]);
  return { locations, floors, sections, departments, designations };
}

const byActive = <T extends { is_active: number }>(list: T[]) => [...list].sort((a, b) => Number(b.is_active) - Number(a.is_active));

function findLocation(m: Masters, raw: string) {
  const list = byActive(m.locations);
  // The same city is written both ways.
  const city = (v: string) => v.replace('davangere', 'davanagere');
  const named = (k: string) => (k ? list.find((l) => lc(l.code) === k || city(lc(l.name)) === city(k)) : undefined);
  // "Shivamogga (S1)" is Shivamogga: HR exports add their own store number in brackets.
  return named(lc(raw)) ?? named(lc(raw.replace(/\s*[([][^)\]]*[)\]]\s*$/, '')));
}
function findFloor(m: Masters, locationId: number | null, raw: string) {
  const k = lc(raw);
  const alias = FLOOR_ALIAS[k];
  const match = (f: Masters['floors'][number]) => lc(f.code) === k || lc(f.name) === k || (alias !== undefined && (FLOOR_ALIAS[lc(f.code)] === alias || FLOOR_ALIAS[lc(f.name)] === alias));
  const pool = byActive(m.floors).filter((f) => f.location_id === null || (locationId !== null && Number(f.location_id) === locationId));
  return pool.find((f) => locationId !== null && Number(f.location_id) === locationId && match(f)) ?? pool.find(match);
}
function findSection(m: Masters, locationId: number | null, floorId: number | null, raw: string) {
  const k = lc(raw);
  const named = byActive(m.sections).filter((s) => lc(s.name) === k || lc(s.code) === k)
    .filter((s) => s.location_id === null || (locationId !== null && Number(s.location_id) === locationId));
  if (floorId !== null) return named.find((s) => Number(s.floor_id) === floorId) ?? named.find((s) => s.floor_id === null);
  return named.find((s) => locationId !== null && Number(s.location_id) === locationId) ?? named[0];
}
function findDepartment(m: Masters, locationId: number | null, raw: string) {
  const k = departmentNameKey(raw);
  const named = byActive(m.departments).filter((d) => departmentNameKey(d.name) === k || lc(d.code) === lc(raw))
    .filter((d) => d.location_id === null || (locationId !== null && Number(d.location_id) === locationId));
  return named.find((d) => locationId !== null && Number(d.location_id) === locationId) ?? named[0];
}
function findDesignation(m: Masters, raw: string) {
  const k = lc(raw);
  return byActive(m.designations).find((d) => lc(d.title) === k || (d.code && lc(d.code) === k));
}

// ---------------------------------------------------- values not in the masters

/** The fields whose value must be one of the store's own records. */
export const MATCH_FIELDS = ['location', 'floor', 'section', 'department', 'designation'] as const;
export type MatchField = (typeof MATCH_FIELDS)[number];
/** Field, then the key of an unmatched value, then the id the user chose for it. */
export type ValueMatches = Partial<Record<MatchField, Record<string, number>>>;

export interface UnmatchedValue {
  field: MatchField;
  key: string;
  value: string;
  locationId: number | null;
  /** For a section: the floor of the rows, when known. */
  floorId: number | null;
  rows: number;
  /** The id the user chose, or null while the value is not used. */
  chosenId: number | null;
  /** One record that contains every word of the value, offered but never applied by itself. */
  suggestedId: number | null;
}

/** Floors, sections and departments differ per store, so the store is part of the key. */
function matchKey(field: MatchField, value: string, locationId: number | null, floorId: number | null): string {
  if (field === 'location' || field === 'designation') return lc(value);
  return field === 'section' ? `${locationId ?? 0}|${floorId ?? 0}|${lc(value)}` : `${locationId ?? 0}|${lc(value)}`;
}

/** Active records that may be used for a field in this store and floor. */
function candidates(m: Masters, field: MatchField, locationId: number | null, floorId: number | null): { id: number; name: string }[] {
  const here = (x: { location_id: number | null; is_active: number }) => Number(x.is_active) === 1 && (x.location_id === null || Number(x.location_id) === locationId);
  const pick = <T extends { id: number }>(list: T[], name: (x: T) => string) => list.map((x) => ({ id: Number(x.id), name: name(x) }));
  switch (field) {
    case 'location': return pick(m.locations.filter((l) => Number(l.is_active)), (l) => l.name);
    case 'floor': return pick(m.floors.filter(here), (f) => f.name);
    case 'section': return pick(m.sections.filter((s) => here(s) && (floorId === null || s.floor_id === null || Number(s.floor_id) === floorId)), (s) => s.name);
    case 'department': return pick(m.departments.filter(here), (d) => d.name);
    case 'designation': return pick(m.designations.filter((d) => Number(d.is_active)), (d) => d.title);
  }
}

const words = (v: string) => lc(v).split(/[^a-z0-9]+/).filter(Boolean);
function suggestionFor(list: { id: number; name: string }[], value: string): number | null {
  const wanted = words(value);
  if (wanted.length === 0) return null;
  const hits = list.filter((c) => { const have = new Set(words(c.name)); return wanted.every((w) => have.has(w)); });
  return hits.length === 1 ? hits[0].id : null;
}

// ------------------------------------------------------------- import types

export interface ImportRowInput {
  rowNumber?: number;
  employeeCode?: string | null;
  fullName?: string | null;
  joiningDate?: string | null;
  gender?: string | null;
  dateOfBirth?: string | null;
  email?: string | null;
  phone?: string | null;
  bloodGroup?: string | null;
  employmentStatus?: string | null;
  panNumber?: string | null;
  uanNumber?: string | null;
  section?: string | null;
  location?: string | null;
  division?: string | null;
  designation?: string | null;
  floor?: string | null;
  department?: string | null;
  shift?: string | null;
}

export type ImportMode = 'skip' | 'fill';
export interface ImportInput {
  rows: ImportRowInput[];
  defaultLocationId?: number | null;
  mode?: ImportMode;
  /** What the user chose for values that are not in the masters. */
  matches?: ValueMatches;
  /** Bring back employees that were removed earlier, with the details in the file. */
  restoreRemoved?: boolean;
}
export type RowStatus = 'restore' | 'restored' | 'new' | 'update' | 'exists' | 'duplicate' | 'error' | 'created' | 'updated';

interface Resolved {
  phone: string | null; bloodGroup: string | null; division: string | null; shift: string | null;
  joiningDate: string | null; gender: Gender | null; dateOfBirth: string | null; panNumber: string | null; uanNumber: string | null;
  locationId: number | null; floorId: number | null; sectionId: number | null; departmentId: number | null; designationId: number | null;
}

export interface ImportPreviewRow {
  rowNumber: number;
  employeeCode: string;
  fullName: string;
  values: Record<FieldKey, string>;
  resolved: Resolved;
  /** Usable e-mail from the file; null keeps the current one, or generates one for a new employee. */
  email: string | null;
  /** Account status for a new employee. */
  accountStatus: 'active' | 'inactive';
  status: RowStatus;
  complete: boolean;
  missingFields: FieldKey[];
  fillFields: FieldKey[];
  warnings: string[];
  reason: string | null;
  hints: Partial<Record<FieldKey, string>>;
  employeeId: number | null;
  /** The Emp ID belongs to an employee who was removed. */
  removed: boolean;
}

export interface ImportSummary {
  totalRows: number;
  newRecords: number;
  newComplete: number;
  newIncomplete: number;
  updates: number;
  restores: number;
  /** Rows left out because the employee was removed earlier. */
  removedSkipped: number;
  alreadyExisting: number;
  duplicatesInFile: number;
  errors: number;
  readyToImport: number;
  withWarnings: number;
}

const HEADER_ALIASES: Record<FieldKey, string[]> = {
  employeeCode: ['empid', 'employeeid', 'empcode', 'employeecode', 'empno', 'employeeno', 'employeenumber', 'staffid', 'staffcode', 'eid', 'id', 'code'],
  fullName: ['empname', 'employeename', 'name', 'fullname', 'staffname', 'employeefullname'],
  joiningDate: ['doj', 'dateofjoining', 'joiningdate', 'dateofjoin', 'joindate', 'joinedon'],
  gender: ['gender', 'sex'],
  dateOfBirth: ['dob', 'dateofbirth', 'birthdate'],
  email: ['emailid', 'email', 'emailaddress', 'mailid', 'mail'],
  phone: ['phoneno', 'phone', 'phonenumber', 'mobile', 'mobileno', 'mobilenumber', 'contact', 'contactno', 'contactnumber', 'cell', 'cellno'],
  bloodGroup: ['bloodgroup', 'blood', 'bloodgrp', 'bg', 'bloodtype'],
  employmentStatus: ['employmentstatus', 'employeestatus', 'empstatus', 'workingstatus', 'status'],
  panNumber: ['panno', 'pan', 'pannumber', 'pancard', 'pancardno', 'pancardnumber'],
  uanNumber: ['uanno', 'uan', 'uannumber'],
  section: ['section', 'sectionname', 'sec', 'counter'],
  location: ['location', 'store', 'branch', 'locationcode', 'storecode', 'storename', 'loc'],
  division: ['division', 'div', 'divisionname'],
  designation: ['designation', 'desig', 'designationname', 'jobtitle', 'post', 'title'],
  floor: ['floor', 'floorname', 'floorno', 'floorcode'],
  department: ['department', 'dept', 'departmentname', 'deptname'],
  shift: ['shift', 'shiftcode', 'shifttiming', 'shifttime', 'shiftname'],
};
const normHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

function summarize(rows: ImportPreviewRow[]): ImportSummary {
  const n = (st: RowStatus[]) => rows.filter((r) => st.includes(r.status)).length;
  const newRows = rows.filter((r) => r.status === 'new' || r.status === 'created');
  return {
    totalRows: rows.length,
    newRecords: newRows.length,
    newComplete: newRows.filter((r) => r.complete).length,
    newIncomplete: newRows.filter((r) => !r.complete).length,
    updates: n(['update', 'updated']),
    restores: n(['restore', 'restored']),
    removedSkipped: rows.filter((r) => r.removed && r.status === 'error').length,
    alreadyExisting: n(['exists']),
    duplicatesInFile: n(['duplicate']),
    errors: n(['error']),
    readyToImport: n(['new', 'update', 'restore']),
    withWarnings: rows.filter((r) => r.warnings.length > 0).length,
  };
}

const genderLabel = (g: Gender | null) => (g ? g[0].toUpperCase() + g.slice(1) : null);
const statusLabel = (s: string) => s[0].toUpperCase() + s.slice(1).replace(/_/g, ' ');

/** Display value of a field for history entries and reports. */
function displayOf(m: Masters, key: FieldKey, v: Resolved & { employeeCode?: string; fullName?: string; email?: string | null; status?: string | null }): string | null {
  switch (key) {
    case 'employeeCode': return v.employeeCode ?? null;
    case 'fullName': return v.fullName ?? null;
    case 'joiningDate': return v.joiningDate;
    case 'gender': return genderLabel(v.gender);
    case 'dateOfBirth': return v.dateOfBirth;
    case 'email': return v.email ?? null;
    case 'employmentStatus': return v.status ? statusLabel(v.status) : null;
    case 'panNumber': return v.panNumber;
    case 'uanNumber': return v.uanNumber;
    case 'phone': return v.phone;
    case 'bloodGroup': return v.bloodGroup;
    case 'division': return v.division;
    case 'shift': return v.shift;
    case 'location': { const l = m.locations.find((x) => Number(x.id) === v.locationId); return l ? l.code : null; }
    case 'floor': { const f = m.floors.find((x) => Number(x.id) === v.floorId); return f ? f.name : null; }
    case 'section': { const s = m.sections.find((x) => Number(x.id) === v.sectionId); return s ? s.name : null; }
    case 'department': { const d = m.departments.find((x) => Number(x.id) === v.departmentId); return d ? d.name : null; }
    case 'designation': { const d = m.designations.find((x) => Number(x.id) === v.designationId); return d ? d.title : null; }
  }
}

const COLUMN_OF: Record<Exclude<FieldKey, 'employeeCode' | 'fullName' | 'email' | 'employmentStatus'>, keyof Resolved> = {
  joiningDate: 'joiningDate', gender: 'gender', dateOfBirth: 'dateOfBirth', panNumber: 'panNumber', uanNumber: 'uanNumber',
  phone: 'phone', bloodGroup: 'bloodGroup', division: 'division', shift: 'shift', location: 'locationId',
  floor: 'floorId', section: 'sectionId', department: 'departmentId', designation: 'designationId',
};
const DB_COLUMN: Record<keyof Resolved, string> = {
  joiningDate: 'joining_date', gender: 'gender', dateOfBirth: 'date_of_birth', panNumber: 'pan_number', uanNumber: 'uan_number',
  phone: 'mobile', bloodGroup: 'blood_group', division: 'division', shift: 'shift_code', locationId: 'location_id',
  floorId: 'floor_id', sectionId: 'section_id', departmentId: 'department_id', designationId: 'designation_id',
};

/** Values for the audit log, without government ID numbers. */
function auditable<T extends Resolved>(v: T) {
  const { panNumber: _pan, uanNumber: _uan, ...rest } = v;
  return rest;
}

// ------------------------------------------------------------------ service

export class EmployeeMasterService {
  static fields() {
    return { fields: EMPLOYEE_FIELDS, completenessFields: COMPLETENESS_FIELDS, bloodGroups: BLOOD_GROUPS };
  }

  /** Dropdown values: masters the user can pick from plus divisions and shifts already in use. */
  static async options(user: AuthUser) {
    await ensureEmployeeMasterSchema();
    const scope = await scopeClause(user);
    const allowed = await allowedLocationIds(user);
    const locFilter = allowed === null ? '' : allowed.length ? `AND id IN (${allowed.join(',')})` : 'AND 1 = 0';
    const [locations, floors, sections, departments, designations, divisions, shifts] = await Promise.all([
      query<{ id: number; code: string; name: string }>(`SELECT id, code, name FROM locations WHERE is_active = 1 ${locFilter} ORDER BY code`),
      query<{ id: number; location_id: number | null; code: string; name: string }>('SELECT id, location_id, code, name FROM mall_floors WHERE is_active = 1 ORDER BY sort_order, name'),
      query<{ id: number; location_id: number | null; floor_id: number | null; name: string }>('SELECT id, location_id, floor_id, name FROM mall_sections WHERE is_active = 1 ORDER BY name'),
      query<{ id: number; location_id: number | null; name: string }>('SELECT id, location_id, name FROM departments WHERE is_active = 1 ORDER BY name'),
      query<{ id: number; title: string }>('SELECT id, title FROM designations WHERE is_active = 1 ORDER BY title'),
      query<{ v: string }>(`SELECT DISTINCT e.division AS v FROM employees e WHERE e.division IS NOT NULL AND e.division <> '' AND ${ACTIVE_RECORD_SQL} AND ${scope.clause} ORDER BY v`, scope.params),
      query<{ v: string }>(`SELECT DISTINCT e.shift_code AS v FROM employees e WHERE e.shift_code IS NOT NULL AND e.shift_code <> '' AND ${ACTIVE_RECORD_SQL} AND ${scope.clause} ORDER BY v`, scope.params),
    ]);
    const n = (v: number | null) => (v == null ? null : Number(v));
    return {
      bloodGroups: BLOOD_GROUPS,
      locations: locations.map((l) => ({ id: Number(l.id), code: l.code, name: l.name })),
      floors: floors.map((f) => ({ id: Number(f.id), locationId: n(f.location_id), code: f.code, name: f.name })),
      sections: sections.map((s) => ({ id: Number(s.id), locationId: n(s.location_id), floorId: n(s.floor_id), name: s.name })),
      departments: departments.map((d) => ({ id: Number(d.id), locationId: n(d.location_id), name: d.name })),
      designations: designations.map((d) => ({ id: Number(d.id), title: d.title })),
      divisions: divisions.map((d) => d.v),
      shifts: [...new Set(['MEN2', 'FEM2', ...shifts.map((s) => s.v)])].sort(),
      canManage: canManage(user),
    };
  }

  static async list(user: AuthUser, filters: RecordFilters) {
    await ensureEmployeeMasterSchema();
    const scope = await scopeClause(user);
    const { sql, params } = buildWhere(filters, scope);
    const pageSize = Math.min(Math.max(Number(filters.pageSize) || 25, 1), 200);
    const page = Math.max(Number(filters.page) || 1, 1);
    const sortCol = SORTS[filters.sortBy ?? ''] ?? 'e.employee_code';
    const dir = filters.sortDir === 'desc' ? 'DESC' : 'ASC';
    // Same name, department and so on: by Emp ID, so pages never repeat or skip a person.
    const order = sortCol === 'e.employee_code' ? CODE_ORDER(dir) : `${sortCol} IS NULL, ${sortCol} ${dir}, ${CODE_ORDER('ASC')}`;
    const [countRow] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM employees e LEFT JOIN locations l ON l.id = e.location_id WHERE ${sql}`, params);
    const rows = await query<RecordRow>(
      `${RECORD_SELECT} WHERE ${sql} ORDER BY ${order}, e.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    );
    return { items: rows.map((r) => toRecord(r, canManage(user))), total: Number(countRow?.n ?? 0), page, pageSize };
  }

  static async summary(user: AuthUser) {
    await ensureEmployeeMasterSchema();
    const scope = await scopeClause(user);
    const base = `FROM employees e WHERE ${ACTIVE_RECORD_SQL} AND ${scope.clause}`;
    const [totals] = await query<Record<string, number>>(
      `SELECT COUNT(*) AS total,
              SUM(${MISSING_COUNT_SQL} = 0) AS complete,
              SUM(${MISSING_COUNT_SQL} > 0) AS incomplete,
              COALESCE(SUM(${MISSING_COUNT_SQL}), 0) AS missing_values,
              ${COMPLETENESS_FIELDS.map((k) => `SUM(${MISSING_SQL[k]}) AS m_${k}`).join(', ')}
       ${base}`,
      scope.params,
    );
    const group = (idCol: string, join: string, label: string) =>
      query<{ id: number | null; label: string | null; total: number; incomplete: number }>(
        `SELECT ${idCol} AS id, ${label} AS label, COUNT(*) AS total, SUM(${MISSING_COUNT_SQL} > 0) AS incomplete
         FROM employees e ${join} WHERE ${ACTIVE_RECORD_SQL} AND ${scope.clause}
         GROUP BY ${idCol}, ${label} ORDER BY total DESC, label`,
        scope.params,
      );
    const [byLocation, bySection, byDepartment] = await Promise.all([
      group('e.location_id', 'LEFT JOIN locations x ON x.id = e.location_id', 'x.code'),
      group('e.section_id', 'LEFT JOIN mall_sections x ON x.id = e.section_id', 'x.name'),
      group('e.department_id', 'LEFT JOIN departments x ON x.id = e.department_id', 'x.name'),
    ]);
    const shape = (list: { id: number | null; label: string | null; total: number; incomplete: number }[]) =>
      list.map((g) => ({ id: g.id == null ? null : Number(g.id), label: g.label, total: Number(g.total), incomplete: Number(g.incomplete ?? 0) }));
    return {
      total: Number(totals?.total ?? 0),
      complete: Number(totals?.complete ?? 0),
      incomplete: Number(totals?.incomplete ?? 0),
      missingValues: Number(totals?.missing_values ?? 0),
      missingByField: Object.fromEntries(COMPLETENESS_FIELDS.map((k) => [k, Number(totals?.[`m_${k}`] ?? 0)])),
      byLocation: shape(byLocation),
      bySection: shape(bySection),
      byDepartment: shape(byDepartment),
    };
  }

  static async detail(user: AuthUser, id: number) {
    await ensureEmployeeMasterSchema();
    const scope = await scopeClause(user);
    const row = await queryOne<RecordRow>(`${RECORD_SELECT} WHERE e.id = ? AND ${ACTIVE_RECORD_SQL} AND ${scope.clause}`, [id, ...scope.params]);
    if (!row) throw ApiError.notFound('Employee not found, or outside your permitted locations.');
    const history = await query<{ id: number; field_key: string; old_value: string | null; new_value: string | null; source: string; created_at: string; changed_by_name: string | null }>(
      `SELECT h.id, h.field_key, h.old_value, h.new_value, h.source, h.created_at, c.full_name AS changed_by_name
       FROM employee_profile_history h LEFT JOIN employees c ON c.id = h.changed_by
       WHERE h.employee_id = ? ORDER BY h.created_at DESC, h.id DESC LIMIT 200`,
      [id],
    );
    return {
      record: toRecord(row, canManage(user)),
      history: history.filter((h) => canManage(user) || !SENSITIVE_FIELDS.includes(h.field_key as FieldKey)).map((h) => ({
        id: Number(h.id), field: h.field_key, fieldLabel: LABEL[h.field_key as FieldKey] ?? h.field_key,
        oldValue: h.old_value, newValue: h.new_value, source: h.source, changedAt: String(h.created_at), changedByName: h.changed_by_name,
      })),
    };
  }

  /** Validates the field values against the masters and the user's locations. */
  private static async validateValues(
    user: AuthUser,
    m: Masters,
    v: Resolved,
    selfId: number | null,
  ) {
    if (v.phone !== null) {
      const dup = await queryOne<{ employee_code: string }>(
        `SELECT employee_code FROM employees e WHERE (e.mobile = ? OR RIGHT(REGEXP_REPLACE(e.mobile, '[^0-9]', ''), 10) = ?) AND e.id <> ? AND ${ACTIVE_RECORD_SQL} LIMIT 1`,
        [v.phone, v.phone, selfId ?? 0],
      );
      if (dup) throw ApiError.conflict(`Phone number ${v.phone} is already used by employee ${dup.employee_code}.`);
    }
    if (v.bloodGroup !== null && !(BLOOD_GROUPS as readonly string[]).includes(v.bloodGroup)) throw ApiError.badRequest('Choose a valid blood group.');
    if (v.dateOfBirth !== null && isFuture(v.dateOfBirth)) throw ApiError.badRequest('DOB cannot be in the future.');
    if (v.dateOfBirth !== null && v.joiningDate !== null && v.dateOfBirth >= v.joiningDate) throw ApiError.badRequest('DOB must be before DOJ.');
    if (v.locationId !== null) {
      const l = m.locations.find((x) => Number(x.id) === v.locationId);
      if (!l || !Number(l.is_active)) throw ApiError.badRequest('Choose an active location.');
      const allowed = await allowedLocationIds(user);
      if (allowed !== null && !allowed.includes(v.locationId)) throw ApiError.forbidden(`You cannot manage employees of ${l.code}.`);
    } else {
      const allowed = await allowedLocationIds(user);
      if (allowed !== null) throw ApiError.badRequest('Choose a location you manage.');
    }
    if (v.floorId !== null) {
      const f = m.floors.find((x) => Number(x.id) === v.floorId);
      if (!f) throw ApiError.badRequest('Choose a valid floor.');
      if (f.location_id !== null && Number(f.location_id) !== v.locationId) throw ApiError.badRequest(`Floor ${f.name} does not belong to the selected location.`);
    }
    if (v.sectionId !== null) {
      const s = m.sections.find((x) => Number(x.id) === v.sectionId);
      if (!s) throw ApiError.badRequest('Choose a valid section.');
      if (s.location_id !== null && Number(s.location_id) !== v.locationId) throw ApiError.badRequest(`Section ${s.name} does not belong to the selected location.`);
      if (v.floorId !== null && s.floor_id !== null && Number(s.floor_id) !== v.floorId) throw ApiError.badRequest(`Section ${s.name} is on a different floor.`);
    }
    if (v.departmentId !== null) {
      const d = m.departments.find((x) => Number(x.id) === v.departmentId);
      if (!d) throw ApiError.badRequest('Choose a valid department.');
      if (d.location_id !== null && Number(d.location_id) !== v.locationId) throw ApiError.badRequest(`Department ${d.name} does not belong to the selected location.`);
    }
    if (v.designationId !== null && !m.designations.some((x) => Number(x.id) === v.designationId)) throw ApiError.badRequest('Choose a valid designation.');
  }

  private static async writeHistory(conn: PoolConnection, employeeId: number, changes: { field: FieldKey; oldValue: string | null; newValue: string | null }[], source: string, actorId: number) {
    for (const c of changes) {
      await txExecute(
        conn,
        'INSERT INTO employee_profile_history (employee_id, field_key, old_value, new_value, source, changed_by) VALUES (?, ?, ?, ?, ?, ?)',
        [employeeId, c.field, c.oldValue?.slice(0, 255) ?? null, c.newValue?.slice(0, 255) ?? null, source, actorId],
      );
    }
  }

  static async create(
    user: AuthUser,
    input: { employeeCode: string; fullName: string; email?: string | null } & Partial<Record<keyof Resolved, unknown>>,
    ip?: string,
  ) {
    assertManage(user);
    await ensureEmployeeMasterSchema();
    const code = String(input.employeeCode ?? '').trim().toUpperCase();
    const name = clean(input.fullName, 160);
    if (!/^[A-Z0-9][A-Z0-9_\-/]{0,23}$/.test(code)) throw ApiError.badRequest('Emp ID may use letters, numbers, "-", "_" and "/" (at most 24 characters).');
    if (!name || name.length < 2) throw ApiError.badRequest('Emp Name is required.');
    const m = await loadMasters();
    const v = EmployeeMasterService.coerce(input, null);
    await EmployeeMasterService.validateValues(user, m, v, null);

    const exists = await queryOne<{ id: number }>('SELECT id FROM employees WHERE employee_code = ?', [code]);
    if (exists) throw ApiError.conflict(`Emp ID ${code} already exists.`);

    const email = await EmployeeMasterService.loginEmail(code, input.email ?? null);
    const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee' LIMIT 1");
    if (!role) throw ApiError.badRequest('The "employee" role is missing. Create it under Roles first.');
    const pwd = await hashPassword(DEFAULT_PASSWORD);

    const id = await transaction(async (conn) => {
      const res = await txExecute(
        conn,
        `INSERT INTO employees (employee_code, full_name, email, mobile, password_hash, role_id, blood_group, division, shift_code,
           location_id, floor_id, section_id, department_id, designation_id, joining_date, gender, date_of_birth, pan_number, uan_number,
           status, must_change_password, app_access)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, 0)`,
        [code, name, email, v.phone, pwd, role.id, v.bloodGroup, v.division, v.shift, v.locationId, v.floorId, v.sectionId, v.departmentId, v.designationId,
          v.joiningDate, v.gender, v.dateOfBirth, v.panNumber, v.uanNumber],
      );
      const newId = Number(res.insertId);
      const changes = EMPLOYEE_FIELDS.map((f) => ({ field: f.key, oldValue: null, newValue: displayOf(m, f.key, { ...v, employeeCode: code, fullName: name, email, status: 'active' }) }))
        .filter((c) => c.newValue !== null);
      await EmployeeMasterService.writeHistory(conn, newId, changes, 'created', user.id);
      return newId;
    });
    await recordAudit({ actorId: user.id, action: 'employee_master.created', entityType: 'employee', entityId: id, after: { employeeCode: code, fullName: name, ...auditable(v) }, ip });
    broadcastEvent('employees:updated', { id });
    return (await EmployeeMasterService.detail(user, id)).record;
  }

  static async update(user: AuthUser, id: number, input: Partial<Record<'employeeCode' | 'fullName' | keyof Resolved, unknown>>, ip?: string) {
    assertManage(user);
    await assertEmployeeAccess(user, id);
    return EmployeeMasterService.save(user, id, input, ip);
  }

  /** A head's team is the people of their unit, whoever those report to. Emp ID, store and department are not the head's to change. */
  static async updateByHead(user: AuthUser, id: number, input: Partial<Record<string, unknown>>, ip?: string) {
    const own = ['fullName', 'phone', 'joiningDate', 'gender', 'dateOfBirth', 'bloodGroup', 'panNumber', 'uanNumber', 'designationId', 'sectionId', 'floorId'];
    if (!((await headUnitEmployeeIds(user)) ?? []).includes(id)) throw ApiError.forbidden('You can only do this for an employee of your own team.');
    return EmployeeMasterService.save(user, id, Object.fromEntries(Object.entries(input).filter(([k]) => own.includes(k))), ip);
  }

  private static async save(user: AuthUser, id: number, input: Partial<Record<'employeeCode' | 'fullName' | keyof Resolved, unknown>>, ip?: string) {
    await ensureEmployeeMasterSchema();
    const scope = await scopeClause(user);
    const current = await queryOne<RecordRow>(`${RECORD_SELECT} WHERE e.id = ? AND ${ACTIVE_RECORD_SQL} AND ${scope.clause}`, [id, ...scope.params]);
    if (!current) throw ApiError.notFound('Employee not found, or outside your permitted locations.');

    const m = await loadMasters();
    const before: Resolved & { employeeCode: string; fullName: string } = {
      employeeCode: current.employee_code, fullName: current.full_name,
      phone: current.mobile || null, bloodGroup: current.blood_group || null, division: current.division || null, shift: current.shift_code || null,
      locationId: current.location_id == null ? null : Number(current.location_id), floorId: current.floor_id == null ? null : Number(current.floor_id),
      sectionId: current.section_id == null ? null : Number(current.section_id), departmentId: current.department_id == null ? null : Number(current.department_id),
      designationId: current.designation_id == null ? null : Number(current.designation_id),
      joiningDate: isoDate(current.joining_date), gender: current.gender || null, dateOfBirth: isoDate(current.date_of_birth),
      panNumber: current.pan_number || null, uanNumber: current.uan_number || null,
    };
    // Only the fields sent are changed; everything else is kept as it is.
    const next = { ...before, ...EmployeeMasterService.coerce(input, before) };
    if (input.employeeCode !== undefined) {
      next.employeeCode = String(input.employeeCode ?? '').trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9_\-/]{0,23}$/.test(next.employeeCode)) throw ApiError.badRequest('Emp ID may use letters, numbers, "-", "_" and "/" (at most 24 characters).');
      const dup = await queryOne<{ id: number }>('SELECT id FROM employees WHERE employee_code = ? AND id <> ?', [next.employeeCode, id]);
      if (dup) throw ApiError.conflict(`Emp ID ${next.employeeCode} already exists.`);
    }
    if (input.fullName !== undefined) {
      const name = clean(input.fullName, 160);
      if (!name || name.length < 2) throw ApiError.badRequest('Emp Name is required.');
      next.fullName = name;
    }
    await EmployeeMasterService.validateValues(user, m, next, id);

    const changes = EMPLOYEE_FIELDS
      .map((f) => ({ field: f.key, oldValue: displayOf(m, f.key, before), newValue: displayOf(m, f.key, next) }))
      .filter((c) => c.oldValue !== c.newValue);
    if (changes.length === 0) return (await EmployeeMasterService.detail(user, id)).record;

    await transaction(async (conn) => {
      await txQuery(conn, 'SELECT id FROM employees WHERE id = ? FOR UPDATE', [id]);
      await txExecute(
        conn,
        `UPDATE employees SET employee_code = ?, full_name = ?, mobile = ?, blood_group = ?, division = ?, shift_code = ?,
           location_id = ?, floor_id = ?, section_id = ?, department_id = ?, designation_id = ?,
           joining_date = ?, gender = ?, date_of_birth = ?, pan_number = ?, uan_number = ?
         WHERE id = ?`,
        [next.employeeCode, next.fullName, next.phone, next.bloodGroup, next.division, next.shift,
          next.locationId, next.floorId, next.sectionId, next.departmentId, next.designationId,
          next.joiningDate, next.gender, next.dateOfBirth, next.panNumber, next.uanNumber, id],
      );
      await EmployeeMasterService.writeHistory(conn, id, changes, 'manual', user.id);
    });
    await recordAudit({ actorId: user.id, action: 'employee_master.updated', entityType: 'employee', entityId: id, before: auditable(before), after: auditable(next), ip });
    broadcastEvent('employees:updated', { id });
    return (await EmployeeMasterService.detail(user, id)).record;
  }

  /** Request body → typed values. Keys that are absent keep `base`'s value. */
  private static coerce(input: Partial<Record<string, unknown>>, base: Resolved | null): Resolved {
    const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;
    const idOf = (k: keyof Resolved) => {
      if (!has(k)) return base ? (base[k] as number | null) : null;
      const raw = input[k];
      if (raw === null || raw === '') return null;
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) throw ApiError.badRequest(`Invalid ${k}.`);
      return n;
    };
    let phone = base?.phone ?? null;
    if (has('phone')) {
      if (input.phone === null || String(input.phone).trim() === '') phone = null;
      else {
        phone = normalizePhone(input.phone);
        if (!phone) throw ApiError.badRequest('Phone No must be a valid 10-digit mobile number.');
      }
    }
    let bloodGroup = base?.bloodGroup ?? null;
    if (has('bloodGroup')) {
      if (input.bloodGroup === null || String(input.bloodGroup).trim() === '') bloodGroup = null;
      else {
        bloodGroup = normalizeBloodGroup(input.bloodGroup);
        if (!bloodGroup) throw ApiError.badRequest('Choose a valid blood group.');
      }
    }
    const parsed = <T>(k: keyof Resolved, parse: (raw: unknown) => T | null, message: string): T | null => {
      if (!has(k)) return (base?.[k] ?? null) as T | null;
      if (input[k] === null || String(input[k]).trim() === '') return null;
      const v = parse(input[k]);
      if (v === null) throw ApiError.badRequest(message);
      return v;
    };
    return {
      phone,
      bloodGroup,
      joiningDate: parsed('joiningDate', normalizeDate, 'DOJ must be a valid date.'),
      gender: parsed('gender', normalizeGender, 'Choose a valid gender.'),
      dateOfBirth: parsed('dateOfBirth', normalizeDate, 'DOB must be a valid date.'),
      panNumber: parsed('panNumber', normalizePan, 'PAN No must be 5 letters, 4 digits and 1 letter, e.g. ABCDE1234F.'),
      uanNumber: parsed('uanNumber', normalizeUan, 'UAN No must be 12 digits.'),
      division: has('division') ? clean(input.division, 80) : base?.division ?? null,
      shift: has('shift') ? (clean(input.shift, 24)?.toUpperCase() ?? null) : base?.shift ?? null,
      locationId: idOf('locationId'),
      floorId: idOf('floorId'),
      sectionId: idOf('sectionId'),
      departmentId: idOf('departmentId'),
      designationId: idOf('designationId'),
    };
  }

  /** The login e-mail: the one given, else `<empid>@bsctextiles.in` (made unique). */
  private static async loginEmail(code: string, given: string | null) {
    const email = String(given ?? '').trim().toLowerCase();
    if (email) {
      if (!EMAIL_RE.test(email)) throw ApiError.badRequest('Enter a valid e-mail address.');
      const dup = await queryOne<{ id: number }>('SELECT id FROM employees WHERE email = ?', [email]);
      if (dup) throw ApiError.conflict(`E-mail ${email} is already used by another employee.`);
      return email;
    }
    const local = generatedLocal(code);
    for (let i = 0; i < 100; i += 1) {
      const candidate = `${local}${i ? `.${i}` : ''}@bsctextiles.in`;
      if (!(await queryOne<{ id: number }>('SELECT id FROM employees WHERE email = ?', [candidate]))) return candidate;
    }
    throw ApiError.conflict('Could not create a login e-mail for this employee. Enter one.');
  }

  // -------------------------------------------------------------- import

  static async parseFile(user: AuthUser, buffer: Buffer, fileName: string) {
    assertManage(user);
    const table = await readSpreadsheetTable(buffer);
    // The header row is the first of the top 10 rows that names at least two known columns.
    let headerIdx = -1;
    for (let i = 0; i < Math.min(table.length, 10); i += 1) {
      const cells = table[i].map(normHeader);
      const hits = (Object.keys(HEADER_ALIASES) as FieldKey[]).filter((k) => HEADER_ALIASES[k].some((a) => cells.includes(a))).length;
      if (hits >= 2) { headerIdx = i; break; }
    }
    const width = Math.max(...table.map((r) => r.length));
    const col = (i: number) => `Column ${String.fromCharCode(65 + (i % 26))}`;
    const headerCells = headerIdx >= 0 ? table[headerIdx].map(normHeader) : [];
    const used = new Set<number>();
    const mapping = {} as Record<FieldKey, number>;
    for (const f of EMPLOYEE_FIELDS) {
      let idx = -1;
      for (const a of HEADER_ALIASES[f.key]) {
        const at = headerCells.findIndex((c, i) => c === a && !used.has(i));
        if (at >= 0) { idx = at; break; }
      }
      if (idx >= 0) used.add(idx);
      mapping[f.key] = idx;
    }
    if (headerIdx < 0) EMPLOYEE_FIELDS.forEach((f, i) => { mapping[f.key] = i < width ? i : -1; });
    const headers = Array.from({ length: width }, (_, i) => (headerIdx >= 0 ? table[headerIdx][i] || col(i) : col(i)));
    const start = headerIdx >= 0 ? headerIdx + 1 : 0;
    const rows = table.slice(start).map((r, i) => ({ rowNumber: start + i + 1, cells: Array.from({ length: width }, (_, c) => r[c] ?? '') }));
    if (rows.length === 0) throw ApiError.badRequest('The file has a header row but no employee rows.');
    return { fileName, hasHeader: headerIdx >= 0, headerRow: headerIdx + 1, headers, rows, rowCount: rows.length, mapping };
  }

  static async preview(user: AuthUser, input: ImportInput) {
    assertManage(user);
    await ensureEmployeeMasterSchema();
    const found = new Map<string, UnmatchedValue>();
    const rows = await EmployeeMasterService.classify(user, await loadMasters(), input, undefined, found);
    const order = (f: MatchField) => MATCH_FIELDS.indexOf(f);
    const unmatched = [...found.values()].sort((a, b) => order(a.field) - order(b.field) || b.rows - a.rows || a.value.localeCompare(b.value));
    return { rows, summary: summarize(rows), unmatched, canCreate: canCreateMasters(user) };
  }

  /**
   * Creates floors, sections, departments, designations or a store from values of the file.
   * Each item goes through the normal create function, so its checks and audit apply.
   */
  static async createImportValues(
    user: AuthUser,
    items: { field: MatchField; key: string; name: string; code?: string | null; locationId?: number | null; floorId?: number | null }[],
    ip?: string,
  ) {
    assertManage(user);
    if (!canCreateMasters(user)) throw ApiError.forbidden('Only an administrator of the store structure can create new records. Choose an existing one instead.');
    const created: { field: MatchField; key: string; id: number; name: string }[] = [];
    const failed: { field: MatchField; key: string; name: string; reason: string }[] = [];
    for (const it of items) {
      const name = clean(it.name, 120) ?? '';
      try {
        if (name.length < 2) throw ApiError.badRequest('Enter a name of at least 2 letters.');
        if (['floor', 'section', 'department'].includes(it.field) && !it.locationId) throw ApiError.badRequest('Match the location of these rows first.');
        created.push({ field: it.field, key: it.key, name, id: await createMaster(user, { ...it, name }, ip) });
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        failed.push({ field: it.field, key: it.key, name, reason: err.message });
      }
    }
    return { created, failed };
  }

  private static async classify(user: AuthUser, m: Masters, input: ImportInput, conn?: PoolConnection, unmatched?: Map<string, UnmatchedValue>) {
    if (input.rows.length > MAX_IMPORT_ROWS) throw ApiError.badRequest(`At most ${MAX_IMPORT_ROWS} employees can be imported at once.`);
    const mode: ImportMode = input.mode === 'fill' ? 'fill' : 'skip';
    const allowed = await allowedLocationIds(user);
    const defaultLoc = input.defaultLocationId ? m.locations.find((l) => Number(l.id) === Number(input.defaultLocationId)) : undefined;
    if (input.defaultLocationId && (!defaultLoc || !Number(defaultLoc.is_active))) throw ApiError.badRequest('The default location is not active.');
    if (defaultLoc && allowed !== null && !allowed.includes(Number(defaultLoc.id))) throw ApiError.forbidden(`You cannot import employees into ${defaultLoc.code}.`);

    const q = <T>(sql: string, params: unknown[]) => (conn ? txQuery<T>(conn, sql, params) : query<T>(sql, params));
    const codes = [...new Set(input.rows.map((r) => String(r.employeeCode ?? '').trim().toUpperCase()).filter(Boolean))];
    const existing = new Map<string, RecordRow>();
    for (let i = 0; i < codes.length; i += 500) {
      const chunk = codes.slice(i, i + 500);
      const found = await q<RecordRow>(`${RECORD_SELECT} WHERE e.employee_code IN (${chunk.map(() => '?').join(',')})`, chunk);
      for (const f of found) existing.set(f.employee_code.toUpperCase(), f);
    }
    const phones = [...new Set(input.rows.map((r) => normalizePhone(r.phone)).filter((p): p is string => !!p))];
    const phoneOwner = new Map<string, string>();
    for (let i = 0; i < phones.length; i += 500) {
      const chunk = phones.slice(i, i + 500);
      const found = await q<{ employee_code: string; p: string }>(
        `SELECT employee_code, RIGHT(REGEXP_REPLACE(mobile, '[^0-9]', ''), 10) AS p FROM employees e
         WHERE ${ACTIVE_RECORD_SQL} AND RIGHT(REGEXP_REPLACE(mobile, '[^0-9]', ''), 10) IN (${chunk.map(() => '?').join(',')})`,
        chunk,
      );
      for (const f of found) phoneOwner.set(f.p, f.employee_code.toUpperCase());
    }

    const fileEmails = [...new Set(input.rows.map((r) => String(r.email ?? '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];
    const emailOwner = new Map<string, string>();
    for (let i = 0; i < fileEmails.length; i += 500) {
      const chunk = fileEmails.slice(i, i + 500);
      const found = await q<{ employee_code: string; email: string }>(`SELECT employee_code, email FROM employees WHERE email IN (${chunk.map(() => '?').join(',')})`, chunk);
      for (const f of found) emailOwner.set(f.email.toLowerCase(), f.employee_code.toUpperCase());
    }

    /**
     * The id for a value: the user's choice, else the record with that name. When there is
     * no such record the value is listed so the user can choose or create one.
     */
    const match = (field: MatchField, value: string, locationId: number | null, floorId: number | null, find: () => { id: number } | undefined): number | null => {
      const key = matchKey(field, value, locationId, floorId);
      const chosen = input.matches?.[field]?.[key];
      const list = chosen !== undefined || unmatched ? candidates(m, field, locationId, floorId) : [];
      const chosenId = chosen !== undefined && list.some((c) => c.id === Number(chosen)) ? Number(chosen) : null;
      const hit = chosenId === null ? find() : undefined;
      if (hit) return Number(hit.id);
      if (unmatched) {
        const id = `${field}:${key}`;
        const entry = unmatched.get(id);
        if (entry) entry.rows += 1;
        else unmatched.set(id, { field, key, value, locationId, floorId, rows: 1, chosenId, suggestedId: suggestionFor(list, value) });
      }
      return chosenId;
    };

    const seenEmails = new Map<string, number>();
    const seenCodes = new Map<string, number>();
    const seenPhones = new Map<string, number>();
    const out: ImportPreviewRow[] = [];

    input.rows.forEach((raw, i) => {
      const rowNumber = Number(raw.rowNumber) > 0 ? Number(raw.rowNumber) : i + 1;
      const values = Object.fromEntries(EMPLOYEE_FIELDS.map((f) => [f.key, String(raw[f.key] ?? '').replace(/\s+/g, ' ').trim()])) as Record<FieldKey, string>;
      if (EMPLOYEE_FIELDS.every((f) => values[f.key] === '')) return; // fully blank line
      const code = values.employeeCode.toUpperCase();
      const name = clean(values.fullName, 160) ?? '';
      const row: ImportPreviewRow = {
        rowNumber, employeeCode: code, fullName: name, values,
        resolved: { phone: null, bloodGroup: null, division: null, shift: null, locationId: null, floorId: null, sectionId: null, departmentId: null, designationId: null,
          joiningDate: null, gender: null, dateOfBirth: null, panNumber: null, uanNumber: null },
        email: null, accountStatus: 'active',
        status: 'new', complete: false, missingFields: [], fillFields: [], warnings: [], reason: null, hints: {}, employeeId: null, removed: false,
      };
      out.push(row);
      const fail = (reason: string) => { row.status = 'error'; row.reason = reason; };

      if (!code) return fail('Emp ID is missing. Add the Emp ID in the file so the employee can be saved and matched later.');
      if (!/^[A-Z0-9][A-Z0-9_\-/]{0,23}$/.test(code)) return fail(`Emp ID "${values.employeeCode}" may use only letters, numbers, "-", "_" and "/" (at most 24 characters).`);
      if (!name || name.length < 2) return fail('Emp Name is missing. Add the name in the file.');
      const firstRow = seenCodes.get(code);
      if (firstRow !== undefined) { row.status = 'duplicate'; row.reason = `Same Emp ID as row ${firstRow}; this row was skipped.`; return; }
      seenCodes.set(code, rowNumber);

      // ---- resolve the other fields (unknown values stay NULL, with a warning)
      const r = row.resolved;
      if (!isBlank(values.phone)) {
        const p = normalizePhone(values.phone);
        if (!p) { row.warnings.push(`Phone "${values.phone}" is not a valid 10-digit number, so it was left empty.`); row.hints.phone = values.phone; }
        else if (seenPhones.has(p)) { row.warnings.push(`Phone ${p} is also in row ${seenPhones.get(p)}, so it was left empty here.`); row.hints.phone = values.phone; }
        else if (phoneOwner.has(p) && phoneOwner.get(p) !== code) { row.warnings.push(`Phone ${p} already belongs to employee ${phoneOwner.get(p)}, so it was left empty.`); row.hints.phone = values.phone; }
        else { r.phone = p; seenPhones.set(p, rowNumber); }
      }
      if (!isBlank(values.bloodGroup)) {
        r.bloodGroup = normalizeBloodGroup(values.bloodGroup);
        if (!r.bloodGroup) { row.warnings.push(`Blood group "${values.bloodGroup}" was not recognised, so it was left empty.`); row.hints.bloodGroup = values.bloodGroup; }
      }
      const read = <T>(k: FieldKey, parse: (raw: string) => T | null, rule: string): T | null => {
        if (isBlank(values[k])) return null;
        const v = parse(values[k]);
        if (v === null) { row.warnings.push(`${LABEL[k]} "${values[k]}" is not ${rule}, so it was left empty.`); row.hints[k] = values[k]; }
        return v;
      };
      r.joiningDate = read('joiningDate', normalizeDate, 'a valid date (use DD-MM-YYYY)');
      r.dateOfBirth = read('dateOfBirth', normalizeDate, 'a valid date (use DD-MM-YYYY)');
      r.gender = read('gender', normalizeGender, 'Male, Female or Other');
      r.panNumber = read('panNumber', normalizePan, 'a valid PAN (5 letters, 4 digits, 1 letter)');
      r.uanNumber = read('uanNumber', normalizeUan, 'a 12-digit UAN');
      const ex = existing.get(code);
      const joined = r.joiningDate ?? isoDate(ex?.joining_date ?? null);
      if (r.dateOfBirth && (isFuture(r.dateOfBirth) || (joined && r.dateOfBirth >= joined))) {
        row.warnings.push(`DOB "${values.dateOfBirth}" is ${isFuture(r.dateOfBirth) ? 'in the future' : 'not before the DOJ'}, so it was left empty.`);
        row.hints.dateOfBirth = values.dateOfBirth;
        r.dateOfBirth = null;
      }
      if (!isBlank(values.email)) {
        const e = values.email.toLowerCase();
        const instead = ex ? 'the current e-mail was kept' : 'a login e-mail is created from the Emp ID';
        const problem = !EMAIL_RE.test(e) || e.length > 190 ? 'is not a valid e-mail address'
          : seenEmails.has(e) ? `is also in row ${seenEmails.get(e)}`
            : emailOwner.has(e) && emailOwner.get(e) !== code ? `already belongs to employee ${emailOwner.get(e)}` : null;
        if (problem) { row.warnings.push(`Email "${values.email}" ${problem}, so ${instead}.`); row.hints.email = values.email; }
        else { row.email = e; seenEmails.set(e, rowNumber); }
      }
      // "Complete" / "Incomplete" is the record status column of our own older exports.
      const statusGiven = !isBlank(values.employmentStatus) && !['complete', 'incomplete'].includes(lc(values.employmentStatus));
      const fileStatus = statusGiven ? normalizeEmploymentStatus(values.employmentStatus) : null;
      // It decides whether the new employee can sign in, so unknown wording is never guessed.
      if (statusGiven && !fileStatus && !ex) return fail(`Employment Status "${values.employmentStatus}" was not recognised. Use Active or Inactive.`);
      row.accountStatus = fileStatus ?? 'active';

      if (!isBlank(values.division)) r.division = clean(values.division, 80);
      if (!isBlank(values.shift)) r.shift = clean(values.shift, 24)?.toUpperCase() ?? null;

      if (!isBlank(values.location)) {
        r.locationId = match('location', values.location, null, null, () => findLocation(m, values.location));
        if (r.locationId === null) { row.warnings.push(`Location "${values.location}" was not found.`); row.hints.location = values.location; }
      }
      if (r.locationId === null && defaultLoc && isBlank(values.location)) r.locationId = Number(defaultLoc.id);
      if (r.locationId !== null && allowed !== null && !allowed.includes(r.locationId)) {
        const l = m.locations.find((x) => Number(x.id) === r.locationId)!;
        return fail(`You cannot import employees into ${l.code}.`);
      }
      if (r.locationId === null && allowed !== null) return fail('Location is missing or unknown. Choose a default location you manage for rows without one.');

      if (!isBlank(values.floor)) {
        r.floorId = match('floor', values.floor, r.locationId, null, () => findFloor(m, r.locationId, values.floor));
        if (r.floorId === null) { row.warnings.push(`Floor "${values.floor}" was not found${r.locationId ? ' in this location' : ''}.`); row.hints.floor = values.floor; }
      }
      if (!isBlank(values.section)) {
        r.sectionId = match('section', values.section, r.locationId, r.floorId, () => findSection(m, r.locationId, r.floorId, values.section));
        const s = m.sections.find((x) => Number(x.id) === r.sectionId);
        if (s) {
          // The section's own floor fills an empty Floor (it is the floor the section is on).
          if (r.floorId === null && s.floor_id !== null && !row.hints.floor) r.floorId = Number(s.floor_id);
        } else { row.warnings.push(`Section "${values.section}" was not found${r.locationId ? ' in this location' : ''}.`); row.hints.section = values.section; }
      }
      if (!isBlank(values.department)) {
        r.departmentId = match('department', values.department, r.locationId, null, () => findDepartment(m, r.locationId, values.department));
        if (r.departmentId === null) { row.warnings.push(`Department "${values.department}" was not found.`); row.hints.department = values.department; }
      }
      if (!isBlank(values.designation)) {
        r.designationId = match('designation', values.designation, null, null, () => findDesignation(m, values.designation));
        if (r.designationId === null) { row.warnings.push(`Designation "${values.designation}" was not found.`); row.hints.designation = values.designation; }
      }

      if (ex) {
        row.employeeId = Number(ex.id);
        if (ex.location_id !== null && allowed !== null && !allowed.includes(Number(ex.location_id))) return fail(`Emp ID ${code} belongs to an employee of another location.`);
        if (ex.status === 'rejected') return fail(`Emp ID ${code} belongs to a rejected registration. Use a different Emp ID.`);
        if (ex.status === 'deleted') {
          row.removed = true;
          if (!input.restoreRemoved) return fail(`Emp ID ${code} belongs to an employee who was removed earlier. Choose "Bring back removed employees" to add them again.`);
          if (statusGiven && !fileStatus) return fail(`Employment Status "${values.employmentStatus}" was not recognised. Use Active or Inactive.`);
          // The old floor, section and department belong to the old store.
          const moved = r.locationId !== null && r.locationId !== Number(ex.location_id ?? 0);
          r.bloodGroup ??= ex.blood_group; r.division ??= ex.division; r.shift ??= ex.shift_code;
          r.joiningDate ??= isoDate(ex.joining_date); r.gender ??= ex.gender; r.dateOfBirth ??= isoDate(ex.date_of_birth);
          r.panNumber ??= ex.pan_number; r.uanNumber ??= ex.uan_number;
          r.designationId ??= ex.designation_id; r.locationId ??= ex.location_id;
          if (!moved) {
            if (!row.hints.floor) r.floorId ??= ex.floor_id;
            if (!row.hints.section && r.floorId !== null && Number(r.floorId) === Number(ex.floor_id)) r.sectionId ??= ex.section_id;
            if (!row.hints.department) r.departmentId ??= ex.department_id;
          }
          row.status = 'restore';
          row.reason = 'Removed earlier; will be brought back with the details in this file.';
          row.missingFields = missingOf({ mobile: r.phone, blood_group: r.bloodGroup, section_id: r.sectionId, location_id: r.locationId, division: r.division, designation_id: r.designationId, floor_id: r.floorId, department_id: r.departmentId, shift_code: r.shift });
          row.complete = row.missingFields.length === 0;
          return;
        }
        if (fileStatus && fileStatus !== ex.status) {
          row.warnings.push(`Employment Status in the file is ${statusLabel(fileStatus)}, but this employee is ${statusLabel(ex.status)}. The import does not change it.`);
        }
        const emptyNow = [...missingOf(ex), ...emptyOptionalOf(ex)];
        if (mode === 'fill') {
          row.fillFields = emptyNow.filter((k) => r[COLUMN_OF[k as keyof typeof COLUMN_OF]] !== null);
        }
        const after = { ...ex } as RecordRow;
        for (const k of row.fillFields) (after as unknown as Record<string, unknown>)[DB_COLUMN[COLUMN_OF[k as keyof typeof COLUMN_OF]]] = r[COLUMN_OF[k as keyof typeof COLUMN_OF]];
        // A generated login e-mail counts as empty, but only on ordinary employee accounts:
        // the e-mail receives password resets, so an import must not redirect a privileged one.
        if (mode === 'fill' && row.email && row.email !== ex.email.toLowerCase() && ex.role_slug === 'employee' && isGeneratedEmail(ex.email, code)) row.fillFields.push('email');
        row.missingFields = missingOf(after);
        row.complete = row.missingFields.length === 0;
        if (row.fillFields.length > 0) { row.status = 'update'; row.reason = `Already exists; will fill ${row.fillFields.map((k) => LABEL[k]).join(', ')}. Existing values are kept.`; }
        else { row.status = 'exists'; row.reason = mode === 'fill' ? 'Already exists; the file has nothing to add to it.' : 'Already exists; skipped. Choose "Fill missing fields of existing employees" to complete it from this file.'; }
        return;
      }
      row.missingFields = missingOf({ mobile: r.phone, blood_group: r.bloodGroup, section_id: r.sectionId, location_id: r.locationId, division: r.division, designation_id: r.designationId, floor_id: r.floorId, department_id: r.departmentId, shift_code: r.shift });
      row.complete = row.missingFields.length === 0;
    });
    return out;
  }

  static async importRows(
    user: AuthUser,
    input: ImportInput & { fileName?: string | null },
    ip?: string,
  ) {
    assertManage(user);
    await ensureEmployeeMasterSchema();
    const role = await queryOne<{ id: number }>("SELECT id FROM roles WHERE slug = 'employee' LIMIT 1");
    if (!role) throw ApiError.badRequest('The "employee" role is missing. Create it under Roles first.');
    const pwd = await hashPassword(DEFAULT_PASSWORD);
    const lockName = 'employee_master_import';
    const lockConn = await pool.getConnection();
    let rows: ImportPreviewRow[] = [];
    let importId = 0;
    try {
      const [lockRows] = await lockConn.query('SELECT GET_LOCK(?, 30) AS got', [lockName]);
      if (Number((lockRows as Array<{ got: number | null }>)[0]?.got) !== 1) throw ApiError.conflict('Another employee import is running. Try again in a moment.');
      try {
        const m = await loadMasters();
        ({ rows, importId } = await transaction(async (conn) => {
          const classified = await EmployeeMasterService.classify(user, m, input, conn);
          // Addresses other rows of this file will use, so a generated one never takes them.
          const usedEmails = new Set<string>(classified.map((c) => c.email).filter((e): e is string => !!e));
          for (const row of classified) {
            const r = row.resolved;
            const hints = Object.keys(row.hints).length ? JSON.stringify(row.hints) : null;
            if (row.status === 'new' || row.status === 'restore') {
              const local = generatedLocal(row.employeeCode);
              let email = row.email ?? '';
              for (let i = 0; i < 100 && !email; i += 1) {
                const c = `${local}${i ? `.${i}` : ''}@bsctextiles.in`;
                if (usedEmails.has(c)) continue;
                const [hit] = await txQuery<{ id: number }>(conn, 'SELECT id FROM employees WHERE email = ? LIMIT 1', [c]);
                if (!hit) email = c;
              }
              if (!email) { row.status = 'error'; row.reason = 'Could not create a login e-mail for this employee.'; continue; }
              usedEmails.add(email);
              const saved = { ...r, employeeCode: row.employeeCode, fullName: row.fullName, email, status: row.accountStatus };
              const values = EMPLOYEE_FIELDS.map((f) => ({ field: f.key as FieldKey, oldValue: null as string | null, newValue: displayOf(m, f.key, saved) })).filter((c) => c.newValue !== null);
              if (row.status === 'restore') {
                // Removal blanked the phone, e-mail and own permissions, so the person starts again as an
                // ordinary employee with the first password. Attendance, leave and other history was never removed.
                const res = await txExecute(
                  conn,
                  `UPDATE employees SET full_name = ?, email = ?, mobile = ?, password_hash = ?, role_id = ?, blood_group = ?, division = ?, shift_code = ?,
                     location_id = ?, floor_id = ?, section_id = ?, department_id = ?, designation_id = ?, import_hints_json = ?,
                     joining_date = ?, gender = ?, date_of_birth = ?, pan_number = ?, uan_number = ?, status = ?,
                     deactivated_at = IF(? = 'inactive', NOW(3), NULL), must_change_password = 1, failed_login_attempts = 0, locked_until = NULL
                   WHERE id = ? AND status = 'deleted'`,
                  [row.fullName, email, r.phone, pwd, role.id, r.bloodGroup, r.division, r.shift,
                    r.locationId, r.floorId, r.sectionId, r.departmentId, r.designationId, hints,
                    r.joiningDate, r.gender, r.dateOfBirth, r.panNumber, r.uanNumber, row.accountStatus, row.accountStatus, row.employeeId],
                );
                if (res.affectedRows === 0) { row.status = 'error'; row.reason = 'This employee was changed by someone else. Import the file again.'; continue; }
                await txExecute(conn, "UPDATE user_access_profiles SET permission_mode = 'role_default', full_project_access = 0, all_locations = 0 WHERE employee_id = ?", [row.employeeId]);
                await txExecute(conn, 'UPDATE employees SET app_access = 0 WHERE id = ?', [row.employeeId]);
                await EmployeeMasterService.writeHistory(conn, row.employeeId!, values.map((c) => (c.field === 'employmentStatus' ? { ...c, oldValue: 'Removed' } : c)), 'import', user.id);
                row.status = 'restored';
                continue;
              }
              const res = await txExecute(
                conn,
                `INSERT INTO employees (employee_code, full_name, email, mobile, password_hash, role_id, blood_group, division, shift_code,
                   location_id, floor_id, section_id, department_id, designation_id, import_hints_json,
                   joining_date, gender, date_of_birth, pan_number, uan_number, status, deactivated_at, must_change_password, app_access)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? = 'inactive', NOW(3), NULL), 1, 0)`,
                [row.employeeCode, row.fullName, email, r.phone, pwd, role.id, r.bloodGroup, r.division, r.shift,
                  r.locationId, r.floorId, r.sectionId, r.departmentId, r.designationId, hints,
                  r.joiningDate, r.gender, r.dateOfBirth, r.panNumber, r.uanNumber, row.accountStatus, row.accountStatus],
              );
              row.employeeId = Number(res.insertId);
              row.status = 'created';
              await EmployeeMasterService.writeHistory(conn, row.employeeId, values, 'import', user.id);
            } else if (row.status === 'update' && row.employeeId) {
              const sets: string[] = [];
              const params: unknown[] = [];
              const changes: { field: FieldKey; oldValue: string | null; newValue: string | null }[] = [];
              for (const k of row.fillFields) {
                if (k === 'email') {
                  const [cur] = await txQuery<{ email: string }>(conn, 'SELECT email FROM employees WHERE id = ? FOR UPDATE', [row.employeeId]);
                  if (!cur || !isGeneratedEmail(cur.email, row.employeeCode)) continue;
                  sets.push('email = ?');
                  params.push(row.email);
                  changes.push({ field: 'email', oldValue: cur.email, newValue: row.email });
                  continue;
                }
                const col = COLUMN_OF[k as keyof typeof COLUMN_OF];
                // Only fills a value that is still empty at write time; never overwrites.
                sets.push(`${DB_COLUMN[col]} = IF(${MISSING_SQL[k].replace(/e\./g, '')}, ?, ${DB_COLUMN[col]})`);
                params.push(r[col]);
                changes.push({ field: k, oldValue: null, newValue: displayOf(m, k, r) });
              }
              if (hints) { sets.push('import_hints_json = ?'); params.push(hints); }
              if (sets.length) await txExecute(conn, `UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, [...params, row.employeeId]);
              await EmployeeMasterService.writeHistory(conn, row.employeeId, changes, 'import', user.id);
              row.status = 'updated';
            }
          }
          const summary = summarize(classified);
          const report = classified.map((r) => ({
            row: r.rowNumber, values: r.values, status: r.status, missing: r.missingFields.map((k) => LABEL[k]), reason: r.reason, warnings: r.warnings,
          }));
          const run = await txExecute(
            conn,
            `INSERT INTO employee_master_imports (file_name, total_rows, created_count, updated_count, incomplete_count, duplicate_count, skipped_count, error_count, report_json, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [input.fileName?.slice(0, 255) ?? null, summary.totalRows, summary.newRecords, summary.updates + summary.restores, summary.newIncomplete,
              summary.duplicatesInFile, summary.alreadyExisting, summary.errors, JSON.stringify(report), user.id],
          );
          return { rows: classified, importId: Number(run.insertId) };
        }));
      } finally {
        await lockConn.query('SELECT RELEASE_LOCK(?)', [lockName]);
      }
    } finally {
      lockConn.release();
    }

    const summary = summarize(rows);
    await recordAudit({ actorId: user.id, action: 'employee_master.imported', entityType: 'employee_master_import', entityId: importId, after: { fileName: input.fileName ?? null, summary }, ip });
    if (summary.newRecords + summary.updates + summary.restores > 0) {
      broadcastEvent('employees:updated', { importId });
      broadcastEvent('mall:updated', { module: 'employees' });
    }
    const parts = [
      `${summary.newRecords} employee${summary.newRecords === 1 ? '' : 's'} added`,
      summary.newIncomplete ? `${summary.newIncomplete} of them with missing details (see Unfilled Data)` : null,
      summary.updates ? `${summary.updates} existing employee${summary.updates === 1 ? '' : 's'} completed` : null,
      summary.restores ? `${summary.restores} removed employee${summary.restores === 1 ? '' : 's'} brought back` : null,
      summary.alreadyExisting ? `${summary.alreadyExisting} already existed` : null,
      summary.duplicatesInFile ? `${summary.duplicatesInFile} duplicate row${summary.duplicatesInFile === 1 ? '' : 's'} skipped` : null,
      summary.errors ? `${summary.errors} row${summary.errors === 1 ? '' : 's'} need correction` : null,
    ].filter(Boolean);
    return { ok: true, importId, rows, summary, message: `${parts.join(', ')}.` };
  }

  static async importHistory(user: AuthUser) {
    assertManage(user);
    await ensureEmployeeMasterSchema();
    const rows = await query<Record<string, unknown>>(
      `SELECT i.id, i.file_name, i.total_rows, i.created_count, i.updated_count, i.incomplete_count, i.duplicate_count, i.skipped_count, i.error_count,
              i.created_at, e.full_name AS created_by_name
       FROM employee_master_imports i LEFT JOIN employees e ON e.id = i.created_by
       ORDER BY i.created_at DESC, i.id DESC LIMIT 50`,
    );
    return rows.map((r) => ({
      id: Number(r.id), fileName: r.file_name ? String(r.file_name) : null, totalRows: Number(r.total_rows),
      created: Number(r.created_count), updated: Number(r.updated_count), incomplete: Number(r.incomplete_count),
      duplicates: Number(r.duplicate_count), skipped: Number(r.skipped_count), errors: Number(r.error_count),
      createdAt: String(r.created_at), createdByName: r.created_by_name ? String(r.created_by_name) : null,
    }));
  }

  /** The row-by-row report of an import, as .xlsx or .csv. */
  static async importReport(user: AuthUser, importId: number, format: 'xlsx' | 'csv') {
    assertManage(user);
    const run = await queryOne<{ report_json: string | null; file_name: string | null }>('SELECT report_json, file_name FROM employee_master_imports WHERE id = ?', [importId]);
    if (!run) throw ApiError.notFound('Import not found.');
    const report = JSON.parse(run.report_json || '[]') as { row: number; values: Record<FieldKey, string>; status: RowStatus; missing: string[]; reason: string | null; warnings: string[] }[];
    const RESULT: Record<string, string> = { created: 'Added', updated: 'Completed (existing)', restored: 'Brought back (removed earlier)', restore: 'Not imported', exists: 'Skipped – already exists', duplicate: 'Skipped – duplicate in file', error: 'Not imported – needs correction', new: 'Not imported', update: 'Not imported' };
    const header = ['Excel Row', ...EMPLOYEE_FIELDS.map((f) => f.label), 'Result', 'Missing Fields', 'Messages'];
    const lines = report.map((r) => [
      String(r.row), ...EMPLOYEE_FIELDS.map((f) => r.values[f.key] ?? ''), RESULT[r.status] ?? r.status, r.missing.join(', '),
      [r.reason, ...r.warnings].filter(Boolean).join(' '),
    ]);
    return writeTable(`employee-import-${importId}-report`, format, [{ name: 'Import Report', header, rows: lines }]);
  }

  // -------------------------------------------------------------- export

  static async exportRecords(user: AuthUser, filters: RecordFilters, format: 'xlsx' | 'csv', groupBy?: 'location' | 'section' | 'department') {
    await ensureEmployeeMasterSchema();
    const scope = await scopeClause(user);
    const { sql, params } = buildWhere(filters, scope);
    const rows = (await query<RecordRow>(`${RECORD_SELECT} WHERE ${sql} ORDER BY l.code IS NULL, l.code, e.employee_code`, params)).map((r) => toRecord(r, canManage(user)));
    const dmy = (v: string | null) => (v ? v.split('-').reverse().join('-') : '');
    const fields = EMPLOYEE_FIELDS.filter((f) => canManage(user) || !SENSITIVE_FIELDS.includes(f.key));
    const header = [...fields.map((f) => f.label), 'Record Status', 'Missing Fields'];
    const valueFor: Record<FieldKey, (r: EmployeeRecord) => string | null> = {
      employeeCode: (r) => r.employeeCode, fullName: (r) => r.fullName, joiningDate: (r) => dmy(r.joiningDate), gender: (r) => genderLabel(r.gender),
      dateOfBirth: (r) => dmy(r.dateOfBirth), email: (r) => r.email, phone: (r) => r.phone, bloodGroup: (r) => r.bloodGroup,
      employmentStatus: (r) => statusLabel(r.status), panNumber: (r) => r.panNumber, uanNumber: (r) => r.uanNumber,
      section: (r) => r.sectionName, location: (r) => r.locationCode, division: (r) => r.division, designation: (r) => r.designationTitle,
      floor: (r) => r.floorName, department: (r) => r.departmentName, shift: (r) => r.shift,
    };
    const line = (r: EmployeeRecord) => [
      ...fields.map((f) => valueFor[f.key](r) ?? ''),
      r.complete ? 'Complete' : 'Incomplete', r.missingFields.map((k) => LABEL[k]).join(', '),
    ];
    const scopeName = filters.completeness ?? 'all';
    const base = `bsc-employees-${scopeName}${groupBy ? `-by-${groupBy}` : ''}`;
    if (!groupBy) return writeTable(base, format, [{ name: 'Employees', header, rows: rows.map(line) }]);

    const keyOf = (r: EmployeeRecord) => (groupBy === 'location' ? r.locationCode : groupBy === 'section' ? r.sectionName : r.departmentName) ?? `No ${groupBy}`;
    if (format === 'csv') {
      const sorted = [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
      return writeTable(base, 'csv', [{ name: 'Employees', header: [groupBy[0].toUpperCase() + groupBy.slice(1), ...header], rows: sorted.map((r) => [keyOf(r), ...line(r)]) }]);
    }
    const groups = new Map<string, EmployeeRecord[]>();
    for (const r of rows) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
    const sheets = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => ({ name, header, rows: list.map(line) }));
    return writeTable(base, 'xlsx', sheets.length ? sheets : [{ name: 'Employees', header, rows: [] }]);
  }

  static async template(format: 'xlsx' | 'csv') {
    return writeTable('bsc-employee-import-template', format, [{ name: 'Employees', header: EMPLOYEE_FIELDS.map((f) => f.label), rows: [] }]);
  }
}

const DEFAULT_PASSWORD = process.env.EMPLOYEE_DEFAULT_PASSWORD || 'Workforce@2026';

async function writeTable(base: string, format: 'xlsx' | 'csv', sheets: { name: string; header: string[]; rows: string[][] }[]) {
  if (format === 'csv') {
    const esc = (v: string) => (/[",\r\n]/.test(v) || /^[=+\-@]/.test(v) ? `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"` : v);
    const s = sheets[0];
    const text = [s.header, ...s.rows].map((r) => r.map((c) => esc(String(c ?? ''))).join(',')).join('\r\n');
    return { buffer: Buffer.from(`\ufeff${text}`, 'utf8'), filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8' };
  }
  const wb = new ExcelJS.Workbook();
  const used = new Set<string>();
  for (const s of sheets) {
    let name = s.name.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31).trim() || 'Sheet';
    for (let i = 2; used.has(name.toLowerCase()); i += 1) name = `${name.slice(0, 27)} (${i})`;
    used.add(name.toLowerCase());
    const ws = wb.addWorksheet(name);
    ws.addRow(s.header);
    ws.getRow(1).font = { bold: true };
    // Values are written as text so Emp IDs and phone numbers keep their digits.
    for (const r of s.rows) ws.addRow(r.map((c) => String(c ?? '')));
    ws.columns.forEach((c, i) => { c.width = Math.min(40, Math.max(12, s.header[i]?.length ?? 10, ...s.rows.slice(0, 200).map((r) => String(r[i] ?? '').length))); });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  }
  const buf = await wb.xlsx.writeBuffer();
  return { buffer: Buffer.from(buf), filename: `${base}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

/**
 * Makes sure the schema of migrations 087 and 089 exists even if they did not run on
 * this server. Every step is idempotent and non-destructive; failures are logged.
 */
let schemaReady: Promise<void> | null = null;
export function ensureEmployeeMasterSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const step = async (label: string, sql: string) => {
        try { await execute(sql); } catch (err) {
          const code = (err as { code?: string }).code;
          if (code === 'ER_DUP_FIELDNAME' || code === 'ER_DUP_KEYNAME') return;
          console.warn(`[employee-master] schema step "${label}" failed:`, (err as Error).message);
        }
      };
      await step('blood_group', 'ALTER TABLE employees ADD COLUMN blood_group VARCHAR(8) NULL');
      await step('division', 'ALTER TABLE employees ADD COLUMN division VARCHAR(80) NULL');
      await step('import_hints_json', 'ALTER TABLE employees ADD COLUMN import_hints_json TEXT NULL');
      await step('gender', "ALTER TABLE employees ADD COLUMN gender ENUM('male','female','other') NULL");
      await step('pan_number', 'ALTER TABLE employees ADD COLUMN pan_number VARCHAR(20) NULL');
      await step('uan_number', 'ALTER TABLE employees ADD COLUMN uan_number VARCHAR(30) NULL');
      const col = await queryOne<{ IS_NULLABLE: string }>(
        "SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'mobile'",
      ).catch(() => null);
      if (col && col.IS_NULLABLE !== 'YES') {
        await step('mobile nullable', 'ALTER TABLE employees MODIFY COLUMN mobile VARCHAR(20) NULL');
        await step('clear placeholder phones', "UPDATE employees SET mobile = NULL WHERE mobile IN ('0000000000', '')");
      }
      await step('idx blood_group', 'ALTER TABLE employees ADD KEY idx_employees_blood_group (blood_group)');
      await step('idx division', 'ALTER TABLE employees ADD KEY idx_employees_division (division)');
      await step('idx shift', 'ALTER TABLE employees ADD KEY idx_employees_shift (shift_code)');
      await step('history table', `CREATE TABLE IF NOT EXISTS employee_profile_history (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, employee_id BIGINT UNSIGNED NOT NULL, field_key VARCHAR(32) NOT NULL,
        old_value VARCHAR(255) NULL, new_value VARCHAR(255) NULL, source VARCHAR(16) NOT NULL DEFAULT 'manual',
        changed_by BIGINT UNSIGNED NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id), KEY idx_emp_profile_history_employee (employee_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await step('imports table', `CREATE TABLE IF NOT EXISTS employee_master_imports (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, file_name VARCHAR(255) NULL, total_rows INT NOT NULL DEFAULT 0,
        created_count INT NOT NULL DEFAULT 0, updated_count INT NOT NULL DEFAULT 0, incomplete_count INT NOT NULL DEFAULT 0,
        duplicate_count INT NOT NULL DEFAULT 0, skipped_count INT NOT NULL DEFAULT 0, error_count INT NOT NULL DEFAULT 0,
        report_json MEDIUMTEXT NULL, created_by BIGINT UNSIGNED NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id), KEY idx_emp_master_imports_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}
