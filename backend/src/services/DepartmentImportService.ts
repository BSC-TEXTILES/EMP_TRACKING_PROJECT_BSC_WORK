import { pool, query, queryOne, transaction, txExecute } from "../db/index.js";
import { recordAudit } from "../lib/audit.js";
import { ApiError } from "../lib/http.js";
import { assertLocationAccess } from "../lib/scope.js";
import { broadcastEvent } from "../realtime/io.js";
import type { AuthUser } from "./AuthService.js";
import {
  MAX_IMPORT_ROWS,
  canManageSections,
  readSpreadsheetTable,
} from "./SectionImportService.js";

/**
 * Import Departments: paste list, Excel/CSV file or the standard BSC department list.
 *
 * Every entry is previewed before anything is saved, and checked again on import.
 * A department is the same department when the store and the normalized name
 * match (spaces collapsed, case ignored, "–", "—" and "-" treated alike). A
 * global department (no store) counts for every store, so a store import never
 * adds a second copy of it. Only rows marked Ready are inserted.
 */

export interface StandardDepartment {
  name: string;
  floor: string | null;
  description: string;
}

/**
 * Standard BSC departments. The floor departments group the approved BSC sections
 * by floor (see APPROVED_BSC_SECTION_FLOORS); the others match the back-office and
 * service designations used in the project. Codes are generated per store.
 */
export const STANDARD_BSC_DEPARTMENTS: readonly StandardDepartment[] = [
  {
    name: "GF – SAREES",
    floor: "GF",
    description:
      "Artsilk, cotton, fancy cotton, rawsilk and synthetic sarees; blouse counter",
  },
  {
    name: "1F – SAREES",
    floor: "1F",
    description: "Pure silk, exclusive, fancy and Artmix sarees",
  },
  {
    name: "2F – LADIES WEAR",
    floor: "2F",
    description:
      "Ladies ethnic, western, bridal, night and MNM wear; chudi sets, dress materials, footwear, accessories, undergarments",
  },
  {
    name: "2F – KIDS WEAR",
    floor: "2F",
    description:
      "Boys, girls and infants wear; kids accessories and undergarments; toys",
  },
  {
    name: "2F – COSMETICS",
    floor: "2F",
    description: "Cosmetics section and Lakme counter",
  },
  {
    name: "3F – MENS WEAR",
    floor: "3F",
    description:
      "Mens readymade and ethnic wear, dhoties, suiting & shirting, accessories, undergarments, loungewear",
  },
  {
    name: "3F – HOME FURNISHING",
    floor: "3F",
    description: "Home furnishing section",
  },
  {
    name: "BRAND MENS",
    floor: "3F",
    description:
      "Brand counters: Allen Solly, Arrow, Louis Philippe, Van Heusen, Levis, Pepe, Linen Club and others",
  },
  {
    name: "BILLERS",
    floor: null,
    description: "Billing executives at the billing counters",
  },
  {
    name: "CASHIERS",
    floor: null,
    description: "Cash counters and payment collection",
  },
  {
    name: "PACKING",
    floor: null,
    description: "Packers and packing supervisors",
  },
  {
    name: "CRM TEAM",
    floor: null,
    description: "Customer relationship management and follow-up",
  },
  {
    name: "CUSTOMER SERVICE",
    floor: null,
    description: "Greeters, saree draping and customer assistance",
  },
  { name: "TAILORING", floor: null, description: "Tailors and alterations" },
  {
    name: "VISUAL MERCHANDISING",
    floor: null,
    description: "Displays, mannequins and store presentation",
  },
  {
    name: "WAREHOUSE & STOCK",
    floor: null,
    description: "Warehouse, stock receiving and inventory",
  },
  { name: "ACCOUNTS", floor: null, description: "Accounts and finance" },
  {
    name: "HR & ADMINISTRATION",
    floor: null,
    description: "Human resources and administration",
  },
  {
    name: "IT & SOFTWARE",
    floor: null,
    description: "IT support, software and data analysis",
  },
  { name: "MARKETING", floor: null, description: "Marketing and promotions" },
  {
    name: "EXECUTIVE OFFICE",
    floor: null,
    description: "Store management and executive office",
  },
  { name: "SECURITY", floor: null, description: "Security staff" },
  {
    name: "HOUSEKEEPING",
    floor: null,
    description: "Housekeeping and cleaning",
  },
  {
    name: "MAINTENANCE",
    floor: null,
    description: "Electrical, plumbing and building maintenance",
  },
  {
    name: "PARKING & TRANSPORT",
    floor: null,
    description: "Parking attendants and drivers",
  },
];

