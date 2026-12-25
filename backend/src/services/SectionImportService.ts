import { execute, query, queryOne, transaction, txExecute, txQuery } from '../db/index.js';
import { recordAudit } from '../lib/audit.js';
import { ApiError } from '../lib/http.js';
import { allowedLocationIds, assertLocationAccess } from '../lib/scope.js';
import { broadcastEvent } from '../realtime/io.js';
import type { AuthUser } from './AuthService.js';

/**
 * Import Sections: paste list, Excel/CSV file or the approved BSC master list.
 *
 * Every import is previewed first and re-validated on import. A section is the
 * same section when store + floor + normalized name match (trimmed, repeated
 * spaces collapsed, case ignored). The database enforces the same rule with the
 * unique key uq_mall_section_scope_name (migration 086), so a duplicate can
 * never be inserted, even by two simultaneous imports.
 */

/** The approved BSC section master list with default floor codes. */
export const APPROVED_BSC_SECTION_FLOORS: readonly { name: string; floor: string }[] = [
  { name: 'ARTMIX SECTION', floor: '1F' },
  { name: 'ARTSILK SAREES GF', floor: 'GF' },
  { name: 'BLOUSE COUNTER', floor: 'GF' },
  { name: 'BOYS SEPARATES SECTION', floor: '2F' },
  { name: 'BOYS SETS SECTION', floor: '2F' },
  { name: 'CHUDI SET SECTION', floor: '2F' },
  { name: 'COSMETICS SECTION', floor: '2F' },
  { name: 'COTTON SAREES GF', floor: 'GF' },
  { name: 'DHOTIES SECTION', floor: '3F' },
  { name: 'DRESS MATERIALS', floor: '2F' },
  { name: 'EXCLUSIVE SAREES SECTION', floor: '1F' },
  { name: 'FANCY COTTON SAREES', floor: '0F' },
  { name: 'FANCY SAREES SECTION', floor: '1F' },
  { name: 'GIRLS ETHNICWEAR SECTION', floor: '2F' },
  { name: 'GIRLS WESTERNWEAR SECTION', floor: '2F' },
  { name: 'HOME FURNISHING', floor: '3F' },
  { name: 'INFANTS SECTION', floor: '2F' },
  { name: 'KIDS ACCESSORIES', floor: '2F' },
  { name: 'KIDS UNDERGARMENTS', floor: '2F' },
  { name: 'LADIES ACCESSORIES', floor: '2F' },
  { name: 'LADIES BRIDAL WEAR', floor: '2F' },
  { name: 'LADIES ETHNIC WEAR', floor: '2F' },
  { name: 'LADIES FOOTWEAR', floor: '2F' },
  { name: 'LADIES MNM WEAR', floor: '2F' },
  { name: 'LADIES NIGHT WEAR', floor: '2F' },
  { name: 'LADIES UNDERGARMENTS', floor: '2F' },
  { name: 'LADIES WESTERN WEAR', floor: '2F' },
  { name: 'LOUNGEWEAR', floor: '3F' },
  { name: 'MENS ACCESSORIES', floor: '3F' },
  { name: 'MENS ETHNIC WEAR', floor: '3F' },
  { name: 'MENS READYMADE', floor: '3F' },
  { name: 'MENS UNDERGARMENTS', floor: '3F' },
  { name: 'PURE SILK SECTION', floor: '1F' },
  { name: 'RAWSILK SAREES GF', floor: 'GF' },
  { name: 'SUITING & SHIRTING', floor: '3F' },
  { name: 'SYNTHETIC SAREES GF', floor: 'GF' },
  { name: 'TOYS SECTION', floor: '2F' },
  { name: 'ALLEN SOLLY', floor: '3F' },
  { name: 'AMERICAN TOURISTER', floor: '3F' },
  { name: 'ARROW', floor: '3F' },
  { name: 'BLACK BERRYS', floor: '3F' },
  { name: 'FLYING MACHINE', floor: '3F' },
  { name: 'LEVIS', floor: '3F' },
  { name: 'KILLER', floor: '3F' },
  { name: 'LAKME', floor: '2F' },
  { name: 'LINEN CLUB', floor: '3F' },
  { name: 'LOUIS PHILIPPE', floor: '3F' },
  { name: 'PEPE', floor: '3F' },
  { name: 'RARE RABBIT', floor: '3F' },
  { name: 'VAN HUESEN', floor: '3F' },
];

