import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, ConfirmDialog, EmptyState, Field } from '../../components/ui';
import { FIELDS, LABEL, type FieldKey, type Options } from './types';
import { ValueMatchPanel, type Matches, type UnmatchedValue } from './ValueMatchPanel';

/**
 * Excel / CSV import of the 18 fields. Every employee row with an Emp ID and a
 * name is imported, even when other fields are missing; those employees appear in
 * Unfilled Data. Nothing is saved until Import is pressed, and the server checks
 * every row again then.
 */

type RowStatus = 'restore' | 'restored' | 'new' | 'update' | 'exists' | 'duplicate' | 'error' | 'created' | 'updated';
interface ParsedFile {
  fileName: string; hasHeader: boolean; headerRow: number; headers: string[];
  rows: { rowNumber: number; cells: string[] }[]; rowCount: number; mapping: Record<FieldKey, number>;
}
interface PreviewRow {
  rowNumber: number; employeeCode: string; fullName: string; values: Record<FieldKey, string>; status: RowStatus;
  complete: boolean; missingFields: FieldKey[]; fillFields: FieldKey[]; warnings: string[]; hints: Partial<Record<FieldKey, string>>; reason: string | null;
}
interface ImportSummary {
  totalRows: number; newRecords: number; newComplete: number; newIncomplete: number; updates: number; restores: number; removedSkipped: number;
  alreadyExisting: number; duplicatesInFile: number; errors: number; readyToImport: number; withWarnings: number;
}
interface PreviewResponse { rows: PreviewRow[]; summary: ImportSummary; unmatched: UnmatchedValue[]; canCreate: boolean }
interface ImportResponse extends Omit<PreviewResponse, 'unmatched' | 'canCreate'> { importId: number; message: string }
interface HistoryRow { id: number; fileName: string | null; totalRows: number; created: number; updated: number; incomplete: number; duplicates: number; skipped: number; errors: number; createdAt: string; createdByName: string | null }

const STATUS: Record<RowStatus, { label: string; tone: string }> = {
  new: { label: 'Will be added', tone: 'success' },
  created: { label: 'Added', tone: 'success' },
  restore: { label: 'Will be brought back', tone: 'success' },
  restored: { label: 'Brought back', tone: 'success' },
  update: { label: 'Will fill missing', tone: 'brand' },
  updated: { label: 'Completed', tone: 'brand' },
  exists: { label: 'Already exists', tone: 'neutral' },
  duplicate: { label: 'Duplicate in file', tone: 'warning' },
  error: { label: 'Needs correction', tone: 'danger' },
};
/** Fields the server can fill when the cell is empty. */
const AUTO_FILLED: FieldKey[] = ['location', 'floor'];
const PAGE = 100;

