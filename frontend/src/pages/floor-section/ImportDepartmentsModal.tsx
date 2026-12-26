import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Field, Modal } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { MasterData } from './types';

/**
 * Import Departments. Each entry carries a name and, optionally, a code, floor and
 * description. The server previews every entry (duplicates inside the list,
 * departments that already exist, invalid rows) before anything is saved and
 * checks everything again on Import. Only rows marked Ready are inserted.
 */

type Status = 'ready' | 'exists' | 'duplicate' | 'invalid' | 'needs_correction' | 'imported';
type Source = 'paste' | 'file' | 'master';

interface RowInput { rowNumber: number; name: string; code?: string; floor?: string; description?: string }
interface PreviewRow {
  rowNumber: number; name: string; code: string | null; floorId: number | null; floorName: string | null;
  description: string | null; status: Status; reason: string | null; note: string | null;
}
interface Summary {
  totalEntries: number; validEntries: number; uniqueEntries: number; alreadyExisting: number;
  duplicatesInUpload: number; invalid: number; needsCorrection: number; readyToImport: number;
}
interface PreviewResponse { rows: PreviewRow[]; summary: Summary }
interface ImportResponse extends PreviewResponse { insertedCount: number; message: string }
interface ParsedFile {
  fileName: string; hasHeader: boolean; headers: string[]; rows: string[][]; rowCount: number;
  mapping: { name: number; code: number; floor: number; description: number };
}
interface StandardDept { name: string; floor: string | null; description: string }

const STATUS_META: Record<Status, { label: string; tone: string }> = {
  ready: { label: 'Ready to Import', tone: 'success' },
  imported: { label: 'Imported', tone: 'success' },
  exists: { label: 'Already Exists', tone: 'neutral' },
  duplicate: { label: 'Duplicate in List', tone: 'warning' },
  invalid: { label: 'Invalid', tone: 'danger' },
  needs_correction: { label: 'Requires Correction', tone: 'danger' },
};

/**
 * One department per line. Tab-separated (pasted from Excel): Name, Floor, Description, Code.
 * Otherwise "Name | Floor | Description" or "Name, Code". Blank lines are ignored.
 */
function parsePaste(text: string): RowInput[] {
  const rows: RowInput[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const sep = trimmed.includes('\t') ? '\t' : trimmed.includes('|') ? '|' : null;
    if (sep) {
      const [name, floor, description, code] = trimmed.split(sep).map((p) => p.trim());
      if (i === 0 && /^(departments?|department name|name)$/i.test(name)) return;
      rows.push({ rowNumber: i + 1, name, floor: floor || undefined, description: description || undefined, code: code || undefined });
      return;
    }
    const [name, code] = trimmed.split(',').map((p) => p.trim());
    if (i === 0 && /^(departments?|department name|name)$/i.test(name)) return;
    rows.push({ rowNumber: i + 1, name, code: code || undefined });
  });
  return rows;
}