export const APPROVED_BSC_SECTIONS: readonly string[] = APPROVED_BSC_SECTION_FLOORS.map((s) => s.name);

export const MAX_IMPORT_ROWS = 2000;

export type FloorMode = 'all' | 'unassigned' | number;
export type ImportStatus = 'ready' | 'exists' | 'duplicate' | 'invalid' | 'needs_correction' | 'imported';
export type ImportSource = 'paste' | 'file' | 'master';

export interface ImportRowInput {
  rowNumber?: number;
  name?: string | null;
  code?: string | null;
  floor?: string | null;
  department?: string | null;
}

export interface PreviewRow {
  rowNumber: number;
  name: string;
  code: string | null;
  floorId: number | null;
  floorName: string;
  departmentId: number | null;
  departmentName: string | null;
  status: ImportStatus;
  reason: string | null;
  existingSectionId: number | null;
  sectionId?: number;
}

export interface ImportSummary {
  totalEntries: number;
  validEntries: number;
  uniqueEntries: number;
  alreadyExisting: number;
  duplicatesInUpload: number;
  invalid: number;
  needsCorrection: number;
  readyToImport: number;
}

/** Display form: trimmed, repeated whitespace collapsed. Case is kept. */
export function normalizeSectionName(raw: unknown): string {
  return String(raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Comparison key, matching the database's name_key column. */
export function sectionNameKey(raw: unknown): string {
  return normalizeSectionName(raw).toLowerCase();
}

const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,23}$/;
const UNASSIGNED_WORDS = new Set(['', 'unassigned', 'unassigned floor', 'none', 'no floor', '-']);

function validateName(name: string): string | null {
  if (!name) return 'Section name is missing.';
  if (name.length < 2) return 'Section name is too short (at least 2 characters).';
  if (name.length > 120) return 'Section name is too long (at most 120 characters).';
  if (!/\p{L}/u.test(name)) return 'Section name must contain letters.';
  if (/[\u0000-\u001f<>]/.test(name)) return 'Section name contains characters that are not allowed.';
  return null;
}

export function canManageSections(user: AuthUser): boolean {
  const perms = user.permissions ?? [];
  return user.roleSlug === 'super_admin' || perms.includes('*') || perms.includes('org.manage')
    || perms.includes('locations.manage') || perms.includes('hierarchy.manage');
}

interface FloorRow { id: number; name: string; code: string; location_id: number | null }
interface DeptRow { id: number; name: string; code: string }
interface ExistingRow { id: number; name: string; code: string; floor_key: number; name_key: string; is_active: number; floor_name: string | null }

interface Context {
  locationId: number;
  locationCode: string;
  floors: FloorRow[];
  departments: DeptRow[];
  floorMode: FloorMode;
  selectedFloor: FloorRow | null;
  selectedDept: DeptRow | null;
}

export class SectionImportService {
  static approvedMaster() {
    const seen = new Set<string>();
    const sections: string[] = [];
    const items: Array<{ name: string; floor: string }> = [];
    for (const raw of APPROVED_BSC_SECTION_FLOORS) {
      const name = normalizeSectionName(raw.name);
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      sections.push(name);
      items.push({ name, floor: raw.floor });
    }
    return { sections, items, count: sections.length };
  }

  private static async context(user: AuthUser, input: { locationId: number; floor: FloorMode; departmentId?: number | null }): Promise<Context> {
    if (!canManageSections(user)) throw ApiError.forbidden('Only authorized administrators can import sections.');
    await ensureSectionImportSchema();
    const loc = await queryOne<{ id: number; code: string; is_active: number }>('SELECT id, code, is_active FROM locations WHERE id = ?', [input.locationId]);
    if (!loc || !Number(loc.is_active)) throw ApiError.badRequest('Select an active store location.');
    await assertLocationAccess(user, input.locationId);

    // A store's floors are its own floors plus the shared ones (no location).
    const floors = await query<FloorRow>(
      `SELECT id, name, code, location_id FROM mall_floors
       WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY sort_order, id`,
      [input.locationId],
    );
    const departments = await query<DeptRow>(
      `SELECT id, name, code FROM departments WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY name`,
      [input.locationId],
    );

    let selectedFloor: FloorRow | null = null;
    if (typeof input.floor === 'number') {
      selectedFloor = floors.find((f) => Number(f.id) === input.floor) ?? null;
      if (!selectedFloor) throw ApiError.badRequest('The selected floor is inactive or does not belong to this store.');
    }
    let selectedDept: DeptRow | null = null;
    if (input.departmentId) {
      selectedDept = departments.find((d) => Number(d.id) === input.departmentId) ?? null;
      if (!selectedDept) throw ApiError.badRequest('The selected department is inactive or does not belong to this store.');
    }
    return { locationId: input.locationId, locationCode: String(loc.code), floors, departments, floorMode: input.floor, selectedFloor, selectedDept };
  }

  private static matchFloor(ctx: Context, raw: string): FloorRow | null | undefined {
    const key = normalizeSectionName(raw).toLowerCase();
    if (UNASSIGNED_WORDS.has(key)) return null;
    const alias: Record<string, string> = {
      '0f': 'gf', gf: 'gf', 'ground floor': 'gf',
      '1f': '1f', ff: '1f', 'first floor': '1f',
      '2f': '2f', sf: '2f', 'second floor': '2f',
      '3f': '3f', tf: '3f', 'third floor': '3f',
    };
    return ctx.floors.find((f) => {
      const n = f.name.toLowerCase();
      const c = f.code.toLowerCase();
      return n === key || c === key || (alias[key] && (alias[n] === alias[key] || c === alias[key]));
    });
  }

  private static matchDept(ctx: Context, raw: string): DeptRow | undefined {
    const key = normalizeSectionName(raw).toLowerCase();
    return ctx.departments.find((d) => d.name.toLowerCase() === key || d.code.toLowerCase() === key);
  }

  /** Classifies every row. Nothing is written. */
  static async preview(user: AuthUser, input: { locationId: number; floor: FloorMode; departmentId?: number | null; rows: ImportRowInput[] }) {
    const ctx = await SectionImportService.context(user, input);
    return SectionImportService.classify(ctx, input.rows);
  }

  private static async classify(ctx: Context, inputRows: ImportRowInput[]) {
    if (inputRows.length > MAX_IMPORT_ROWS) throw ApiError.badRequest(`At most ${MAX_IMPORT_ROWS} rows can be imported at once.`);

    const existing = await query<ExistingRow>(
      `SELECT s.id, s.name, s.code, COALESCE(s.floor_id, 0) AS floor_key, s.is_active, f.name AS floor_name
       FROM mall_sections s LEFT JOIN mall_floors f ON f.id = s.floor_id
       WHERE COALESCE(s.location_id, 0) = ?`,
      [ctx.locationId],
    ).then((list) => list.map((e) => ({ ...e, name_key: sectionNameKey(e.name) })));
    const givenCodes = [...new Set(inputRows.map((r) => String(r.code ?? '').trim().toUpperCase()).filter(Boolean))];
    const usedCodes = new Map<string, string>();
    if (givenCodes.length > 0) {
      const rows = await query<{ code: string; name: string }>(
        `SELECT code, name FROM mall_sections WHERE code IN (${givenCodes.map(() => '?').join(',')})`,
        givenCodes,
      );
      for (const r of rows) usedCodes.set(String(r.code).toUpperCase(), r.name);
    }

    const seenKeys = new Map<string, number>();
    const seenCodes = new Map<string, number>();
    const rows: PreviewRow[] = [];

    inputRows.forEach((raw, idx) => {
      const rowNumber = raw.rowNumber ?? idx + 1;
      const name = normalizeSectionName(raw.name);
      const codeRaw = String(raw.code ?? '').trim();
      const floorRaw = String(raw.floor ?? '').trim();
      const deptRaw = String(raw.department ?? '').trim();
      // Fully blank rows are ignored, not counted.
      if (!name && !codeRaw && !floorRaw && !deptRaw) return;

      const row: PreviewRow = {
        rowNumber, name, code: codeRaw ? codeRaw.toUpperCase() : null,
        floorId: null, floorName: 'Unassigned', departmentId: null, departmentName: null,
        status: 'ready', reason: null, existingSectionId: null,
      };
      rows.push(row);

      const nameError = validateName(name);
      if (nameError) { row.status = 'invalid'; row.reason = nameError; return; }
      if (row.code && !CODE_RE.test(row.code)) {
        row.status = 'invalid';
        row.reason = 'Code may contain only letters, numbers, - and _ (at most 24 characters).';
        return;
      }

      // Floor: a chosen floor applies to every row; "All Floors" uses the file's Floor column.
      if (ctx.selectedFloor) {
        row.floorId = Number(ctx.selectedFloor.id);
        row.floorName = ctx.selectedFloor.name;
      } else if (ctx.floorMode === 'all' && floorRaw) {
        const f = SectionImportService.matchFloor(ctx, floorRaw);
        if (f === undefined) {
          row.status = 'needs_correction';
          row.reason = `Floor "${floorRaw}" was not found in this store.`;
        } else if (f) {
          row.floorId = Number(f.id);
          row.floorName = f.name;
        }
      }

      // Department: the file's Department column, else the one chosen in the form, else none.
      if (deptRaw && deptRaw.toLowerCase() !== 'none') {
        const d = SectionImportService.matchDept(ctx, deptRaw);
        if (!d) {
          if (row.status === 'ready') { row.status = 'needs_correction'; row.reason = `Department "${deptRaw}" was not found in this store.`; }
        } else {
          row.departmentId = Number(d.id);
          row.departmentName = d.name;
        }
      } else if (ctx.selectedDept) {
        row.departmentId = Number(ctx.selectedDept.id);
        row.departmentName = ctx.selectedDept.name;
      }

      if (row.status !== 'ready') return;

      const key = sectionNameKey(name);
      const floorKey = row.floorId ?? 0;
      const scopeKey = `${floorKey}|${key}`;
      const firstRow = seenKeys.get(scopeKey);
      if (firstRow !== undefined) {
        row.status = 'duplicate';
        row.reason = `Same section as row ${firstRow}.`;
        return;
      }
      seenKeys.set(scopeKey, rowNumber);

      // Existing in this store: same floor, or Unassigned. An Unassigned import
      // matches the name on any floor of the store.
      const match = existing.find((e) => e.name_key === key && (floorKey === 0 || Number(e.floor_key) === floorKey || Number(e.floor_key) === 0));
      if (match) {
        row.status = 'exists';
        row.existingSectionId = Number(match.id);
        row.reason = `Already exists${match.floor_name ? ` on ${match.floor_name}` : ' (Unassigned floor)'}${Number(match.is_active) ? '' : ' (inactive: reactivate it instead)'}.`;
        return;
      }

      if (row.code) {
        const usedBy = usedCodes.get(row.code);
        if (usedBy) { row.status = 'needs_correction'; row.reason = `Code ${row.code} is already used by "${usedBy}".`; return; }
        const codeRow = seenCodes.get(row.code);
        if (codeRow !== undefined) { row.status = 'needs_correction'; row.reason = `Code ${row.code} is also used in row ${codeRow}.`; return; }
        seenCodes.set(row.code, rowNumber);
      }
    });

    return { rows, summary: summarize(rows) };
  }

  /** Re-validates on the server and inserts only the rows that are ready, in one transaction. */
  static async importRows(
    user: AuthUser,
    input: { locationId: number; floor: FloorMode; departmentId?: number | null; rows: ImportRowInput[]; source: ImportSource; fileName?: string | null },
    ip?: string,
  ) {
    const ctx = await SectionImportService.context(user, input);

    const result = await transaction(async (conn) => {
      // One import per store at a time; the unique key is the final guarantee.
      const [lock] = await txQuery<{ got: number }>(conn, 'SELECT GET_LOCK(?, 15) AS got', [`section_import_${ctx.locationId}`]);
      if (!lock || Number(lock.got) !== 1) throw ApiError.conflict('Another section import for this store is running. Try again in a moment.');
      try {
        const { rows } = await SectionImportService.classify(ctx, input.rows);
        const inserted: { id: number; name: string; code: string; floorName: string }[] = [];
        const prefix = ctx.locationCode.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 4) || 'STR';

        for (const row of rows) {
          if (row.status !== 'ready') continue;
          const baseCode = row.code ?? `${prefix}-${row.name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 14) || 'SEC'}`.slice(0, 24);
          let code = baseCode;
          for (let attempt = 1; ; attempt += 1) {
            try {
              const res = await txExecute(
                conn,
                `INSERT INTO mall_sections (location_id, floor_id, department_id, name, code, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
                [ctx.locationId, row.floorId, row.departmentId, row.name, code],
              );
              row.status = 'imported';
              row.code = code;
              row.sectionId = Number(res.insertId);
              row.reason = null;
              inserted.push({ id: row.sectionId, name: row.name, code, floorName: row.floorName });
              break;
            } catch (err) {
              const e = err as { code?: string; message?: string };
              if (e.code !== 'ER_DUP_ENTRY') throw err;
              if (String(e.message).includes('uq_mall_section_scope_name')) {
                row.status = 'exists';
                row.reason = 'Already exists (added by another import just now).';
                break;
              }
              // Auto-generated code collided: add a suffix. A code the user typed is not changed.
              if (row.code || attempt > 50) {
                row.status = 'needs_correction';
                row.reason = `Code ${code} is already used by another section.`;
                break;
              }
              const tag = `-${attempt + 1}`;
              code = `${baseCode.slice(0, 24 - tag.length)}${tag}`;
            }
          }
        }

        const summary = summarize(rows);
        const batch = await txExecute(
          conn,
          `INSERT INTO section_import_batches
             (location_id, floor_mode, floor_id, department_id, source, file_name, total_entries, valid_entries, unique_entries,
              existing_count, duplicate_count, invalid_count, inserted_count, inserted_ids_json, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            ctx.locationId, typeof ctx.floorMode === 'number' ? 'floor' : ctx.floorMode, ctx.selectedFloor?.id ?? null,
            ctx.selectedDept?.id ?? null, input.source, input.fileName?.slice(0, 255) ?? null,
            summary.totalEntries, summary.validEntries, summary.uniqueEntries, summary.alreadyExisting,
            summary.duplicatesInUpload, summary.invalid + summary.needsCorrection, inserted.length,
            JSON.stringify(inserted.map((i) => i.id)), user.id,
          ],
        );
        return { rows, summary, inserted, batchId: Number(batch.insertId) };
      } finally {
        await txQuery(conn, 'SELECT RELEASE_LOCK(?)', [`section_import_${ctx.locationId}`]);
      }
    });

    await recordAudit({
      actorId: user.id,
      action: 'store_org.section.imported',
      entityType: 'section_import_batch',
      entityId: result.batchId,
      after: { locationId: ctx.locationId, floor: ctx.floorMode, source: input.source, fileName: input.fileName ?? null, insertedCount: result.inserted.length, summary: result.summary },
      ip,
    });
    if (result.inserted.length > 0) broadcastEvent('org:structure-updated', { kind: 'section', id: result.inserted[0].id });

    const message = result.inserted.length > 0
      ? `Imported ${result.inserted.length} new section${result.inserted.length === 1 ? '' : 's'}.`
      : result.summary.alreadyExisting > 0 && result.summary.invalid + result.summary.needsCorrection === 0
        ? 'All submitted sections already exist. No duplicate records were added.'
        : 'No new sections were imported. Correct the rows marked below and try again.';

    return { ok: true, insertedCount: result.inserted.length, inserted: result.inserted, rows: result.rows, summary: result.summary, batchId: result.batchId, message };
  }

  static async history(user: AuthUser, locationId?: number) {
    if (!canManageSections(user)) throw ApiError.forbidden('Only authorized administrators can view section import history.');
    await ensureSectionImportSchema();
    const allowed = await allowedLocationIds(user);
    const where: string[] = [];
    const params: unknown[] = [];
    if (locationId) { where.push('b.location_id = ?'); params.push(locationId); }
    if (allowed !== null) {
      if (allowed.length === 0) return { batches: [] };
      where.push(`b.location_id IN (${allowed.map(() => '?').join(',')})`);
      params.push(...allowed);
    }
    const rows = await query<Record<string, unknown>>(
      `SELECT b.*, l.code AS location_code, f.name AS floor_name, d.name AS department_name, e.full_name AS created_by_name
       FROM section_import_batches b
       LEFT JOIN locations l ON l.id = b.location_id
       LEFT JOIN mall_floors f ON f.id = b.floor_id
       LEFT JOIN departments d ON d.id = b.department_id
       LEFT JOIN employees e ON e.id = b.created_by
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY b.created_at DESC, b.id DESC LIMIT 100`,
      params,
    );
    return {
      batches: rows.map((r) => ({
        id: Number(r.id),
        createdAt: String(r.created_at),
        createdByName: r.created_by_name ? String(r.created_by_name) : null,
        locationCode: r.location_code ? String(r.location_code) : null,
        floor: r.floor_mode === 'floor' ? String(r.floor_name ?? '—') : r.floor_mode === 'unassigned' ? 'Unassigned' : 'All Floors',
        departmentName: r.department_name ? String(r.department_name) : null,
        source: String(r.source),
        fileName: r.file_name ? String(r.file_name) : null,
        totalEntries: Number(r.total_entries),
        uniqueEntries: Number(r.unique_entries),
        alreadyExisting: Number(r.existing_count),
        duplicatesInUpload: Number(r.duplicate_count),
        invalid: Number(r.invalid_count),
        insertedCount: Number(r.inserted_count),
      })),
    };
  }

  /**
   * Reads an uploaded .xlsx or .csv into header + data rows for column mapping.
   * Old binary .xls files are refused with a clear message (they cannot be read safely).
   */
  static async parseFile(buffer: Buffer, fileName: string) {
    const table = await readSpreadsheetTable(buffer);

    const width = Math.max(...table.map((r) => r.length));
    const first = table[0].map((c) => c.toLowerCase());
    const find = (names: string[]) => first.findIndex((c) => names.includes(c.replace(/[_\s]+/g, ' ').trim()));
    const nameIdx = find(['name', 'section', 'sections', 'section name', 'sectionname', 'title']);
    const codeIdx = find(['code', 'section code', 'sectioncode']);
    const floorIdx = find(['floor', 'floors', 'floor name', 'floor code', 'target floor']);
    const deptIdx = find(['department', 'dept', 'department name', 'department code']);
    const hasHeader = [nameIdx, codeIdx, floorIdx, deptIdx].some((i) => i >= 0);

    const headers = hasHeader
      ? Array.from({ length: width }, (_, i) => table[0][i] || `Column ${String.fromCharCode(65 + (i % 26))}`)
      : Array.from({ length: width }, (_, i) => `Column ${String.fromCharCode(65 + (i % 26))}`);
    const dataRows = (hasHeader ? table.slice(1) : table).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''));

    // Without a recognised header: skip a serial-number first column.
    let guessName = nameIdx;
    if (guessName < 0) {
      const serial = dataRows.length > 0 && dataRows.every((r) => /^\d*$/.test(r[0] ?? '')) && width > 1;
      guessName = serial ? 1 : 0;
    }

    return {
      fileName,
      hasHeader,
      headers,
      rows: dataRows,
      rowCount: dataRows.length,
      mapping: { name: guessName, code: codeIdx, floor: floorIdx, department: deptIdx },
    };
  }
}

/**
 * Reads an uploaded .xlsx or .csv into trimmed, non-empty rows of cell text.
 * Old binary .xls files are refused with a clear message (they cannot be read safely).
 */
export async function readSpreadsheetTable(buffer: Buffer): Promise<string[][]> {
  if (buffer.length === 0) throw ApiError.badRequest('The uploaded file is empty.');
  const isZip = buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  const isOle = buffer.length > 7 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  let table: string[][];

  if (isOle) {
    throw ApiError.badRequest('This is an old Excel 97-2003 (.xls) file. Open it in Excel and use File → Save As → Excel Workbook (.xlsx) or CSV, then upload again.');
  } else if (isZip) {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    } catch {
      throw ApiError.badRequest('This Excel file could not be read. Check that it is a valid .xlsx workbook.');
    }
    const ws = wb.worksheets.find((w) => w.actualRowCount > 0) ?? wb.worksheets[0];
    if (!ws) throw ApiError.badRequest('The workbook has no sheets.');
    table = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      for (let c = 1; c <= Math.max(row.cellCount, 1); c += 1) cells.push(cellText(row.getCell(c).value));
      table.push(cells);
    });
  } else {
    let text = buffer.toString('utf8');
    if (text.includes('\u0000') || text.includes('\ufffd\ufffd')) {
      throw ApiError.badRequest('This file is not a CSV or .xlsx file. Upload an Excel workbook (.xlsx) or a CSV file.');
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    table = parseCsv(text);
  }

  table = table.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
  if (table.length === 0) throw ApiError.badRequest('No data rows were found in the file.');
  if (table.length > MAX_IMPORT_ROWS + 1) throw ApiError.badRequest(`The file has more than ${MAX_IMPORT_ROWS} rows. Split it into smaller files.`);

  return table;
}