export function ImportTab({ options, onImported, onOptionsChanged, onOpenUnfilled }: { options: Options; onImported: () => void; onOptionsChanged: () => Promise<void>; onOpenUnfilled: () => void }) {
  const toast = useToast();
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [mapping, setMapping] = useState<Record<FieldKey, number> | null>(null);
  const [defaultLocationId, setDefaultLocationId] = useState('');
  const [mode, setMode] = useState<'skip' | 'fill'>('skip');
  const [matches, setMatches] = useState<Matches>({});
  const [restoreRemoved, setRestoreRemoved] = useState(false);
  const [reading, setReading] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [result, setResult] = useState<ImportResponse | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState('');
  const [show, setShow] = useState<'all' | 'incomplete' | 'problems'>('all');
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const seq = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  const loadHistory = useCallback(async () => {
    try { setHistory((await api.get<{ imports: HistoryRow[] }>('/employee-master/imports')).imports); } catch { setHistory([]); }
  }, []);
  useEffect(() => { void loadHistory(); }, [loadHistory]);

  const rows = useMemo(() => {
    if (!parsed || !mapping) return [];
    return parsed.rows.map((r) => {
      const out: Record<string, string | number> = { rowNumber: r.rowNumber };
      for (const f of FIELDS) out[f.key] = mapping[f.key] >= 0 ? r.cells[mapping[f.key]] ?? '' : '';
      return out;
    });
  }, [parsed, mapping]);

  const body = useMemo(() => ({ rows, mode, matches, restoreRemoved, defaultLocationId: defaultLocationId ? Number(defaultLocationId) : null }), [rows, mode, matches, restoreRemoved, defaultLocationId]);

  useEffect(() => {
    if (result || rows.length === 0) { if (!result) setPreview(null); return; }
    const n = ++seq.current;
    setPreviewing(true);
    const t = window.setTimeout(async () => {
      try {
        const res = await api.post<PreviewResponse>('/employee-master/import/preview', body);
        if (n === seq.current) { setPreview(res); setError(''); setPage(1); }
      } catch (e) {
        if (n === seq.current) { setPreview(null); setError(errorMessage(e)); }
      } finally {
        if (n === seq.current) setPreviewing(false);
      }
    }, 300);
    return () => window.clearTimeout(t);
  }, [body, rows.length, result]);

  const onFile = async (file: File | null) => {
    setParsed(null); setMapping(null); setPreview(null); setResult(null); setError(''); setMatches({}); setRestoreRemoved(false);
    if (!file) return;
    if (/\.xls$/i.test(file.name)) {
      setError('Old Excel 97-2003 (.xls) files cannot be read. Open the file in Excel and use File → Save As → Excel Workbook (.xlsx) or CSV, then upload it again.');
      return;
    }
    setReading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api.post<ParsedFile>('/employee-master/import/parse-file', form);
      setParsed(res);
      setMapping(res.mapping);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setReading(false);
    }
  };

  const doImport = async () => {
    if (importing || !preview || preview.summary.readyToImport === 0) return;
    setImporting(true);
    try {
      const res = await api.post<ImportResponse>('/employee-master/import', { ...body, fileName: parsed?.fileName ?? null });
      setResult(res);
      setConfirmOpen(false);
      toast.success(res.message);
      onImported();
      void loadHistory();
    } catch (e) {
      const msg = errorMessage(e);
      setError(msg);
      toast.error(msg);
      setConfirmOpen(false);
    } finally {
      setImporting(false);
    }
  };

  const reset = () => {
    setParsed(null); setMapping(null); setPreview(null); setResult(null); setError(''); setShow('all'); setMatches({}); setRestoreRemoved(false);
    if (fileInput.current) fileInput.current.value = '';
  };

  const download = async (path: string, name: string) => {
    try { await downloadFile(path, name); } catch (e) { toast.error(errorMessage(e)); }
  };

  const choose = (choices: { field: UnmatchedValue['field']; key: string; id: number | null }[]) => setMatches((prev) => {
    const next: Matches = { ...prev };
    for (const c of choices) {
      const field = { ...next[c.field] };
      if (c.id === null) delete field[c.key]; else field[c.key] = c.id;
      next[c.field] = field;
    }
    return next;
  });

  const shown = result ?? preview;
  const s = shown?.summary;
  const filtered = (shown?.rows ?? []).filter((r) =>
    show === 'all' ? true : show === 'incomplete' ? !r.complete && !['error', 'duplicate', 'exists'].includes(r.status) : ['error', 'duplicate'].includes(r.status) || r.warnings.length > 0);
  const pageRows = filtered.slice((page - 1) * PAGE, page * PAGE);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const ready = preview?.summary.readyToImport ?? 0;

  return (
    <div className="space-y-4">
      <Card className="card-pad space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink-900">Import employees from Excel</h2>
            <p className="mt-0.5 max-w-2xl text-xs text-ink-500">
              Upload an .xlsx or .csv file with the {FIELDS.length} columns ({FIELDS.map((f) => f.label).join(', ')}). Column names are matched automatically, whatever their capitals or spacing.
              Employees with missing details are still imported and listed under Unfilled Data. Missing values are left empty, never guessed.
            </p>
          </div>
          <div className="flex gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={() => void download('/employee-master/template?format=xlsx', 'bsc-employee-import-template.xlsx')}>Excel template</button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void download('/employee-master/template?format=csv', 'bsc-employee-import-template.csv')}>CSV template</button>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Excel or CSV file" hint=".xlsx or .csv, up to 2,000 employees. Save .xls files as .xlsx first.">
            <input ref={fileInput} type="file" accept=".xlsx,.xls,.csv" className="input py-1.5" disabled={reading || importing} onChange={(e) => void onFile(e.target.files?.[0] ?? null)} />
          </Field>
          <Field label="Location for rows without one" hint="Optional. Used only when the Location cell is empty.">
            <select className="input" value={defaultLocationId} disabled={!!result} onChange={(e) => setDefaultLocationId(e.target.value)}>
              <option value="">Leave Location missing</option>
              {options.locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
            </select>
          </Field>
          <Field label="Emp IDs that already exist">
            <select className="input" value={mode} disabled={!!result} onChange={(e) => setMode(e.target.value as 'skip' | 'fill')}>
              <option value="skip">Skip them (no changes)</option>
              <option value="fill">Fill their missing fields only</option>
            </select>
          </Field>
        </div>
        {reading && <p className="text-xs text-ink-500">Reading file…</p>}
        {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}

        {parsed && mapping && !result && (
          <div className="rounded-md border border-ink-200 bg-ink-50 p-3">
            <p className="mb-2 text-xs text-ink-600">
              <strong>{parsed.fileName}</strong>: {parsed.rowCount} row(s){parsed.hasHeader ? `, headers on row ${parsed.headerRow}` : ', no header row found'}. Check each field's column:
            </p>
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {FIELDS.map((f) => (
                <label key={f.key} className="text-[11px] font-medium text-ink-600">
                  {f.label}{f.key === 'employeeCode' || f.key === 'fullName' ? ' *' : ''}
                  <select className={`input mt-0.5 h-8 text-xs ${mapping[f.key] < 0 ? 'text-amber-700' : ''}`} value={mapping[f.key]}
                    onChange={(e) => setMapping({ ...mapping, [f.key]: Number(e.target.value) })}>
                    <option value={-1}>— Not in file —</option>
                    {parsed.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </div>
        )}
      </Card>

      {s && (
        <Card className="card-pad space-y-3">
          {result && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
              <p className="text-sm font-medium text-emerald-800">{result.message}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-secondary btn-sm" onClick={() => void download(`/employee-master/imports/${result.importId}/report?format=xlsx`, 'employee-import-report.xlsx')}>Download report (Excel)</button>
                <button type="button" className="btn-secondary btn-sm" onClick={() => void download(`/employee-master/imports/${result.importId}/report?format=csv`, 'employee-import-report.csv')}>CSV</button>
                {result.summary.newIncomplete + result.summary.updates + result.summary.restores > 0 && <button type="button" className="btn-primary btn-sm" onClick={onOpenUnfilled}>Open Unfilled Data</button>}
              </div>
            </div>
          )}
          {!result && (s.removedSkipped > 0 || restoreRemoved) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3">
              <p className="max-w-2xl text-sm text-ink-800">
                {restoreRemoved
                  ? <><strong>{s.restores} removed employee{s.restores === 1 ? '' : 's'} will be brought back</strong> with the details in this file, as ordinary employees with the first password. Their old attendance and history stay.</>
                  : <><strong>{s.removedSkipped} Emp ID{s.removedSkipped === 1 ? ' belongs' : 's belong'} to employees who were removed earlier.</strong> They are left out unless you bring them back.</>}
              </p>
              <button type="button" className={restoreRemoved ? 'btn-secondary btn-sm' : 'btn-primary btn-sm'} onClick={() => setRestoreRemoved(!restoreRemoved)}>
                {restoreRemoved ? 'Leave them out' : 'Bring back removed employees'}
              </button>
            </div>
          )}
          {!result && preview && preview.unmatched.length > 0 && (
            <ValueMatchPanel values={preview.unmatched} options={options} canCreate={preview.canCreate} onChoose={choose} onCreated={onOptionsChanged} />
          )}
          <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4 lg:grid-cols-9">
            {([
              ['Rows in file', s.totalRows, ''],
              [result ? 'Added' : 'To add', s.newRecords, 'text-emerald-700'],
              ['Complete', s.newComplete, ''],
              ['Incomplete', s.newIncomplete, 'text-amber-700'],
              [result ? 'Existing completed' : 'Existing to fill', s.updates, ''],
              [result ? 'Brought back' : 'To bring back', s.restores, 'text-emerald-700'],
              ['Already exist (skipped)', s.alreadyExisting, 'text-ink-500'],
              ['Duplicates in file', s.duplicatesInFile, 'text-amber-700'],
              ['Need correction', s.errors, 'text-red-700'],
            ] as [string, number, string][]).map(([label, value, tone]) => (
              <div key={label} className="rounded-md border border-ink-200 px-2 py-1.5">
                <p className={`text-lg font-semibold ${tone || 'text-ink-900'}`}>{value}</p>
                <p className="text-[10px] uppercase tracking-wide text-ink-500">{label}</p>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-md border border-ink-300 bg-ink-50 p-0.5 text-xs">
              {([['all', 'All rows'], ['incomplete', 'Incomplete'], ['problems', 'Problems & warnings']] as const).map(([v, label]) => (
                <button key={v} type="button" onClick={() => { setShow(v); setPage(1); }}
                  className={`rounded px-3 py-1 font-medium ${show === v ? 'bg-brand-700 text-white' : 'text-ink-600'}`}>{label}</button>
              ))}
            </div>
            {previewing && !result && <span className="text-xs text-ink-500">Checking rows…</span>}
          </div>
          <div className="overflow-x-auto rounded-md border border-ink-200">
            <table className="table-base min-w-[2300px]">
              <thead><tr><th>Row</th><th>Result</th>{FIELDS.map((f) => <th key={f.key}>{f.label}</th>)}</tr></thead>
              <tbody>
                {pageRows.length === 0 && <tr><td colSpan={FIELDS.length + 2}><EmptyState compact title="No rows in this view" /></td></tr>}
                {pageRows.map((r) => (
                  <tr key={r.rowNumber} className={r.status === 'error' ? 'bg-red-50/50' : undefined}>
                    <td className="text-ink-500">{r.rowNumber}</td>
                    <td className="w-[300px] min-w-[300px]">
                      <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                      {['new', 'created', 'restore', 'restored'].includes(r.status) && <Badge tone={r.complete ? 'success' : 'warning'} className="ml-1">{r.complete ? 'Complete' : 'Incomplete'}</Badge>}
                      {r.reason && <p className="mt-0.5 text-xs text-ink-600">{r.reason}</p>}
                      {r.warnings.map((w, i) => <p key={i} className="mt-0.5 text-xs text-amber-700">{w}</p>)}
                      {r.missingFields.length > 0 && !['error', 'duplicate'].includes(r.status) && (
                        <p className="mt-0.5 text-xs text-ink-500">Missing: {r.missingFields.map((k) => LABEL[k]).join(', ')}</p>
                      )}
                    </td>
                    {FIELDS.map((f) => {
                      const missing = r.missingFields.includes(f.key);
                      const raw = r.values[f.key];
                      return (
                        <td key={f.key} className={missing ? 'text-amber-700' : undefined}>
                          {raw || (!missing && !AUTO_FILLED.includes(f.key) ? <span className="text-ink-400">—</span> : missing ? <span className="text-ink-300" title="Not in the file">—</span> : <span className="text-ink-500" title="Filled from the default location, or the section's floor">auto</span>)}
                          {raw && (missing || r.hints[f.key]) && <span className="block text-[10px] text-amber-700">not used</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-xs">
              <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span>Page {page} of {pages}</span>
              <button type="button" className="btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t border-ink-100 pt-3">
            {result ? (
              <button type="button" className="btn-primary btn-sm" onClick={reset}>Import another file</button>
            ) : (
              <>
                <button type="button" className="btn-secondary btn-sm" disabled={importing} onClick={reset}>Cancel</button>
                <button type="button" className="btn-primary btn-sm" disabled={importing || previewing || ready === 0} onClick={() => setConfirmOpen(true)}>
                  {ready > 0 ? `Import ${ready} employee${ready === 1 ? '' : 's'}` : 'Nothing to import'}
                </button>
              </>
            )}
          </div>
        </Card>
      )}

      <Card className="card-pad">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-ink-800">Import history</h3>
          <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => void loadHistory()}>Refresh</button>
        </div>
        {history === null ? <p className="text-xs text-ink-500">Loading…</p> : history.length === 0 ? (
          <EmptyState compact title="No employee imports yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base min-w-[760px]">
              <thead><tr><th>When</th><th>By</th><th>File</th><th className="text-right">Rows</th><th className="text-right">Added</th><th className="text-right">Incomplete</th><th className="text-right">Completed</th><th className="text-right">Duplicates</th><th className="text-right">Skipped</th><th className="text-right">Errors</th><th>Report</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="whitespace-nowrap">{new Date(h.createdAt).toLocaleString()}</td><td>{h.createdByName ?? '—'}</td><td>{h.fileName ?? '—'}</td>
                    <td className="text-right">{h.totalRows}</td><td className="text-right font-semibold">{h.created}</td><td className="text-right">{h.incomplete}</td>
                    <td className="text-right">{h.updated}</td><td className="text-right">{h.duplicates}</td><td className="text-right">{h.skipped}</td><td className="text-right">{h.errors}</td>
                    <td><button type="button" className="text-brand-700 hover:underline" onClick={() => void download(`/employee-master/imports/${h.id}/report?format=xlsx`, `employee-import-${h.id}-report.xlsx`)}>Download</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirmOpen}
        title="Import employees?"
        description={preview ? `${preview.summary.newRecords} employee(s) will be added (${preview.summary.newIncomplete} with missing details)${preview.summary.updates ? ` and ${preview.summary.updates} existing employee(s) will have empty fields filled` : ''}${preview.summary.restores ? `, and ${preview.summary.restores} removed employee(s) will be brought back` : ''}. Existing values are never overwritten.` : undefined}
        confirmLabel="Import"
        tone="brand"
        busy={importing}
        onConfirm={() => void doImport()}
        onClose={() => setConfirmOpen(false)}
      />
    </div>
  );
}
