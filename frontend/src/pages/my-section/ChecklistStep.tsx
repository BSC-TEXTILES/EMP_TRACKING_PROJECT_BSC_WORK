import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { cx, formatDateTime, todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';

interface Check { id: number; title: string; active: boolean; done: boolean; note: string | null; markedBy: string | null }
interface Day { date: string; submission: { at: string; by: string; remarks: string | null } | null; canMark: boolean; usual: string[]; items: Check[] }

/** The head's own list of things to look at every day. Another day can be read, only today is ticked. */
export function ChecklistStep({ unit, date }: { unit: { id: number }; date: string }) {
  const { toast } = useToast();
  const url = `/my-unit/${unit.id}/checklist`;
  const [day, setDay] = useState<Day | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | 'add' | null>(null);
  const [title, setTitle] = useState('');
  const [editing, setEditing] = useState<Check | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [saving, setSaving] = useState('');
  const load = useCallback(async () => {
    try { setDay(await api.get<Day>(`${url}?date=${date}`)); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [url, date]);
  useEffect(() => { void load(); }, [load]);

  const run = async (what: number | 'add', work: () => Promise<unknown>) => {
    setBusy(what);
    try { await work(); await load(); return true; } catch (err) { toast(`Not saved. ${errorMessage(err)}`, 'error'); return false; } finally { setBusy(null); }
  };
  const add = async (titles: string[]) => { if (await run('add', () => api.post(url, { titles }))) setTitle(''); };

  const download = async (format: 'pdf' | 'xlsx') => {
    setSaving(format);
    try { await downloadFile(`${url}/export?date=${date}&format=${format}`, `checklist-${date}.${format}`); } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(''); }
  };

  if (error && !day) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>;
  if (!day) return <div className="card p-4"><Skeleton lines={6} /></div>;
  const done = day.items.filter((i) => i.done).length;
  const isToday = date === todayDateString();
  return (
    <>
      {day.items.length > 0 && <p className="text-sm font-semibold text-ink-900" aria-live="polite">{done} of {day.items.length} done</p>}
      {day.items.length > 0 && (day.submission || !isToday) && (
        <div className="card space-y-3 p-4">
          <p className="text-sm text-ink-800">{day.submission ? <><strong className="font-semibold text-emerald-800">Submitted</strong> by {day.submission.by}, {formatDateTime(day.submission.at)}</> : 'This day was not submitted.'}</p>
          {day.submission?.remarks && <p className="whitespace-pre-line break-words text-sm text-ink-700">{day.submission.remarks}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-primary min-h-12" disabled={saving !== ''} onClick={() => void download('pdf')}><Icon name="download" size={18} /> {saving === 'pdf' ? 'Making…' : 'PDF'}</button>
            <button type="button" className="btn-secondary min-h-12" disabled={saving !== ''} onClick={() => void download('xlsx')}><Icon name="download" size={18} /> {saving === 'xlsx' ? 'Making…' : 'Excel'}</button>
          </div>
          {day.submission && isToday && <button type="button" className="btn-ghost -ml-3 min-h-11" disabled={busy !== null} onClick={() => void run('add', () => api.post(`${url}/reopen`, {}))}>Open again to change it</button>}
        </div>
      )}
      {day.items.length === 0 ? (
        <div className="card">
          <EmptyState title={day.canMark ? 'Your checklist is empty' : 'Nothing was ticked on this day'} description={day.canMark ? 'Start with the usual list and change it, or write your own lines below.' : undefined}
            action={day.canMark && day.usual.length > 0 ? <button type="button" className="btn-primary min-h-12" disabled={busy !== null} onClick={() => void add(day.usual)}>Use the usual list ({day.usual.length} lines)</button> : undefined} />
        </div>
      ) : (
        <ul className="card divide-y divide-ink-100">
          {day.items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 p-3.5">
              <button type="button" aria-pressed={i.done} aria-label={i.done ? `Mark ${i.title} not done yet` : `Mark ${i.title} done`} disabled={!day.canMark || !i.active || busy === i.id}
                onClick={() => void run(i.id, () => api.put(`${url}/${i.id}/mark`, { done: !i.done }))}
                className={cx('flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2', i.done ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-ink-400 text-transparent active:bg-ink-100')}>
                <Icon name="check" size={22} />
              </button>
              <div className="min-w-0 flex-1">
                <p className={cx('break-words text-base font-medium', i.done ? 'text-ink-600' : 'text-ink-900')}>{i.title}</p>
                {i.done && i.markedBy && <p className="text-xs text-ink-600">{i.markedBy}</p>}
              </div>
              {day.canMark && i.active && <button type="button" className="btn-ghost min-h-11 shrink-0" aria-label={`Change ${i.title}`} onClick={() => setEditing(i)}>Edit</button>}
            </li>
          ))}
        </ul>
      )}
      {day.canMark && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void add([title]); }}>
          <input className="input h-12 min-w-0 flex-1 text-base" minLength={2} maxLength={160} placeholder="Add a line to your checklist" aria-label="New line" value={title} onChange={(e) => setTitle(e.target.value)} />
          <button type="submit" className="btn-primary min-h-12 shrink-0" disabled={busy !== null || title.trim().length < 2}>Add</button>
        </form>
      )}
      {day.canMark && day.items.length > 0 && <button type="button" className="btn-primary min-h-12 w-full" onClick={() => setSubmitting(true)}>Submit checklist</button>}
      {submitting && <SubmitDay open={day.items.length - done} busy={busy !== null} onClose={() => setSubmitting(false)} onSubmit={async (remarks) => { if (await run('add', () => api.post(`${url}/submit`, { remarks }))) setSubmitting(false); }} />}
      {editing && <EditLine item={editing} onClose={() => setEditing(null)} onSave={async (change) => { const id = editing.id; setEditing(null); await run(id, () => api.patch(`${url}/${id}`, change)); }} />}
    </>
  );
}

function SubmitDay({ open, busy, onClose, onSubmit }: { open: number; busy: boolean; onClose: () => void; onSubmit: (remarks: string | null) => Promise<void> }) {
  const [remarks, setRemarks] = useState('');
  return (
    <Modal open size="sm" onClose={onClose} title="Submit today's checklist?" description="Afterwards you can download the report as PDF or Excel.">
      <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void onSubmit(remarks.trim() || null); }}>
        {open > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{open} {open === 1 ? 'line is' : 'lines are'} not ticked. The report shows {open === 1 ? 'it' : 'them'} as not done.</p>}
        <Field label="Remarks (optional)"><textarea className="input min-h-24" maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Back</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit'}</button>
        </div>
      </form>
    </Modal>
  );
}

function EditLine({ item, onClose, onSave }: { item: Check; onClose: () => void; onSave: (change: { title?: string; active?: boolean }) => Promise<void> }) {
  const [title, setTitle] = useState(item.title);
  const save = (e: FormEvent) => { e.preventDefault(); void onSave({ title: title.trim() }); };
  return (
    <Modal open size="sm" onClose={onClose} title="Change this line" description="Days that are already ticked stay as they are.">
      <form className="touch space-y-4" onSubmit={save}>
        <Field label="What to check" required><input className="input" required minLength={2} maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary text-red-700" onClick={() => void onSave({ active: false })}>Take off the list</button>
          <button type="submit" className="btn-primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}
