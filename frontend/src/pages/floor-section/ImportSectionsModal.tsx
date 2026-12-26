import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Field, Modal } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { MasterData } from './types';

/**
 * Import Sections. Every entry is previewed by the server (duplicates inside the
 * list, sections that already exist, invalid rows) before anything is saved, and
 * the server checks everything again when Import is pressed. Only rows marked
 * Ready are inserted.
 */

type Status = 'ready' | 'exists' | 'duplicate' | 'invalid' | 'needs_correction' | 'imported';
type Source = 'paste' | 'file' | 'master';

interface RowInput { rowNumber: number; name: string; code?: string; floor?: string; department?: string }
interface PreviewRow {
  rowNumber: number; name: string; code: string | null; floorId: number | null; floorName: string;
  departmentId: number | null; departmentName: string | null; status: Status; reason: string | null; existingSectionId: number | null;
}
interface Summary {
  totalEntries: number; validEntries: number; uniqueEntries: number; alreadyExisting: number;
  duplicatesInUpload: number; invalid: number; needsCorrection: number; readyToImport: number;
}
interface PreviewResponse { rows: PreviewRow[]; summary: Summary }
interface ImportResponse extends PreviewResponse { insertedCount: number; message: string; batchId: number }
interface ParsedFile {
  fileName: string; hasHeader: boolean; headers: string[]; rows: string[][]; rowCount: number;
  mapping: { name: number; code: number; floor: number; department: number };
}
interface HistoryRow {
  id: number; createdAt: string; createdByName: string | null; locationCode: string | null; floor: string;
  source: string; fileName: string | null; totalEntries: number; alreadyExisting: number; duplicatesInUpload: number; invalid: number; insertedCount: number;
}

const STATUS_META: Record<Status, { label: string; tone: string }> = {
  ready: { label: 'Ready to Import', tone: 'success' },
  imported: { label: 'Imported', tone: 'success' },
  exists: { label: 'Already Exists', tone: 'neutral' },
  duplicate: { label: 'Duplicate in Upload', tone: 'warning' },
  invalid: { label: 'Invalid', tone: 'danger' },
  needs_correction: { label: 'Requires Correction', tone: 'danger' },
};

/** "NAME", "NAME\tFLOOR", "NAME, CODE", or "NAME, CODE, FLOOR" per line; blank lines are ignored. */
function parsePaste(text: string): RowInput[] {
  const rows: RowInput[] = [];
  const floorRe = /^(0F|GF|1F|2F|3F|FF|SF|TF|STORE|GROUND FLOOR|FIRST FLOOR|SECOND FLOOR|THIRD FLOOR)$/i;
  text.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed.includes('\t')) {
      const parts = trimmed.split('\t').map((p) => p.trim());
      if (i === 0 && /^(sections?|section name|name)$/i.test(parts[0])) return;
      rows.push({
        rowNumber: i + 1,
        name: parts[0],
        floor: parts[1] || undefined,
        code: parts[2] || undefined,
      });
      return;
    }
    const parts = trimmed.split(',').map((p) => p.trim());
    if (i === 0 && /^(sections?|section name|name)$/i.test(parts[0])) return;
    if (parts.length >= 3) {
      rows.push({ rowNumber: i + 1, name: parts[0], code: parts[1] || undefined, floor: parts[2] || undefined });
    } else if (parts.length === 2 && floorRe.test(parts[1])) {
      rows.push({ rowNumber: i + 1, name: parts[0], floor: parts[1] });
    } else {
      rows.push({ rowNumber: i + 1, name: parts[0], code: parts[1] || undefined });
    }
  });
  return rows;
}