/**
 * Makes sure the import schema of migration 086 exists, whatever happened to the
 * migration on this server (e.g. it stopped part-way, or the database is MariaDB).
 * Runs once per process; every step is idempotent and non-destructive, and a step
 * that fails is logged and does not block the others. Without the database unique
 * key, duplicates are still prevented by the per-store import lock and the checks.
 */
let schemaReady: Promise<void> | null = null;
export function ensureSectionImportSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = buildSectionImportSchema().catch((err) => {
      schemaReady = null; // try again on the next request
      throw err;
    });
  }
  return schemaReady;
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const r = await queryOne<{ n: number }>(
    'SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [table, column],
  );
  return Number(r?.n ?? 0) > 0;
}

async function indexExists(table: string, index: string): Promise<boolean> {
  const r = await queryOne<{ n: number }>(
    'SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
    [table, index],
  );
  return Number(r?.n ?? 0) > 0;
}

async function step(label: string, work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (err) {
    console.warn(`[section-import] schema step "${label}" failed:`, (err as Error).message);
    return false;
  }
}

async function buildSectionImportSchema(): Promise<void> {
  // History table: required for import and history. Created without foreign keys
  // if the keyed version is refused, so it can never block the feature.
  const keyed = await step('history table', () => execute(`CREATE TABLE IF NOT EXISTS section_import_batches (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    location_id BIGINT UNSIGNED NULL,
    floor_mode VARCHAR(16) NOT NULL DEFAULT 'all',
    floor_id BIGINT UNSIGNED NULL,
    department_id BIGINT UNSIGNED NULL,
    source VARCHAR(16) NOT NULL,
    file_name VARCHAR(255) NULL,
    total_entries INT NOT NULL DEFAULT 0,
    valid_entries INT NOT NULL DEFAULT 0,
    unique_entries INT NOT NULL DEFAULT 0,
    existing_count INT NOT NULL DEFAULT 0,
    duplicate_count INT NOT NULL DEFAULT 0,
    invalid_count INT NOT NULL DEFAULT 0,
    inserted_count INT NOT NULL DEFAULT 0,
    inserted_ids_json TEXT NULL,
    created_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_sib_location_created (location_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`));
  if (!keyed) throw new Error('Section import history table could not be created. See the server log.');

  if (!(await columnExists('mall_sections', 'dup_tag'))) {
    await step('dup_tag column', () => execute('ALTER TABLE mall_sections ADD COLUMN dup_tag BIGINT UNSIGNED NOT NULL DEFAULT 0'));
  }
  if (!(await columnExists('mall_sections', 'name_key'))) {
    const added = await step('key columns', () => execute(`ALTER TABLE mall_sections
      ADD COLUMN loc_key BIGINT UNSIGNED AS (COALESCE(location_id, 0)) VIRTUAL,
      ADD COLUMN floor_key BIGINT UNSIGNED AS (COALESCE(floor_id, 0)) VIRTUAL,
      ADD COLUMN name_key VARCHAR(120) AS (LOWER(TRIM(REGEXP_REPLACE(name, '[[:space:]]+', ' ')))) VIRTUAL`));
    if (!added) {
      // Databases that refuse REGEXP_REPLACE here: imports already save names with single spaces.
      await step('key columns (fallback)', () => execute(`ALTER TABLE mall_sections
        ADD COLUMN loc_key BIGINT UNSIGNED AS (COALESCE(location_id, 0)) VIRTUAL,
        ADD COLUMN floor_key BIGINT UNSIGNED AS (COALESCE(floor_id, 0)) VIRTUAL,
        ADD COLUMN name_key VARCHAR(120) AS (LOWER(TRIM(name))) VIRTUAL`));
    }
  }
  if ((await columnExists('mall_sections', 'name_key')) && (await columnExists('mall_sections', 'dup_tag'))
    && !(await indexExists('mall_sections', 'uq_mall_section_scope_name'))) {
    // Tag older duplicates (never delete them) so the unique key can be created.
    const groups = await query<{ loc_key: number; floor_key: number; name_key: string; keep_id: number }>(
      `SELECT loc_key, floor_key, name_key, MIN(id) AS keep_id FROM mall_sections WHERE dup_tag = 0
       GROUP BY loc_key, floor_key, name_key HAVING COUNT(*) > 1`,
    ).catch(() => []);
    for (const g of groups) {
      await step('tag duplicates', () => execute(
        'UPDATE mall_sections SET dup_tag = id WHERE loc_key = ? AND floor_key = ? AND name_key = ? AND id <> ? AND dup_tag = 0',
        [g.loc_key, g.floor_key, g.name_key, g.keep_id],
      ));
    }
    await step('unique key', () => execute('ALTER TABLE mall_sections ADD UNIQUE KEY uq_mall_section_scope_name (loc_key, floor_key, name_key, dup_tag)'));
  }
}

function summarize(rows: PreviewRow[]): ImportSummary {
  const count = (s: ImportStatus) => rows.filter((r) => r.status === s).length;
  const invalid = count('invalid');
  const needsCorrection = count('needs_correction');
  const duplicatesInUpload = count('duplicate');
  const validEntries = rows.length - invalid - needsCorrection;
  return {
    totalEntries: rows.length,
    validEntries,
    uniqueEntries: validEntries - duplicatesInUpload,
    alreadyExisting: count('exists'),
    duplicatesInUpload,
    invalid,
    needsCorrection,
    readyToImport: count('ready') + count('imported'),
  };
}

function cellText(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (typeof val === 'object') {
    const obj = val as { richText?: Array<{ text?: string }>; text?: string; result?: unknown };
    if (Array.isArray(obj.richText)) return obj.richText.map((r) => r.text ?? '').join('').trim();
    if (typeof obj.text === 'string') return obj.text.trim();
    if (obj.result !== undefined) return cellText(obj.result);
  }
  return '';
}

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes; comma, semicolon or tab separated. */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = [',', ';', '\t'].reduce((best, d) => (firstLine.split(d).length > firstLine.split(best).length ? d : best), ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === '') inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}