export type DeptImportStatus =
  | "ready"
  | "exists"
  | "duplicate"
  | "invalid"
  | "needs_correction"
  | "imported";
export type DeptImportSource = "paste" | "file" | "master";

export interface DeptImportRowInput {
  rowNumber?: number;
  name?: string | null;
  code?: string | null;
  floor?: string | null;
  description?: string | null;
}

export interface DeptPreviewRow {
  rowNumber: number;
  name: string;
  code: string | null;
  floorId: number | null;
  floorName: string | null;
  description: string | null;
  status: DeptImportStatus;
  reason: string | null;
  note: string | null;
  existingDepartmentId: number | null;
  departmentId?: number;
}

export interface DeptImportSummary {
  totalEntries: number;
  validEntries: number;
  uniqueEntries: number;
  alreadyExisting: number;
  duplicatesInUpload: number;
  invalid: number;
  needsCorrection: number;
  readyToImport: number;
}

/** Display form: trimmed, repeated whitespace collapsed. Case and dash style are kept. */
export function normalizeDepartmentName(raw: unknown): string {
  return String(raw ?? "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
}

/** Comparison key: case ignored, en/em dashes and hyphens treated alike. */
export function departmentNameKey(raw: unknown): string {
  return normalizeDepartmentName(raw)
    .toLowerCase()
    .replace(/\s*[\u2010-\u2015-]\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,23}$/;
const NO_FLOOR_WORDS = new Set([
  "",
  "none",
  "no floor",
  "-",
  "all",
  "all floors",
  "na",
  "n/a",
]);
const FLOOR_ALIAS: Record<string, string> = {
  "0f": "gf",
  gf: "gf",
  "ground floor": "gf",
  ground: "gf",
  "1f": "1f",
  ff: "1f",
  "first floor": "1f",
  "2f": "2f",
  sf: "2f",
  "second floor": "2f",
  "3f": "3f",
  tf: "3f",
  "third floor": "3f",
};

function validateName(name: string): string | null {
  if (!name) return "Department name is missing.";
  if (name.length < 2)
    return "Department name is too short (at least 2 characters).";
  if (name.length > 120)
    return "Department name is too long (at most 120 characters).";
  if (!/\p{L}/u.test(name)) return "Department name must contain letters.";
  if (/[\u0000-\u001f<>]/.test(name))
    return "Department name contains characters that are not allowed.";
  return null;
}

interface FloorRow {
  id: number;
  name: string;
  code: string;
}
interface ExistingRow {
  id: number;
  name: string;
  code: string;
  location_id: number | null;
  is_active: number;
}
interface Context {
  locationId: number | null;
  locationCode: string | null;
  floors: FloorRow[];
}

function summarize(rows: DeptPreviewRow[]): DeptImportSummary {
  const count = (st: DeptImportStatus) =>
    rows.filter((r) => r.status === st).length;
  const invalid = count("invalid");
  const needsCorrection = count("needs_correction");
  const duplicatesInUpload = count("duplicate");
  return {
    totalEntries: rows.length,
    validEntries: rows.length - invalid,
    uniqueEntries: rows.length - invalid - duplicatesInUpload,
    alreadyExisting: count("exists"),
    duplicatesInUpload,
    invalid,
    needsCorrection,
    readyToImport: count("ready"),
  };
}

export class DepartmentImportService {
  static standardList() {
    const seen = new Set<string>();
    const items: StandardDepartment[] = [];
    for (const d of STANDARD_BSC_DEPARTMENTS) {
      const key = departmentNameKey(d.name);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ ...d, name: normalizeDepartmentName(d.name) });
    }
    return { items, count: items.length };
  }

  private static async context(
    user: AuthUser,
    locationId: number | null,
  ): Promise<Context> {
    if (!canManageSections(user))
      throw ApiError.forbidden(
        "Only authorized administrators can import departments.",
      );
    if (locationId === null) {
      // Global departments apply to every store; only full organisation admins may add them.
      const perms = user.permissions ?? [];
      if (!(
        user.roleSlug === "super_admin" ||
        perms.includes("*") ||
        perms.includes("org.manage")
      )) {
        throw ApiError.forbidden(
          "Select a store location. Only organisation administrators can add All / Global departments.",
        );
      }
      const floors = await query<FloorRow>(
        "SELECT id, name, code FROM mall_floors WHERE is_active = 1 AND location_id IS NULL ORDER BY sort_order, id",
      );
      return { locationId: null, locationCode: null, floors };
    }
    const loc = await queryOne<{ id: number; code: string; is_active: number }>(
      "SELECT id, code, is_active FROM locations WHERE id = ?",
      [locationId],
    );
    if (!loc || !Number(loc.is_active))
      throw ApiError.badRequest("Select an active store location.");
    await assertLocationAccess(user, locationId);
    const floors = await query<FloorRow>(
      "SELECT id, name, code FROM mall_floors WHERE is_active = 1 AND (location_id = ? OR location_id IS NULL) ORDER BY sort_order, id",
      [locationId],
    );
    return { locationId, locationCode: String(loc.code), floors };
  }

  private static matchFloor(
    ctx: Context,
    raw: string,
  ): FloorRow | null | undefined {
    const key = normalizeDepartmentName(raw).toLowerCase();
    if (NO_FLOOR_WORDS.has(key)) return null;
    return ctx.floors.find((f) => {
      const n = f.name.toLowerCase();
      const c = f.code.toLowerCase();
      return (
        n === key ||
        c === key ||
        (FLOOR_ALIAS[key] !== undefined &&
          (FLOOR_ALIAS[n] === FLOOR_ALIAS[key] ||
            FLOOR_ALIAS[c] === FLOOR_ALIAS[key]))
      );
    });
  }

  static async preview(
    user: AuthUser,
    input: { locationId: number | null; rows: DeptImportRowInput[] },
  ) {
    const ctx = await DepartmentImportService.context(user, input.locationId);
    return DepartmentImportService.classify(ctx, input.rows);
  }

  private static async classify(ctx: Context, inputRows: DeptImportRowInput[]) {
    if (inputRows.length > MAX_IMPORT_ROWS)
      throw ApiError.badRequest(
        `At most ${MAX_IMPORT_ROWS} rows can be imported at once.`,
      );

    // A store sees its own departments and the global ones; a global import sees every department.
    const existing = await query<ExistingRow>(
      ctx.locationId === null
        ? "SELECT id, name, code, location_id, is_active FROM departments"
        : "SELECT id, name, code, location_id, is_active FROM departments WHERE location_id = ? OR location_id IS NULL",
      ctx.locationId === null ? [] : [ctx.locationId],
    );
    const existingByKey = new Map<string, ExistingRow>();
    for (const e of existing) {
      const key = departmentNameKey(e.name);
      const prev = existingByKey.get(key);
      // Prefer the global department, then the active one.
      if (
        !prev ||
        (prev.location_id !== null && e.location_id === null) ||
        (!Number(prev.is_active) && Number(e.is_active))
      )
        existingByKey.set(key, e);
    }

    const givenCodes = [
      ...new Set(
        inputRows
          .map((r) =>
            String(r.code ?? "")
              .trim()
              .toUpperCase(),
          )
          .filter(Boolean),
      ),
    ];
    const usedCodes = new Map<string, string>();
    if (givenCodes.length > 0) {
      const found = await query<{ code: string; name: string }>(
        `SELECT code, name FROM departments WHERE code IN (${givenCodes.map(() => "?").join(",")})`,
        givenCodes,
      );
      for (const f of found)
        usedCodes.set(String(f.code).toUpperCase(), f.name);
    }

    const seenNames = new Map<string, number>();
    const seenCodes = new Map<string, number>();
    const rows: DeptPreviewRow[] = inputRows.map((raw, i) => {
      const rowNumber =
        Number(raw.rowNumber) > 0 ? Number(raw.rowNumber) : i + 1;
      const name = normalizeDepartmentName(raw.name);
      const codeRaw = String(raw.code ?? "")
        .trim()
        .toUpperCase();
      const description =
        normalizeDepartmentName(raw.description).slice(0, 255) || null;
      const row: DeptPreviewRow = {
        rowNumber,
        name,
        code: codeRaw || null,
        floorId: null,
        floorName: null,
        description,
        status: "ready",
        reason: null,
        note: null,
        existingDepartmentId: null,
      };

      const nameError = validateName(name);
      if (nameError) {
        row.status = "invalid";
        row.reason = nameError;
        return row;
      }
      if (codeRaw && !CODE_RE.test(codeRaw)) {
        row.status = "invalid";
        row.reason =
          'Code may use only letters, numbers, "-" and "_" (at most 24 characters).';
        return row;
      }

      const floorRaw = String(raw.floor ?? "").trim();
      if (floorRaw) {
        const floor = DepartmentImportService.matchFloor(ctx, floorRaw);
        if (floor) {
          row.floorId = Number(floor.id);
          row.floorName = floor.name;
        } else if (floor === undefined)
          row.note = `Floor "${floorRaw}" was not found in this store, so the department will be saved without a floor.`;
      }

      const key = departmentNameKey(name);
      const firstRow = seenNames.get(key);
      if (firstRow !== undefined) {
        row.status = "duplicate";
        row.reason = `Same department as row ${firstRow}.`;
        return row;
      }
      seenNames.set(key, rowNumber);

      const found = existingByKey.get(key);
      if (found) {
        row.status = "exists";
        row.existingDepartmentId = Number(found.id);
        const where =
          found.location_id === null && ctx.locationId !== null
            ? " as an All / Global department"
            : "";
        row.reason = Number(found.is_active)
          ? `Already exists${where} (${found.code}).`
          : `Already exists${where} but is Inactive (${found.code}). Activate it instead of importing again.`;
        return row;
      }

      if (codeRaw) {
        const usedBy = usedCodes.get(codeRaw);
        if (usedBy) {
          row.status = "needs_correction";
          row.reason = `Code ${codeRaw} is already used by "${usedBy}".`;
          return row;
        }
        const codeRow = seenCodes.get(codeRaw);
        if (codeRow !== undefined) {
          row.status = "needs_correction";
          row.reason = `Code ${codeRaw} is also used in row ${codeRow}.`;
          return row;
        }
        seenCodes.set(codeRaw, rowNumber);
      }
      return row;
    });

    return { rows, summary: summarize(rows) };
  }

  /** Re-validates on the server and inserts only the rows that are ready, in one transaction. */
  static async importRows(
    user: AuthUser,
    input: {
      locationId: number | null;
      rows: DeptImportRowInput[];
      source: DeptImportSource;
      fileName?: string | null;
    },
    ip?: string,
  ) {
    const ctx = await DepartmentImportService.context(user, input.locationId);
    // Global and store departments are compared with each other, so all imports share one lock.
    const lockName = "department_import";

    // The lock is held on its own connection until after the commit, so the next
    // import only reads the departments once this one's rows are saved.
    const lockConn = await pool.getConnection();
    let result: {
      rows: DeptPreviewRow[];
      summary: DeptImportSummary;
      inserted: {
        id: number;
        name: string;
        code: string;
        floorName: string | null;
      }[];
    };
    try {
      const [lockRows] = await lockConn.query("SELECT GET_LOCK(?, 15) AS got", [
        lockName,
      ]);
      const got = (lockRows as Array<{ got: number | null }>)[0]?.got;
      if (Number(got) !== 1)
        throw ApiError.conflict(
          "Another department import is running. Try again in a moment.",
        );
      try {
        result = await transaction(async (conn) => {
          const { rows } = await DepartmentImportService.classify(
            ctx,
            input.rows,
          );
          const inserted: {
            id: number;
            name: string;
            code: string;
            floorName: string | null;
          }[] = [];
          const prefix =
            (ctx.locationCode ?? "DEPT")
              .replace(/[^A-Z0-9]/gi, "")
              .toUpperCase()
              .slice(0, 4) || "DEPT";

          for (const row of rows) {
            if (row.status !== "ready") continue;
            const slug =
              row.name
                .toUpperCase()
                .replace(/[^A-Z0-9]+/g, "-")
                .replace(/^-+|-+$/g, "")
                .slice(0, 18) || "DEPT";
            const baseCode = row.code ?? `${prefix}-${slug}`.slice(0, 24);
            let code = baseCode;
            for (let attempt = 1; ; attempt += 1) {
              try {
                const res = await txExecute(
                  conn,
                  "INSERT INTO departments (name, code, location_id, floor_id, description, is_active) VALUES (?, ?, ?, ?, ?, 1)",
                  [
                    row.name,
                    code,
                    ctx.locationId,
                    row.floorId,
                    row.description,
                  ],
                );
                row.status = "imported";
                row.code = code;
                row.departmentId = Number(res.insertId);
                row.reason = null;
                inserted.push({
                  id: row.departmentId,
                  name: row.name,
                  code,
                  floorName: row.floorName,
                });
                break;
              } catch (err) {
                const e = err as { code?: string };
                if (e.code !== "ER_DUP_ENTRY") throw err;
                // A code the user typed is not changed; an auto-generated one gets a suffix.
                if (row.code || attempt > 50) {
                  row.status = "needs_correction";
                  row.reason = `Code ${code} is already used by another department.`;
                  break;
                }
                const tag = `-${attempt + 1}`;
                code = `${baseCode.slice(0, 24 - tag.length)}${tag}`;
              }
            }
          }
          return { rows, summary: summarize(rows), inserted };
        });
      } finally {
        await lockConn.query("SELECT RELEASE_LOCK(?)", [lockName]);
      }
    } finally {
      lockConn.release();
    }

    await recordAudit({
      actorId: user.id,
      action: "store_org.department.imported",
      entityType: "department",
      entityId: result.inserted[0]?.id ?? null,
      after: {
        locationId: ctx.locationId,
        source: input.source,
        fileName: input.fileName ?? null,
        insertedCount: result.inserted.length,
        summary: result.summary,
      },
      ip,
    });
    if (result.inserted.length > 0)
      broadcastEvent("org:structure-updated", {
        kind: "department",
        id: result.inserted[0].id,
      });

    const n = result.inserted.length;
    const message =
      n > 0
        ? `Imported ${n} new department${n === 1 ? "" : "s"}.`
        : result.summary.alreadyExisting > 0 &&
            result.summary.invalid + result.summary.needsCorrection === 0
          ? "All submitted departments already exist. No duplicate records were added."
          : "No new departments were imported. Correct the rows marked below and try again.";

    return {
      ok: true,
      insertedCount: n,
      inserted: result.inserted,
      rows: result.rows,
      summary: result.summary,
      message,
    };
  }

  /** Reads an uploaded .xlsx or .csv into header + data rows for column mapping. */
  static async parseFile(buffer: Buffer, fileName: string) {
    const table = await readSpreadsheetTable(buffer);
    const width = Math.max(...table.map((r) => r.length));
    const first = table[0].map((c) =>
      c
        .toLowerCase()
        .replace(/[_\s]+/g, " ")
        .trim(),
    );
    const find = (names: string[]) => first.findIndex((c) => names.includes(c));
    const nameIdx = find([
      "name",
      "department",
      "departments",
      "department name",
      "dept",
      "dept name",
      "title",
    ]);
    const codeIdx = find(["code", "department code", "dept code"]);
    const floorIdx = find(["floor", "floors", "floor name", "floor code"]);
    const descIdx = find(["description", "details", "remarks", "notes"]);
    const hasHeader = [nameIdx, codeIdx, floorIdx, descIdx].some((i) => i >= 0);

    const col = (i: number) => `Column ${String.fromCharCode(65 + (i % 26))}`;
    const headers = Array.from({ length: width }, (_, i) =>
      hasHeader ? table[0][i] || col(i) : col(i),
    );
    const dataRows = (hasHeader ? table.slice(1) : table).map((r) =>
      Array.from({ length: width }, (_, i) => r[i] ?? ""),
    );

    let guessName = nameIdx;
    if (guessName < 0) {
      const serial =
        dataRows.length > 0 &&
        dataRows.every((r) => /^\d*$/.test(r[0] ?? "")) &&
        width > 1;
      guessName = serial ? 1 : 0;
    }
    return {
      fileName,
      hasHeader,
      headers,
      rows: dataRows,
      rowCount: dataRows.length,
      mapping: {
        name: guessName,
        code: codeIdx,
        floor: floorIdx,
        description: descIdx,
      },
    };
  }
}