export function ImportDepartmentsModal({
  data,
  canGlobal,
  onClose,
  onImported,
}: {
  data: MasterData;
  canGlobal: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const toast = useToast();
  const activeLocations = useMemo(() => data.locations.filter((l) => l.isActive), [data.locations]);
  const [locationId, setLocationId] = useState<string>(() => (activeLocations[0] ? String(activeLocations[0].id) : ''));
  const [mode, setMode] = useState<'paste' | 'file'>('paste');
  const [source, setSource] = useState<Source>('paste');
  const [textInput, setTextInput] = useState('');
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [mapping, setMapping] = useState<ParsedFile['mapping'] | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [edits, setEdits] = useState<Record<number, { name?: string; code?: string; removed?: boolean }>>({});
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResponse | null>(null);
  const [error, setError] = useState('');
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [standardCount, setStandardCount] = useState<number | null>(null);
  const previewSeq = useRef(0);
  const importLock = useRef(false);

  const location = activeLocations.find((l) => String(l.id) === locationId) ?? null;
  const scopeLocationId = locationId === 'global' ? null : Number(locationId);
  const floorHint = useMemo(
    () => data.floors
      .filter((f) => f.isActive && (f.locationId === null || String(f.locationId) === locationId))
      .map((f) => f.code || f.name)
      .join(', '),
    [data.floors, locationId],
  );

  useEffect(() => {
    api.get<{ count: number }>('/store-org/departments/import/standard').then((r) => setStandardCount(r.count)).catch(() => setStandardCount(null));
  }, []);

  const rows: RowInput[] = useMemo(() => {
    let base: RowInput[] = [];
    if (mode === 'paste') base = parsePaste(textInput);
    else if (parsed && mapping) {
      const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
      base = parsed.rows.map((r, i) => ({
        rowNumber: i + (parsed.hasHeader ? 2 : 1),
        name: at(r, mapping.name), code: at(r, mapping.code) || undefined,
        floor: at(r, mapping.floor) || undefined, description: at(r, mapping.description) || undefined,
      }));
    }
    return base
      .filter((r) => !edits[r.rowNumber]?.removed)
      .map((r) => ({
        ...r,
        ...(edits[r.rowNumber]?.name !== undefined ? { name: edits[r.rowNumber].name! } : {}),
        ...(edits[r.rowNumber]?.code !== undefined ? { code: edits[r.rowNumber].code } : {}),
      }));
  }, [mode, textInput, parsed, mapping, edits]);

  const runPreview = useCallback(async () => {
    const seq = ++previewSeq.current;
    if (!locationId || rows.length === 0) { setPreview(null); setPreviewing(false); return; }
    setPreviewing(true);
    try {
      const res = await api.post<PreviewResponse>('/store-org/departments/import/preview', { locationId: scopeLocationId, rows });
      if (seq === previewSeq.current) { setPreview(res); setError(''); }
    } catch (e) {
      if (seq === previewSeq.current) { setPreview(null); setError(errorMessage(e)); }
    } finally {
      if (seq === previewSeq.current) setPreviewing(false);
    }
  }, [locationId, rows, scopeLocationId]);

  useEffect(() => {
    if (result) return;
    const t = window.setTimeout(() => void runPreview(), 400);
    return () => window.clearTimeout(t);
  }, [runPreview, result]);

  const resetInput = () => { setEdits({}); setResult(null); setError(''); };

  const loadStandard = async () => {
    try {
      const res = await api.get<{ items: StandardDept[]; count: number }>('/store-org/departments/import/standard');
      setMode('paste');
      setSource('master');
      setTextInput(res.items.map((d) => `${d.name}\t${d.floor ?? ''}\t${d.description}`).join('\n'));
      setStandardCount(res.count);
      resetInput();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const onFile = async (file: File | null) => {
    resetInput();
    setParsed(null);
    setMapping(null);
    if (!file) return;
    setFileBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api.post<ParsedFile>('/store-org/departments/import/parse-file', form);
      setParsed(res);
      setMapping(res.mapping);
      setSource('file');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setFileBusy(false);
    }
  };

  const doImport = async () => {
    if (importLock.current || !preview || preview.summary.readyToImport === 0) return;
    importLock.current = true;
    setImporting(true);
    setError('');
    try {
      const res = await api.post<ImportResponse>('/store-org/departments/import', {
        locationId: scopeLocationId, rows, source: mode === 'file' ? 'file' : source, fileName: mode === 'file' ? parsed?.fileName ?? null : null,
      });
      setResult(res);
      if (res.insertedCount > 0) {
        toast.success(res.message);
        announceStructureChange();
        onImported();
      } else {
        toast.info(res.message);
      }
    } catch (e) {
      setError(errorMessage(e));
      toast.error(errorMessage(e));
    } finally {
      setImporting(false);
      importLock.current = false;
    }
  };

  const shown = result ?? preview;
  const s = shown?.summary;
  const tableRows = (shown?.rows ?? []).filter((r) => !onlyProblems || !['ready', 'imported'].includes(r.status));
  const ready = preview?.summary.readyToImport ?? 0;
  const editable = !result && !importing;
  const storeLabel = locationId === 'global' ? 'All / Global' : location?.code ?? '—';

  return (
    <Modal open onClose={() => !importing && onClose()} title="Import Departments" size="xl">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Store Location *" hint={locationId === 'global' ? 'Global departments are shared by every store.' : 'Codes are generated with the store prefix, e.g. BEL-ACCOUNTS.'}>
            <select className="input" value={locationId} disabled={!editable}
              onChange={(e) => { setLocationId(e.target.value); resetInput(); }}>
              {activeLocations.length === 0 && !canGlobal && <option value="">No store you can manage</option>}
              {activeLocations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
              {canGlobal && <option value="global">All / Global (every store)</option>}
            </select>
          </Field>
          <div className="rounded-md border border-ink-200 bg-ink-50 px-3 py-2 text-[11px] leading-relaxed text-ink-600">
            <p className="font-semibold text-ink-700">Details you can import per department</p>
            <p>Name (required) · Floor · Description · Code (auto if blank)</p>
            <p>Floors in this store: {floorHint || 'none yet'}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 pb-2">
          <div className="inline-flex rounded-md border border-ink-300 bg-ink-50 p-0.5 text-xs">
            {(['paste', 'file'] as const).map((m) => (
              <button key={m} type="button" disabled={!editable}
                onClick={() => { setMode(m); resetInput(); }}
                className={`rounded px-3 py-1 font-medium ${mode === m ? 'bg-brand-700 text-white' : 'text-ink-600'}`}>
                {m === 'paste' ? 'Paste / Quick List' : 'Upload Excel / CSV'}
              </button>
            ))}
          </div>
          <button type="button" className="btn-secondary btn-sm" disabled={!editable || !locationId} onClick={() => void loadStandard()}>
            Load {standardCount ?? ''} Standard BSC Departments
          </button>
        </div>

        {mode === 'paste' ? (
          <Field
            label={`Departments (${rows.length} entr${rows.length === 1 ? 'y' : 'ies'})`}
            hint="One per line. Paste from Excel (Name, Floor, Description, Code columns), or type Name | Floor | Description, or Name, Code."
          >
            <textarea className="input min-h-[160px] font-mono text-xs" value={textInput} disabled={!editable}
              onChange={(e) => { setTextInput(e.target.value); setSource('paste'); setEdits({}); }}
              placeholder={'1F – SAREES | 1F | Pure silk and fancy sarees\nACCOUNTS | | Accounts and finance\nBILLERS, BEL-BILL'} />
          </Field>
        ) : (
          <div className="space-y-3">
            <Field label="Excel (.xlsx) or CSV (.csv) File" hint="Columns: Department Name, and optional Floor, Description and Code. Old .xls files must be saved as .xlsx or CSV first.">
              <input type="file" accept=".xlsx,.xls,.csv" className="input py-1.5" disabled={!editable || fileBusy}
                onChange={(e) => void onFile(e.target.files?.[0] ?? null)} />
            </Field>
            {fileBusy && <p className="text-xs text-ink-500">Reading file…</p>}
            {parsed && mapping && (
              <div className="grid gap-2 rounded-md border border-ink-200 bg-ink-50 p-3 sm:grid-cols-4">
                {([['name', 'Department name *'], ['floor', 'Floor'], ['description', 'Description'], ['code', 'Code']] as const).map(([key, label]) => (
                  <Field key={key} label={label}>
                    <select className="input h-8 text-xs" value={mapping[key]} disabled={!editable}
                      onChange={(e) => { setMapping({ ...mapping, [key]: Number(e.target.value) }); setEdits({}); }}>
                      {key !== 'name' && <option value={-1}>— Not used —</option>}
                      {parsed.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
                    </select>
                  </Field>
                ))}
                <p className="text-[11px] text-ink-500 sm:col-span-4">{parsed.fileName}: {parsed.rowCount} data row(s). Match each field to a column of your file.</p>
              </div>
            )}
          </div>
        )}

        {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}

        {s && (
          <div className="space-y-2">
            {result && (
              <p className={`rounded-md border px-3 py-2 text-sm font-medium ${result.insertedCount > 0 ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-ink-200 bg-ink-50 text-ink-700'}`}>
                {result.message}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 text-center text-xs sm:grid-cols-4 lg:grid-cols-7">
              {([
                ['Total entries', s.totalEntries], ['Unique', s.uniqueEntries], ['Already existing', s.alreadyExisting],
                ['Duplicates in list', s.duplicatesInUpload], ['Invalid', s.invalid + s.needsCorrection],
                [result ? 'Imported' : 'New, ready to import', result ? result.insertedCount : s.readyToImport],
              ] as [string, number][]).map(([label, value]) => (
                <div key={label} className="rounded-md border border-ink-200 px-2 py-1.5">
                  <p className="text-base font-semibold text-ink-900">{value}</p>
                  <p className="text-[10px] uppercase tracking-wide text-ink-500">{label}</p>
                </div>
              ))}
              <label className="flex items-center justify-center gap-1.5 rounded-md border border-ink-200 px-2 py-1.5 text-[11px] text-ink-600">
                <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Only not-ready rows
              </label>
            </div>
            <div className="max-h-72 overflow-auto rounded-md border border-ink-200">
              <table className="table-base min-w-[860px] text-xs">
                <thead className="sticky top-0 bg-white">
                  <tr><th>Row</th><th>Department Name</th><th>Code</th><th>Store</th><th>Floor</th><th>Description</th><th>Import Status</th>{editable && <th />}</tr>
                </thead>
                <tbody>
                  {tableRows.map((r) => {
                    const fixable = editable && (r.status === 'invalid' || r.status === 'needs_correction');
                    const meta = STATUS_META[r.status];
                    return (
                      <tr key={r.rowNumber}>
                        <td className="text-ink-500">{r.rowNumber}</td>
                        <td>
                          {fixable ? (
                            <input className="input h-7 text-xs" defaultValue={r.name} aria-label={`Department name, row ${r.rowNumber}`}
                              onBlur={(e) => setEdits((x) => ({ ...x, [r.rowNumber]: { ...x[r.rowNumber], name: e.target.value } }))} />
                          ) : r.name || <span className="text-ink-400">(blank)</span>}
                        </td>
                        <td>
                          {fixable ? (
                            <input className="input h-7 w-28 text-xs" defaultValue={r.code ?? ''} placeholder="auto" aria-label={`Department code, row ${r.rowNumber}`}
                              onBlur={(e) => setEdits((x) => ({ ...x, [r.rowNumber]: { ...x[r.rowNumber], code: e.target.value } }))} />
                          ) : r.code ?? <span className="text-ink-400">auto</span>}
                        </td>
                        <td>{storeLabel}</td>
                        <td>{r.floorName ?? <span className="text-ink-400">—</span>}</td>
                        <td className="max-w-[220px] truncate" title={r.description ?? ''}>{r.description ?? <span className="text-ink-400">—</span>}</td>
                        <td>
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          {r.reason && <p className="mt-0.5 text-[10px] text-ink-500">{r.reason}</p>}
                          {r.note && <p className="mt-0.5 text-[10px] text-amber-700">{r.note}</p>}
                        </td>
                        {editable && (
                          <td>
                            <button type="button" className="text-ink-400 hover:text-red-600" title="Remove this row" aria-label={`Remove row ${r.rowNumber}`}
                              onClick={() => setEdits((x) => ({ ...x, [r.rowNumber]: { ...x[r.rowNumber], removed: true } }))}>✕</button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-3">
          {previewing && !result && <span className="mr-auto text-xs text-ink-500">Checking entries…</span>}
          {result ? (
            <>
              <button type="button" className="btn-secondary btn-sm" onClick={() => { setResult(null); setTextInput(''); setParsed(null); setMapping(null); setEdits({}); }}>
                Import more
              </button>
              <button type="button" className="btn-primary btn-sm" onClick={onClose}>Done</button>
            </>
          ) : (
            <>
              <button type="button" className="btn-secondary btn-sm" disabled={importing} onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary btn-sm" disabled={importing || previewing || ready === 0 || !locationId} onClick={() => void doImport()}>
                {importing ? 'Importing…' : ready > 0 ? `Import ${ready} Department${ready === 1 ? '' : 's'}` : 'Import Departments'}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
