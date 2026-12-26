/** The rows of the "Add stock items" grid: what a cell may hold, and how pasted text is read. */

export const UNITS = ['pcs', 'mtr', 'set', 'box', 'kg'];
export const MAX_ROWS = 200;

/** Columns in the order they are typed and pasted. */
export const COLUMNS = [
  { field: 'sku', label: 'SKU', width: '10.5%' },
  { field: 'name', label: 'Product name', width: '15.5%' },
  { field: 'category', label: 'Category', width: '12%' },
  { field: 'brand', label: 'Brand', width: '9%' },
  { field: 'unit', label: 'Unit', width: '7.5%' },
  { field: 'openingQty', label: 'Opening qty', width: '8%' },
  { field: 'unitPrice', label: 'Unit price', width: '8%' },
  { field: 'reorderLevel', label: 'Reorder level', width: '6.5%' },
] as const;

export type StockField = (typeof COLUMNS)[number]['field'];
export type StockRow = Record<StockField, string> & { key: number };
export type RowErrors = Partial<Record<StockField, string>>;

let lastKey = 0;
export const emptyRow = (): StockRow => ({ key: (lastKey += 1), sku: '', name: '', category: '', brand: '', unit: 'pcs', openingQty: '', unitPrice: '', reorderLevel: '5' });
export const emptyRows = (count: number): StockRow[] => Array.from({ length: count }, emptyRow);

/** Unit and reorder level start filled in, so they do not make a row count as used. */
export const isEmptyRow = (row: StockRow) => !(row.sku.trim() || row.name.trim() || row.category.trim() || row.brand.trim() || row.openingQty.trim() || row.unitPrice.trim());

/** Reads "1,250.50" and "₹ 1,250.50"; NaN when it is not a number. */
export function toNumber(value: string): number {
  const plain = value.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : NaN;
}

export function rowValue(row: StockRow): number {
  const value = toNumber(row.openingQty) * toNumber(row.unitPrice);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

function numberError(value: string, label: string, required: boolean): string | undefined {
  if (!value.trim()) return required ? `Enter the ${label}` : undefined;
  const n = toNumber(value);
  if (Number.isNaN(n)) return 'Enter a number';
  if (n < 0) return 'Cannot be negative';
  if (n > 9_999_999_999.99) return 'Too large';
  if (/\.\d{3,}/.test(value.replace(/0+$/, ''))) return 'At most 2 decimals';
  return undefined;
}

function textError(value: string, label: string, max: number): string | undefined {
  const length = value.trim().length;
  if (length === 0) return `Enter the ${label}`;
  if (length < 2) return 'At least 2 characters';
  return length > max ? `At most ${max} characters` : undefined;
}

/** Problems per row key. Empty rows are ignored. */
export function findErrors(rows: StockRow[]): Map<number, RowErrors> {
  const firstRow = new Map<string, number>();
  const found = new Map<number, RowErrors>();
  rows.forEach((row, index) => {
    if (isEmptyRow(row)) return;
    const errors: RowErrors = {
      sku: textError(row.sku, 'SKU', 64),
      name: textError(row.name, 'product name', 160),
      category: textError(row.category, 'category', 80),
      brand: row.brand.trim().length > 120 ? 'At most 120 characters' : undefined,
      unit: UNITS.includes(row.unit) ? undefined : 'Choose a unit',
      openingQty: numberError(row.openingQty, 'quantity', true),
      unitPrice: numberError(row.unitPrice, 'price', true),
      reorderLevel: numberError(row.reorderLevel, 'level', false),
    };
    const sku = row.sku.trim().toUpperCase();
    if (sku) {
      const first = firstRow.get(sku);
      if (first === undefined) firstRow.set(sku, index);
      else errors.sku = `Same SKU as row ${first + 1}`;
    }
    if (Object.values(errors).some(Boolean)) found.set(row.key, errors);
  });
  return found;
}

/** Splits what Excel puts on the clipboard: tabs between cells, quotes around cells with line breaks. */
export function readClipboard(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const source = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') cell += c === '\n' ? ' ' : c;
      else if (source[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === '\t' || c === '\n') {
      rows[rows.length - 1].push(cell.trim());
      cell = '';
      if (c === '\n') rows.push([]);
    } else cell += c;
  }
  rows[rows.length - 1].push(cell.trim());
  return rows;
}

const UNIT_WORDS: Record<string, string> = {
  pc: 'pcs', piece: 'pcs', pieces: 'pcs', no: 'pcs', nos: 'pcs', m: 'mtr', mtrs: 'mtr', meter: 'mtr', meters: 'mtr', metre: 'mtr', metres: 'mtr',
  sets: 'set', boxes: 'box', kgs: 'kg', kilogram: 'kg', kilograms: 'kg',
};
const readUnit = (value: string) => {
  const word = value.toLowerCase().replace(/\.$/, '');
  return UNIT_WORDS[word] ?? (word || 'pcs');
};

/** Writes copied cells into the grid from the given cell on. `left` counts rows beyond the limit. */
export function pasteCells(rows: StockRow[], rowIndex: number, field: StockField, text: string): { rows: StockRow[]; left: number } {
  const start = COLUMNS.findIndex((c) => c.field === field);
  let cells = readClipboard(text);
  if (cells.length > 1 && /^(sku|item code|product name|name)$/i.test(cells[0][0])) cells = cells.slice(1);
  const next = [...rows];
  cells.slice(0, MAX_ROWS - rowIndex).forEach((values, i) => {
    const row = { ...(next[rowIndex + i] ?? emptyRow()) };
    values.forEach((value, j) => {
      const column = COLUMNS[start + j]?.field;
      if (column) row[column] = column === 'unit' ? readUnit(value) : value;
    });
    next[rowIndex + i] = row;
  });
  return { rows: next, left: Math.max(0, cells.length - (MAX_ROWS - rowIndex)) };
}
