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
import { MAX_IMPORT_ROWS, readSpreadsheetTable } from './SectionImportService.js';

/**
 * Employee master: the 11 employee fields, completeness ("Unfilled Data"),
 * Excel/CSV import that keeps every employee row, exports and change history.
 *
 * Missing information is always stored as NULL. Nothing is ever filled with a
 * placeholder; the UI shows "Missing" for a NULL value.
 */

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

/** The 11 fields, in display order. `required` fields decide Complete / Incomplete. */
export const EMPLOYEE_FIELDS = [
  { key: 'employeeCode', label: 'Emp ID' },
  { key: 'fullName', label: 'Emp Name' },
  { key: 'phone', label: 'Phone No' },
  { key: 'bloodGroup', label: 'Blood Group' },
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
};
const MISSING_COUNT_SQL = `(${COMPLETENESS_FIELDS.map((k) => `(${MISSING_SQL[k]})`).join(' + ')})`;
const ACTIVE_RECORD_SQL = "e.status NOT IN ('deleted', 'rejected')";

const RECORD_SELECT = `
  SELECT e.id, e.employee_code, e.full_name, e.mobile, e.blood_group, e.division, e.shift_code, e.status,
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
  LEFT JOIN designations dg ON dg.id = e.designation_id`;

interface RecordRow {
  id: number; employee_code: string; full_name: string; mobile: string | null; blood_group: string | null;
  division: string | null; shift_code: string | null; status: string;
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
  phone: string | null;
  bloodGroup: string | null;
  sectionId: number | null; sectionName: string | null;
  locationId: number | null; locationCode: string | null; locationName: string | null;
  division: string | null;
  designationId: number | null; designationTitle: string | null;
  floorId: number | null; floorName: string | null;
  departmentId: number | null; departmentName: string | null;
  shift: string | null;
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

function toRecord(r: RecordRow): EmployeeRecord {
  const missingFields = missingOf(r);
  const hints = parseHints(r.import_hints_json);
  // A hint is only useful while the field is still missing.
  for (const k of Object.keys(hints) as FieldKey[]) if (!missingFields.includes(k)) delete hints[k];
  return {
    id: Number(r.id),
    employeeCode: r.employee_code,
    fullName: r.full_name,
    phone: r.mobile || null,
    bloodGroup: r.blood_group || null,
    sectionId: r.section_id == null ? null : Number(r.section_id), sectionName: r.section_name,
    locationId: r.location_id == null ? null : Number(r.location_id), locationCode: r.location_code, locationName: r.location_name,
    division: r.division || null,
    designationId: r.designation_id == null ? null : Number(r.designation_id), designationTitle: r.designation_title,
    floorId: r.floor_id == null ? null : Number(r.floor_id), floorName: r.floor_name,
    departmentId: r.department_id == null ? null : Number(r.department_id), departmentName: r.department_name,
    shift: r.shift_code || null,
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
  department: 'dp.name', shift: 'e.shift_code', updatedAt: 'e.updated_at',
};
SORTS.missing = MISSING_COUNT_SQL;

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
  const k = lc(raw);
  return byActive(m.locations).find((l) => lc(l.code) === k || lc(l.name) === k);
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

// ------------------------------------------------------------- import types

export interface ImportRowInput {
  rowNumber?: number;
  employeeCode?: string | null;
  fullName?: string | null;
  phone?: string | null;
  bloodGroup?: string | null;
  section?: string | null;
  location?: string | null;
  division?: string | null;
  designation?: string | null;
  floor?: string | null;
  department?: string | null;
  shift?: string | null;
}

export type ImportMode = 'skip' | 'fill';
export type RowStatus = 'new' | 'update' | 'exists' | 'duplicate' | 'error' | 'created' | 'updated';

interface Resolved {
  phone: string | null; bloodGroup: string | null; division: string | null; shift: string | null;
  locationId: number | null; floorId: number | null; sectionId: number | null; departmentId: number | null; designationId: number | null;
}

export interface ImportPreviewRow {
  rowNumber: number;
  employeeCode: string;
  fullName: string;
  values: Record<FieldKey, string>;
  resolved: Resolved;
  status: RowStatus;
  complete: boolean;
  missingFields: FieldKey[];
  fillFields: FieldKey[];
  warnings: string[];
  reason: string | null;
  hints: Partial<Record<FieldKey, string>>;
  employeeId: number | null;
}

export interface ImportSummary {
  totalRows: number;
  newRecords: number;
  newComplete: number;
  newIncomplete: number;
  updates: number;
  alreadyExisting: number;
  duplicatesInFile: number;
  errors: number;
  readyToImport: number;
  withWarnings: number;
}

const HEADER_ALIASES: Record<FieldKey, string[]> = {
  employeeCode: ['empid', 'employeeid', 'empcode', 'employeecode', 'empno', 'employeeno', 'employeenumber', 'staffid', 'staffcode', 'eid', 'id', 'code'],
  fullName: ['empname', 'employeename', 'name', 'fullname', 'staffname', 'employeefullname'],
  phone: ['phoneno', 'phone', 'phonenumber', 'mobile', 'mobileno', 'mobilenumber', 'contact', 'contactno', 'contactnumber', 'cell', 'cellno'],
  bloodGroup: ['bloodgroup', 'blood', 'bloodgrp', 'bg', 'bloodtype'],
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
    alreadyExisting: n(['exists']),
    duplicatesInFile: n(['duplicate']),
    errors: n(['error']),
    readyToImport: n(['new', 'update']),
    withWarnings: rows.filter((r) => r.warnings.length > 0).length,
  };
}

/** Display value of a field for history entries and reports. */
function displayOf(m: Masters, key: FieldKey, v: Resolved & { employeeCode?: string; fullName?: string }): string | null {
  switch (key) {
    case 'employeeCode': return v.employeeCode ?? null;
    case 'fullName': return v.fullName ?? null;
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

const COLUMN_OF: Record<Exclude<FieldKey, 'employeeCode' | 'fullName'>, keyof Resolved> = {
  phone: 'phone', bloodGroup: 'bloodGroup', division: 'division', shift: 'shift', location: 'locationId',
  floor: 'floorId', section: 'sectionId', department: 'departmentId', designation: 'designationId',
};
const DB_COLUMN: Record<keyof Resolved, string> = {
  phone: 'mobile', bloodGroup: 'blood_group', division: 'division', shift: 'shift_code', locationId: 'location_id',
  floorId: 'floor_id', sectionId: 'section_id', departmentId: 'department_id', designationId: 'designation_id',
};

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
    const [countRow] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM employees e LEFT JOIN locations l ON l.id = e.location_id WHERE ${sql}`, params);
    const rows = await query<RecordRow>(
      `${RECORD_SELECT} WHERE ${sql} ORDER BY ${sortCol} IS NULL, ${sortCol} ${dir}, e.id ${dir} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    );
    return { items: rows.map(toRecord), total: Number(countRow?.n ?? 0), page, pageSize };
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
      record: toRecord(row),
      history: history.map((h) => ({
        id: Number(h.id), field: h.field_key, fieldLabel: LABEL[h.field_key as FieldKey] ?? h.field_key,
        oldValue: h.old_value, newValue: h.new_value, source: h.source, changedAt: String(h.created_at), changedByName: h.changed_by_name,
      })),
    };
  }

  /** Validates the 11 field values against the masters and the user's locations. */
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
           location_id, floor_id, section_id, department_id, designation_id, status, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1)`,
        [code, name, email, v.phone, pwd, role.id, v.bloodGroup, v.division, v.shift, v.locationId, v.floorId, v.sectionId, v.departmentId, v.designationId],
      );
      const newId = Number(res.insertId);
      const changes = EMPLOYEE_FIELDS.map((f) => ({ field: f.key, oldValue: null, newValue: displayOf(m, f.key, { ...v, employeeCode: code, fullName: name }) }))
        .filter((c) => c.newValue !== null);
      await EmployeeMasterService.writeHistory(conn, newId, changes, 'created', user.id);
      return newId;
    });
    await recordAudit({ actorId: user.id, action: 'employee_master.created', entityType: 'employee', entityId: id, after: { employeeCode: code, fullName: name, ...v }, ip });
    broadcastEvent('employees:updated', { id });
    return (await EmployeeMasterService.detail(user, id)).record;
  }

  static async update(user: AuthUser, id: number, input: Partial<Record<'employeeCode' | 'fullName' | keyof Resolved, unknown>>, ip?: string) {
    assertManage(user);
    await ensureEmployeeMasterSchema();
    await assertEmployeeAccess(user, id);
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
           location_id = ?, floor_id = ?, section_id = ?, department_id = ?, designation_id = ?
         WHERE id = ?`,
        [next.employeeCode, next.fullName, next.phone, next.bloodGroup, next.division, next.shift,
          next.locationId, next.floorId, next.sectionId, next.departmentId, next.designationId, id],
      );
      await EmployeeMasterService.writeHistory(conn, id, changes, 'manual', user.id);
    });
    await recordAudit({ actorId: user.id, action: 'employee_master.updated', entityType: 'employee', entityId: id, before, after: next, ip });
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
    return {
      phone,
      bloodGroup,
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
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw ApiError.badRequest('Enter a valid e-mail address.');
      const dup = await queryOne<{ id: number }>('SELECT id FROM employees WHERE email = ?', [email]);
      if (dup) throw ApiError.conflict(`E-mail ${email} is already used by another employee.`);
      return email;
    }
    const local = code.toLowerCase().replace(/[^a-z0-9]/g, '') || 'employee';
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

  static async preview(user: AuthUser, input: { rows: ImportRowInput[]; defaultLocationId?: number | null; mode?: ImportMode }) {
    assertManage(user);
    await ensureEmployeeMasterSchema();
    const rows = await EmployeeMasterService.classify(user, await loadMasters(), input);
    return { rows, summary: summarize(rows) };
  }

  private static async classify(user: AuthUser, m: Masters, input: { rows: ImportRowInput[]; defaultLocationId?: number | null; mode?: ImportMode }, conn?: PoolConnection) {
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
        resolved: { phone: null, bloodGroup: null, division: null, shift: null, locationId: null, floorId: null, sectionId: null, departmentId: null, designationId: null },
        status: 'new', complete: false, missingFields: [], fillFields: [], warnings: [], reason: null, hints: {}, employeeId: null,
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
      if (!isBlank(values.division)) r.division = clean(values.division, 80);
      if (!isBlank(values.shift)) r.shift = clean(values.shift, 24)?.toUpperCase() ?? null;

      if (!isBlank(values.location)) {
        const l = findLocation(m, values.location);
        if (l) r.locationId = Number(l.id);
        else { row.warnings.push(`Location "${values.location}" was not found.`); row.hints.location = values.location; }
      }
      if (r.locationId === null && defaultLoc && isBlank(values.location)) r.locationId = Number(defaultLoc.id);
      if (r.locationId !== null && allowed !== null && !allowed.includes(r.locationId)) {
        const l = m.locations.find((x) => Number(x.id) === r.locationId)!;
        return fail(`You cannot import employees into ${l.code}.`);
      }
      if (r.locationId === null && allowed !== null) return fail('Location is missing or unknown. Choose a default location you manage for rows without one.');

      if (!isBlank(values.floor)) {
        const f = findFloor(m, r.locationId, values.floor);
        if (f) r.floorId = Number(f.id);
        else { row.warnings.push(`Floor "${values.floor}" was not found${r.locationId ? ' in this location' : ''}.`); row.hints.floor = values.floor; }
      }
      if (!isBlank(values.section)) {
        const s = findSection(m, r.locationId, r.floorId, values.section);
        if (s) {
          r.sectionId = Number(s.id);
          // The section's own floor fills an empty Floor (it is the floor the section is on).
          if (r.floorId === null && s.floor_id !== null && !row.hints.floor) r.floorId = Number(s.floor_id);
        } else { row.warnings.push(`Section "${values.section}" was not found${r.locationId ? ' in this location' : ''}.`); row.hints.section = values.section; }
      }
      if (!isBlank(values.department)) {
        const d = findDepartment(m, r.locationId, values.department);
        if (d) r.departmentId = Number(d.id);
        else { row.warnings.push(`Department "${values.department}" was not found.`); row.hints.department = values.department; }
      }
      if (!isBlank(values.designation)) {
        const d = findDesignation(m, values.designation);
        if (d) r.designationId = Number(d.id);
        else { row.warnings.push(`Designation "${values.designation}" was not found.`); row.hints.designation = values.designation; }
      }

      const ex = existing.get(code);
      if (ex) {
        row.employeeId = Number(ex.id);
        if (['deleted', 'rejected'].includes(ex.status)) return fail(`Emp ID ${code} belongs to a removed employee record. Use a different Emp ID or restore that employee.`);
        if (ex.location_id !== null && allowed !== null && !allowed.includes(Number(ex.location_id))) return fail(`Emp ID ${code} belongs to an employee of another location.`);
        const missingNow = missingOf(ex);
        if (mode === 'fill') {
          row.fillFields = missingNow.filter((k) => r[COLUMN_OF[k as keyof typeof COLUMN_OF]] !== null);
        }
        const after = { ...ex } as RecordRow;
        for (const k of row.fillFields) (after as unknown as Record<string, unknown>)[DB_COLUMN[COLUMN_OF[k as keyof typeof COLUMN_OF]]] = r[COLUMN_OF[k as keyof typeof COLUMN_OF]];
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
    input: { rows: ImportRowInput[]; defaultLocationId?: number | null; mode?: ImportMode; fileName?: string | null },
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
          const usedEmails = new Set<string>();
          for (const row of classified) {
            const r = row.resolved;
            const hints = Object.keys(row.hints).length ? JSON.stringify(row.hints) : null;
            if (row.status === 'new') {
              const local = row.employeeCode.toLowerCase().replace(/[^a-z0-9]/g, '') || 'employee';
              let email = '';
              for (let i = 0; i < 100 && !email; i += 1) {
                const c = `${local}${i ? `.${i}` : ''}@bsctextiles.in`;
                if (usedEmails.has(c)) continue;
                const [hit] = await txQuery<{ id: number }>(conn, 'SELECT id FROM employees WHERE email = ? LIMIT 1', [c]);
                if (!hit) email = c;
              }
              if (!email) { row.status = 'error'; row.reason = 'Could not create a login e-mail for this employee.'; continue; }
              usedEmails.add(email);
              const res = await txExecute(
                conn,
                `INSERT INTO employees (employee_code, full_name, email, mobile, password_hash, role_id, blood_group, division, shift_code,
                   location_id, floor_id, section_id, department_id, designation_id, import_hints_json, status, must_change_password)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1)`,
                [row.employeeCode, row.fullName, email, r.phone, pwd, role.id, r.bloodGroup, r.division, r.shift,
                  r.locationId, r.floorId, r.sectionId, r.departmentId, r.designationId, hints],
              );
              row.employeeId = Number(res.insertId);
              row.status = 'created';
              const changes = EMPLOYEE_FIELDS.map((f) => ({ field: f.key, oldValue: null, newValue: displayOf(m, f.key, { ...r, employeeCode: row.employeeCode, fullName: row.fullName }) }))
                .filter((c) => c.newValue !== null);
              await EmployeeMasterService.writeHistory(conn, row.employeeId, changes, 'import', user.id);
            } else if (row.status === 'update' && row.employeeId) {
              const sets: string[] = [];
              const params: unknown[] = [];
              const changes: { field: FieldKey; oldValue: string | null; newValue: string | null }[] = [];
              for (const k of row.fillFields) {
                const col = COLUMN_OF[k as keyof typeof COLUMN_OF];
                // Only fills a value that is still empty at write time; never overwrites.
                sets.push(`${DB_COLUMN[col]} = IF(${MISSING_SQL[k].replace(/e\./g, '')}, ?, ${DB_COLUMN[col]})`);
                params.push(r[col]);
                changes.push({ field: k, oldValue: null, newValue: displayOf(m, k, r) });
              }
              if (hints) { sets.push('import_hints_json = ?'); params.push(hints); }
              await txExecute(conn, `UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, [...params, row.employeeId]);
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
            [input.fileName?.slice(0, 255) ?? null, summary.totalRows, summary.newRecords, summary.updates, summary.newIncomplete,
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
    if (summary.newRecords + summary.updates > 0) {
      broadcastEvent('employees:updated', { importId });
      broadcastEvent('mall:updated', { module: 'employees' });
    }
    const parts = [
      `${summary.newRecords} employee${summary.newRecords === 1 ? '' : 's'} added`,
      summary.newIncomplete ? `${summary.newIncomplete} of them with missing details (see Unfilled Data)` : null,
      summary.updates ? `${summary.updates} existing employee${summary.updates === 1 ? '' : 's'} completed` : null,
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
    const RESULT: Record<string, string> = { created: 'Added', updated: 'Completed (existing)', exists: 'Skipped – already exists', duplicate: 'Skipped – duplicate in file', error: 'Not imported – needs correction', new: 'Not imported', update: 'Not imported' };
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
    const rows = (await query<RecordRow>(`${RECORD_SELECT} WHERE ${sql} ORDER BY l.code IS NULL, l.code, e.employee_code`, params)).map(toRecord);
    const header = [...EMPLOYEE_FIELDS.map((f) => f.label), 'Status', 'Missing Fields'];
    const line = (r: EmployeeRecord) => [
      r.employeeCode, r.fullName, r.phone ?? '', r.bloodGroup ?? '', r.sectionName ?? '', r.locationCode ?? '', r.division ?? '',
      r.designationTitle ?? '', r.floorName ?? '', r.departmentName ?? '', r.shift ?? '',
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
 * Makes sure migration 087's schema exists even if the migration did not run on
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