export function ImportSectionsModal({
  open,
  data,
  onClose,
  onImported,
}: {
  open: boolean;
  data: MasterData;
  onClose: () => void;
  onImported: () => void;
}) {
  const toast = useToast();
  const activeLocations = useMemo(() => data.locations.filter((l) => l.isActive), [data.locations]);
  const [locationId, setLocationId] = useState<string>(() => (activeLocations[0] ? String(activeLocations[0].id) : ''));
  const [floor, setFloor] = useState<string>('all');
  const [departmentId, setDepartmentId] = useState<string>('');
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
  const [masterCount, setMasterCount] = useState<number | null>(null);
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const previewSeq = useRef(0);
  const importLock = useRef(false);

  const location = activeLocations.find((l) => String(l.id) === locationId) ?? null;
  const floorOptions = useMemo(
    () => data.floors.filter((f) => f.isActive && (f.locationId === null || String(f.locationId) === locationId)),
    [data.floors, locationId],
  );
  const deptOptions = useMemo(
    () => data.departments.filter((d) => d.isActive && (d.locationId === null || String(d.locationId) === locationId)),
    [data.departments, locationId],
  );

  useEffect(() => {
    api.get<{ count: number }>('/store-org/sections/import/approved-master').then((r) => setMasterCount(r.count)).catch(() => setMasterCount(null));
  }, []);

  // Rows from the active source, with the user's corrections and removals applied.
  const rows: RowInput[] = useMemo(() => {
    let base: RowInput[] = [];
    if (mode === 'paste') base = parsePaste(textInput);
    else if (parsed && mapping) {
      const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
      base = parsed.rows.map((r, i) => ({
        rowNumber: i + (parsed.hasHeader ? 2 : 1), // the row number shown in Excel
        name: at(r, mapping.name), code: at(r, mapping.code) || undefined,
        floor: at(r, mapping.floor) || undefined, department: at(r, mapping.department) || undefined,
      }));
    }
    return base
      .filter((r) => !edits[r.rowNumber]?.removed)
      .map((r) => ({ ...r, ...(edits[r.rowNumber]?.name !== undefined ? { name: edits[r.rowNumber].name! } : {}), ...(edits[r.rowNumber]?.code !== undefined ? { code: edits[r.rowNumber].code } : {}) }));
  }, [mode, textInput, parsed, mapping, edits]);

  const scope = useMemo(() => ({
    locationId: Number(locationId),
    floor: floor === 'all' || floor === 'unassigned' ? floor : Number(floor),
    departmentId: departmentId ? Number(departmentId) : null,
  }), [locationId, floor, departmentId]);

  // Server preview, refreshed shortly after every change.
  const runPreview = useCallback(async () => {
    const seq = ++previewSeq.current;
    if (!locationId || rows.length === 0) { setPreview(null); setPreviewing(false); return; }
    setPreviewing(true);
    try {
      const res = await api.post<PreviewResponse>('/store-org/sections/import/preview', { ...scope, rows });
      if (seq === previewSeq.current) { setPreview(res); setError(''); }
    } catch (e) {
      if (seq === previewSeq.current) { setPreview(null); setError(errorMessage(e)); }
    } finally {
      if (seq === previewSeq.current) setPreviewing(false);
    }
  }, [locationId, rows, scope]);

  useEffect(() => {
    if (result) return;
    const t = window.setTimeout(() => void runPreview(), 400);
    return () => window.clearTimeout(t);
  }, [runPreview, result]);

  const resetInput = () => { setEdits({}); setResult(null); setError(''); };

  const loadMaster = async () => {
    try {
      const res = await api.get<{ sections: string[]; items?: Array<{ name: string; floor: string }>; count: number }>('/store-org/sections/import/approved-master');
      setMode('paste');
      setSource('master');
      setTextInput(
        res.items?.length
          ? res.items.map((it) => `${it.name}\t${it.floor}`).join('\n')
          : res.sections.join('\n'),
      );
      setMasterCount(res.count);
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
      const res = await api.post<ParsedFile>('/store-org/sections/import/parse-file', form);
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
      const res = await api.post<ImportResponse>('/store-org/sections/import', {
        ...scope, rows, source: mode === 'file' ? 'file' : source, fileName: mode === 'file' ? parsed?.fileName ?? null : null,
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

  const loadHistory = async () => {
    try {
      const res = await api.get<{ batches: HistoryRow[] }>(`/store-org/sections/import/history${locationId ? `?locationId=${locationId}` : ''}`);
      setHistory(res.batches);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const shown = result ?? preview;
  const s = shown?.summary;
  const tableRows = (shown?.rows ?? []).filter((r) => !onlyProblems || !['ready', 'imported'].includes(r.status));
  const ready = preview?.summary.readyToImport ?? 0;
  const editable = !result && !importing;

  return (
    <Modal open={open} onClose={() => !importing && onClose()} title="Import Sections" size="xl">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Store Location *">
            <select className="input" value={locationId} disabled={!editable}
              onChange={(e) => { setLocationId(e.target.value); setFloor('all'); setDepartmentId(''); resetInput(); }}>
              {activeLocations.length === 0 && <option value="">No store you can manage</option>}
              {activeLocations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
            </select>
          </Field>
          <Field label="Target Floor *" hint={floor === 'all' ? 'Uses the Floor column of a file; rows without one go to Unassigned.' : undefined}>
            <select className="input" value={floor} disabled={!editable} onChange={(e) => { setFloor(e.target.value); resetInput(); }}>
              <option value="all">All Floors (match Floor column)</option>
              <option value="unassigned">Unassigned Floor</option>
              {floorOptions.map((f) => <option key={f.id} value={f.id}>{f.name}{f.locationId === null ? ' (shared)' : ''}</option>)}
            </select>
          </Field>
          <Field label="Department (Optional)">
            <select className="input" value={departmentId} disabled={!editable} onChange={(e) => { setDepartmentId(e.target.value); resetInput(); }}>
              <option value="">None</option>
              {deptOptions.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
            </select>
          </Field>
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
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary btn-sm" disabled={!editable || !locationId} onClick={() => void loadMaster()}>
              Load {masterCount ?? ''} BSC Sections
            </button>
            <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => void (history ? setHistory(null) : loadHistory())}>
              {history ? 'Hide history' : 'Import history'}
            </button>
          </div>
        </div>

        {history && (
          <div className="max-h-48 overflow-auto rounded-md border border-ink-200">
            <table className="table-base text-xs">
              <thead><tr><th>When</th><th>By</th><th>Store</th><th>Floor</th><th>Source</th><th className="text-right">Entries</th><th className="text-right">Existing</th><th className="text-right">Duplicates</th><th className="text-right">Invalid</th><th className="text-right">Imported</th></tr></thead>
              <tbody>
                {history.length === 0 && <tr><td colSpan={10} className="text-center text-ink-500">No imports yet.</td></tr>}
                {history.map((h) => (
                  <tr key={h.id}>
                    <td>{new Date(h.createdAt).toLocaleString()}</td><td>{h.createdByName ?? '—'}</td><td>{h.locationCode ?? '—'}</td><td>{h.floor}</td>
                    <td>{h.source === 'master' ? 'BSC master' : h.source === 'file' ? (h.fileName ?? 'File') : 'Pasted'}</td>
                    <td className="text-right">{h.totalEntries}</td><td className="text-right">{h.alreadyExisting}</td><td className="text-right">{h.duplicatesInUpload}</td>
                    <td className="text-right">{h.invalid}</td><td className="text-right font-semibold">{h.insertedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {mode === 'paste' ? (
          <Field label={`Section Names (${rows.length} entr${rows.length === 1 ? 'y' : 'ies'})`} hint="One section per line. Optional code after a comma, e.g. MENS READYMADE, SEC-MENS">
            <textarea className="input min-h-[160px] font-mono text-xs" value={textInput} disabled={!editable}
              onChange={(e) => { setTextInput(e.target.value); setSource('paste'); setEdits({}); }}
              placeholder={'ARTIMIX SECTION\nCOTTON SAREES GF\nMENS READYMADE'} />
          </Field>
        ) : (
          <div className="space-y-3">
            <Field label="Excel (.xlsx) or CSV (.csv) File" hint="Columns: Section Name, and optional Code, Floor and Department. Old .xls files must be saved as .xlsx or CSV first.">
              <input type="file" accept=".xlsx,.xls,.csv" className="input py-1.5" disabled={!editable || fileBusy}
                onChange={(e) => void onFile(e.target.files?.[0] ?? null)} />
            </Field>
            {fileBusy && <p className="text-xs text-ink-500">Reading file…</p>}
            {parsed && mapping && (
              <div className="grid gap-2 rounded-md border border-ink-200 bg-ink-50 p-3 sm:grid-cols-4">
                {([['name', 'Section name *'], ['code', 'Code'], ['floor', 'Floor'], ['department', 'Department']] as const).map(([key, label]) => (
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
            <div className="grid grid-cols-2 gap-2 text-center text-xs sm:grid-cols-4 lg:grid-cols-8">
              {([
                ['Total entries', s.totalEntries], ['Valid', s.validEntries], ['Unique', s.uniqueEntries], ['Already existing', s.alreadyExisting],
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
              <table className="table-base min-w-[760px] text-xs">
                <thead className="sticky top-0 bg-white">
                  <tr><th>Row</th><th>Section Name</th><th>Section Code</th><th>Store</th><th>Floor</th><th>Department</th><th>Import Status</th>{editable && <th />}</tr>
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
                            <input className="input h-7 text-xs" defaultValue={r.name} aria-label={`Section name, row ${r.rowNumber}`}
                              onBlur={(e) => setEdits((x) => ({ ...x, [r.rowNumber]: { ...x[r.rowNumber], name: e.target.value } }))} />
                          ) : r.name || <span className="text-ink-400">(blank)</span>}
                        </td>
                        <td>
                          {fixable ? (
                            <input className="input h-7 w-28 text-xs" defaultValue={r.code ?? ''} placeholder="auto" aria-label={`Section code, row ${r.rowNumber}`}
                              onBlur={(e) => setEdits((x) => ({ ...x, [r.rowNumber]: { ...x[r.rowNumber], code: e.target.value } }))} />
                          ) : r.code ?? <span className="text-ink-400">auto</span>}
                        </td>
                        <td>{location?.code ?? '—'}</td>
                        <td>{r.floorName}</td>
                        <td>{r.departmentName ?? 'None'}</td>
                        <td>
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          {r.reason && <p className="mt-0.5 text-[10px] text-ink-500">{r.reason}</p>}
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
                {importing ? 'Importing…' : ready > 0 ? `Import ${ready} Section${ready === 1 ? '' : 's'}` : 'Import Sections'}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
