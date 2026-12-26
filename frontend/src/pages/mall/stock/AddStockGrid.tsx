import { memo, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { ApiError, api, errorMessage } from '../../../lib/api';
import { cx } from '../../../lib/format';
import { useToast } from '../../../contexts/ToastContext';
import { Card, ConfirmDialog, Field } from '../../../components/ui';
import { Icon } from '../../../components/icons';
import { COLUMNS, MAX_ROWS, UNITS, emptyRow, emptyRows, findErrors, isEmptyRow, pasteCells, rowValue, toNumber, type RowErrors, type StockField, type StockRow } from './rows';

export interface StockStructure {
  locations: { id: number; code: string; name: string }[];
  floors: { id: number; name: string; locationId: number | null }[];
  departments: { id: number; name: string; locationId: number | null; floorId: number | null }[];
  sections: { id: number; name: string; locationId: number | null; floorId: number | null; departmentId: number | null }[];
}

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const plain = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const NUMBERS: StockField[] = ['openingQty', 'unitPrice', 'reorderLevel'];

/** Add many stock items to one place at once. On phones every row is a card. */
export default function AddStockGrid({ structure, onClose, onSaved }: { structure: StockStructure; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [place, setPlace] = useState({
    locationId: structure.locations.length === 1 ? String(structure.locations[0].id) : '',
    floorId: '', departmentId: '', sectionId: '',
  });
  const [placeError, setPlaceError] = useState<{ path: string; message: string } | null>(null);
  const [rows, setRows] = useState<StockRow[]>(() => emptyRows(5));
  const [checked, setChecked] = useState(false);
  const [refused, setRefused] = useState<{ key: number; field: StockField; value: string; message: string }[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const grid = useRef<HTMLTableElement>(null);
  const focusNext = useRef<{ row: number; field: StockField } | null>(null);

  useEffect(() => {
    api.get<{ categories: string[] }>('/mall/stock/categories').then((res) => setCategories(res.categories)).catch(() => {});
  }, []);

  const store = Number(place.locationId);
  const floor = Number(place.floorId);
  const department = Number(place.departmentId);
  const floors = structure.floors.filter((f) => f.locationId === store);
  const departments = structure.departments.filter((d) => d.locationId === store
    && (!floor || !d.floorId || d.floorId === floor || structure.sections.some((s) => s.departmentId === d.id && s.floorId === floor)));
  const sections = structure.sections.filter((s) => s.locationId === store && (!floor || s.floorId === floor) && (!department || s.departmentId === department));
  const choose = (change: Partial<typeof place>) => {
    setPlace((p) => ({ ...p, ...change }));
    setPlaceError(null);
    if (change.locationId !== undefined) setRefused([]);
  };

  const used = useMemo(() => rows.filter((r) => !isEmptyRow(r)), [rows]);
  const totals = useMemo(() => ({
    quantity: used.reduce((sum, r) => sum + (toNumber(r.openingQty) || 0), 0),
    value: used.reduce((sum, r) => sum + rowValue(r), 0),
  }), [used]);

  const problems = useMemo(() => findErrors(rows), [rows]);
  /** Duplicates show at once; the rest only after the first attempt to save. */
  const shown = useMemo(() => {
    const result = new Map<number, RowErrors>();
    for (const [key, errors] of problems) {
      if (checked) result.set(key, errors);
      else if (errors.sku?.startsWith('Same SKU')) result.set(key, { sku: errors.sku });
    }
    for (const r of refused) {
      const row = rows.find((x) => x.key === r.key);
      if (row && row[r.field] === r.value) result.set(r.key, { ...result.get(r.key), [r.field]: r.message });
    }
    return result;
  }, [problems, checked, refused, rows]);
  const errorList = useMemo(() => rows.flatMap((row, i) => COLUMNS.flatMap(({ field, label }) => {
    const message = shown.get(row.key)?.[field];
    return message ? [{ row: i, field, text: `Row ${i + 1}, ${label}: ${message}` }] : [];
  })), [rows, shown]);

  const cell = (row: number, field: StockField) => grid.current?.querySelector<HTMLElement>(`[data-row="${row}"][data-field="${field}"]`);
  const focusCell = useCallback((row: number, field: StockField) => {
    const target = grid.current?.querySelector<HTMLElement>(`[data-row="${row}"][data-field="${field}"]`);
    if (!target) return;
    target.focus();
    if (target instanceof HTMLInputElement) target.select();
  }, []);
  // A new row can only take the focus once it is on the screen.
  useEffect(() => {
    if (!focusNext.current) return;
    focusCell(focusNext.current.row, focusNext.current.field);
    focusNext.current = null;
  }, [rows, refused, checked, focusCell]);

  const change = useCallback((key: number, field: StockField, value: string) => {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  }, []);
  const remove = useCallback((key: number) => {
    setRows((all) => (all.length > 1 ? all.filter((r) => r.key !== key) : [emptyRow()]));
  }, []);
  const full = rows.length >= MAX_ROWS;
  const duplicate = useCallback((key: number) => {
    setRows((all) => {
      const i = all.findIndex((r) => r.key === key);
      if (i < 0 || all.length >= MAX_ROWS) return all;
      // The SKU must differ, so it is left for the person to type.
      focusNext.current = { row: i + 1, field: 'sku' };
      return [...all.slice(0, i + 1), { ...all[i], key: emptyRow().key, sku: '' }, ...all.slice(i + 1)];
    });
  }, []);
  const addRow = (field: StockField = 'sku') => {
    if (full) return;
    focusNext.current = { row: rows.length, field };
    setRows((all) => [...all, emptyRow()]);
  };

  const position = (target: EventTarget) => {
    const { row, field } = (target as HTMLElement).dataset;
    return row === undefined || !field ? null : { row: Number(row), field: field as StockField };
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const at = position(e.target);
    if (!at) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) focusCell(at.row - 1, at.field);
      else if (at.row + 1 < rows.length) focusCell(at.row + 1, at.field);
      else addRow(at.field);
    } else if (e.key === 'Tab' && !e.shiftKey && at.field === 'reorderLevel' && at.row + 1 < rows.length) {
      e.preventDefault(); // Straight to the next row; Shift+Tab from there reaches this row's buttons.
      focusCell(at.row + 1, 'sku');
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    const at = position(e.target);
    const text = e.clipboardData.getData('text/plain');
    if (!at || !/[\t\n]/.test(text.replace(/[\r\n]+$/, ''))) return; // One cell: the browser pastes it.
    e.preventDefault();
    const result = pasteCells(rows, at.row, at.field, text);
    setRows(result.rows);
    if (result.left > 0) toast.error(`Only ${MAX_ROWS} rows fit at a time. The last ${result.left} were not pasted.`);
  };

  const save = async () => {
    setChecked(true);
    if (!place.locationId) {
      setPlaceError({ path: 'locationId', message: 'Choose a store.' });
      document.getElementById('stock-store')?.focus();
      return;
    }
    if (problems.size > 0) {
      const row = rows.findIndex((r) => problems.has(r.key));
      const field = COLUMNS.find((c) => problems.get(rows[row].key)?.[c.field])!.field;
      focusCell(row, field);
      return;
    }
    if (used.length === 0) return;
    setBusy(true);
    setRefused([]);
    setPlaceError(null);
    try {
      const optional = (value: string) => (value ? Number(value) : null);
      const res = await api.post<{ created: number }>('/mall/stock/bulk', {
        locationId: store, floorId: optional(place.floorId), departmentId: optional(place.departmentId), sectionId: optional(place.sectionId),
        items: used.map((r) => ({
          sku: r.sku, name: r.name, category: r.category, brand: r.brand.trim() || null, unit: r.unit,
          openingQty: toNumber(r.openingQty), unitPrice: toNumber(r.unitPrice), reorderLevel: r.reorderLevel.trim() ? toNumber(r.reorderLevel) : undefined,
        })),
      });
      toast.success(`${res.created} ${res.created === 1 ? 'item' : 'items'} saved.`);
      onSaved();
    } catch (err) {
      const details = err instanceof ApiError && Array.isArray(err.details) ? (err.details as { path: string; message: string }[]) : [];
      const cells = details.flatMap(({ path, message }) => {
        const [, index, field] = /^items\.(\d+)\.(\w+)$/.exec(path) ?? [];
        const row = index === undefined ? undefined : used[Number(index)];
        return row ? [{ key: row.key, field: field as StockField, value: row[field as StockField], message }] : [];
      });
      if (cells.length > 0) focusNext.current = { row: rows.findIndex((r) => r.key === cells[0].key), field: cells[0].field };
      setRefused(cells);
      const wrongPlace = details.find((d) => d.path in place);
      if (wrongPlace) setPlaceError(wrongPlace);
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const errorFor = (path: string) => (placeError?.path === path ? placeError.message : undefined);
  const count = `${used.length} ${used.length === 1 ? 'item' : 'items'}`;

  return (
    <div className="space-y-4">
      <Card className="card-pad">
        <h2 className="section-title">Where is this stock?</h2>
        <p className="mb-3 mt-0.5 text-xs text-ink-500">Used for every row below.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Store" required error={errorFor('locationId')}>
            <select id="stock-store" className="input" value={place.locationId} aria-invalid={Boolean(errorFor('locationId'))}
              onChange={(e) => choose({ locationId: e.target.value, floorId: '', departmentId: '', sectionId: '' })}>
              <option value="">Choose a store</option>
              {structure.locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
            </select>
          </Field>
          <Field label="Floor" error={errorFor('floorId')}>
            <select className="input" value={place.floorId} disabled={!store} onChange={(e) => choose({ floorId: e.target.value, departmentId: '', sectionId: '' })}>
              <option value="">{store ? 'Not set' : 'Choose a store first'}</option>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
          <Field label="Department" error={errorFor('departmentId')}>
            <select className="input" value={place.departmentId} disabled={!store} onChange={(e) => choose({ departmentId: e.target.value, sectionId: '' })}>
              <option value="">{store ? 'Not set' : 'Choose a store first'}</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label="Section" error={errorFor('sectionId')}>
            <select className="input" value={place.sectionId} disabled={!store} onChange={(e) => choose({ sectionId: e.target.value })}>
              <option value="">{store ? 'Not set' : 'Choose a store first'}</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        </div>
      </Card>

      <Card className="card-pad">
        <h2 className="section-title">Items</h2>
        <p className="mb-3 mt-0.5 text-xs text-ink-500">
          <span className="hidden md:inline">Tab moves right and Enter moves down. You can paste rows copied from Excel: click the first cell, then paste. </span>
          Empty rows are ignored.
        </p>
        <datalist id="stock-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
        <div className="md:overflow-x-auto">
          <table ref={grid} className="block w-full text-sm md:table md:min-w-[58rem] md:table-fixed" onKeyDown={onKeyDown} onPaste={onPaste}>
            <thead className="hidden md:table-header-group">
              <tr className="text-xs text-ink-600">
                <th className="w-8 pb-1.5 text-left font-semibold"><span className="sr-only">Row</span></th>
                {COLUMNS.map((c) => <th key={c.field} style={{ width: c.width }} className={cx('px-1 pb-1.5 align-bottom font-semibold', NUMBERS.includes(c.field) ? 'text-right' : 'text-left')}>{c.label}</th>)}
                <th className="px-1 pb-1.5 text-right align-bottom font-semibold">Value</th>
                <th className="w-[4.75rem] pb-1.5"><span className="sr-only">Duplicate or remove</span></th>
              </tr>
            </thead>
            <tbody className="block space-y-3 md:table-row-group">
              {rows.map((row, i) => <GridRow key={row.key} row={row} index={i} errors={shown.get(row.key)} full={full} onChange={change} onDuplicate={duplicate} onRemove={remove} />)}
            </tbody>
          </table>
        </div>
        <button type="button" className="btn-secondary btn-sm mt-3" disabled={full} onClick={() => addRow()}><Icon name="plus" size={14} /> Add row</button>
        {full && <p className="mt-2 text-xs text-ink-500">{MAX_ROWS} rows is the most you can save at a time.</p>}
      </Card>

      {errorList.length > 0 && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <p className="font-semibold">{errorList.length === 1 ? 'Fix 1 cell before saving' : `Fix ${errorList.length} cells before saving`}</p>
          <ul className="mt-1">
            {errorList.slice(0, 5).map((e) => (
              <li key={e.text}><button type="button" className="py-0.5 text-left underline-offset-2 hover:underline" onClick={() => { cell(e.row, e.field)?.scrollIntoView({ block: 'center' }); focusCell(e.row, e.field); }}>{e.text}</button></li>
            ))}
          </ul>
          {errorList.length > 5 && <p>and {errorList.length - 5} more</p>}
        </div>
      )}

      <Card className="card-pad flex flex-wrap items-center justify-between gap-4">
        <dl className="flex flex-wrap gap-x-8 gap-y-2 tabular-nums">
          <div><dt className="text-xs text-ink-500">Items</dt><dd className="font-semibold text-ink-900">{used.length}</dd></div>
          <div><dt className="text-xs text-ink-500">Total quantity</dt><dd className="font-semibold text-ink-900">{plain.format(totals.quantity)}</dd></div>
          <div><dt className="text-xs text-ink-500">Total value</dt><dd className="font-semibold text-ink-900">{money.format(totals.value)}</dd></div>
        </dl>
        <div className="flex w-full gap-2 sm:w-auto">
          <button type="button" className="btn-secondary flex-1 sm:flex-none" disabled={busy} onClick={() => (used.length > 0 ? setLeaving(true) : onClose())}>Cancel</button>
          <button type="button" className="btn-primary flex-1 sm:flex-none" disabled={busy || used.length === 0} onClick={() => void save()}>{busy ? 'Saving…' : `Save ${count}`}</button>
        </div>
      </Card>
      <ConfirmDialog open={leaving} title={`Leave without saving ${count}?`} description="What you typed here will be lost." confirmLabel="Leave" cancelLabel="Keep editing"
        onConfirm={onClose} onClose={() => setLeaving(false)} />
    </div>
  );
}

const GridRow = memo(function GridRow({ row, index, errors, full, onChange, onDuplicate, onRemove }: {
  row: StockRow;
  index: number;
  errors?: RowErrors;
  full: boolean;
  onChange: (key: number, field: StockField, value: string) => void;
  onDuplicate: (key: number) => void;
  onRemove: (key: number) => void;
}) {
  return (
    <tr className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-md border border-ink-200 p-3 md:table-row md:border-0 md:p-0">
      <td className="col-span-2 text-xs font-semibold text-ink-600 md:pt-2.5 md:align-top md:font-normal md:text-ink-500"><span className="md:hidden">Row </span>{index + 1}</td>
      {COLUMNS.map(({ field, label }) => {
        const error = errors?.[field];
        const errorId = `stock-error-${row.key}-${field}`;
        const number = NUMBERS.includes(field);
        const shared = {
          'data-row': index,
          'data-field': field,
          'aria-label': `${label}, row ${index + 1}`,
          'aria-invalid': Boolean(error),
          'aria-describedby': error ? errorId : undefined,
          value: row[field],
          className: cx('input md:px-2', number && 'md:text-right', error && 'border-red-500 bg-red-50'),
        };
        return (
          <td key={field} className={cx('block min-w-0 md:table-cell md:px-1 md:py-1 md:align-top', field === 'name' && 'col-span-2')}>
            <span aria-hidden className="label md:hidden">{label}</span>
            {field === 'unit' ? (
              <select {...shared} onChange={(e) => onChange(row.key, field, e.target.value)}>
                {!UNITS.includes(row.unit) && <option value={row.unit}>{row.unit}</option>}
                {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            ) : (
              <input {...shared} type="text" autoComplete="off" inputMode={number ? 'decimal' : undefined} list={field === 'category' ? 'stock-categories' : undefined}
                onChange={(e) => onChange(row.key, field, e.target.value)} />
            )}
            {error && <span id={errorId} className="mt-0.5 block text-xs font-medium leading-tight text-red-600">{error}</span>}
          </td>
        );
      })}
      <td className="flex min-w-0 flex-col md:table-cell md:px-1 md:pt-2.5 md:text-right md:align-top">
        <span className="label md:hidden">Value</span>
        <span className="py-2.5 font-medium tabular-nums text-ink-900 [overflow-wrap:anywhere] md:py-0">{money.format(rowValue(row))}</span>
      </td>
      <td className="col-span-2 flex gap-2 md:table-cell md:whitespace-nowrap md:py-1 md:text-right md:align-top">
        <button type="button" className="btn-secondary btn-sm flex-1 md:border-0 md:bg-transparent md:px-2 md:shadow-none" disabled={full} aria-label={`Duplicate row ${index + 1}`} title="Duplicate row" onClick={() => onDuplicate(row.key)}>
          <Icon name="copy" size={16} /> <span className="md:hidden">Duplicate</span>
        </button>
        <button type="button" className="btn-secondary btn-sm flex-1 md:border-0 md:bg-transparent md:px-2 md:shadow-none" aria-label={`Remove row ${index + 1}`} title="Remove row" onClick={() => onRemove(row.key)}>
          <Icon name="trash" size={16} /> <span className="md:hidden">Remove</span>
        </button>
      </td>
    </tr>
  );
});
