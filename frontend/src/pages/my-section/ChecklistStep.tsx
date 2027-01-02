import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import { cx, formatDateTime, formatTime, todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';

type Result = 'done' | 'wip' | 'not_done' | 'na' | 'open';
interface AnswerType { key: string; label: string; input: 'choice' | 'number' | 'text'; options: { value: string; label: string; good: boolean }[]; na: boolean; remark: boolean }
interface Check { id: number; title: string; answerType: string; answer: string | null; label: string | null; result: Result; active: boolean; note: string | null; markedAt: string | null; markedBy: string | null }
interface Day { answerTypes: AnswerType[]; date: string; submission: { at: string; by: string; remarks: string | null } | null; canMark: boolean; remarks: string | null; ready: keyof typeof READY | null; packing: boolean; reportTo: string[]; usual: string[]; items: Check[] }

/** The lists of the company. They are in the checklist from the first day; this puts back what was taken off. */
const READY = {
  packing: { name: 'Packing checklist', use: 'Use the packing checklist', start: 'Start with the packing checklist. You can change it afterwards.', answerType: 'progress' },
  housekeeping: { name: 'Housekeeping checklist', use: 'Use the housekeeping checklist', start: 'Start with the housekeeping checklist. You can change it afterwards.', answerType: 'done' },
  kids: { name: 'Kids checklist', use: 'Use the kids checklist', start: 'Start with the kids checklist. You can change it afterwards.', answerType: 'done' },
};

/** The head's own questions for every day, with the kind of answer they chose. Another day can be read, only today is answered. */
export function ChecklistStep({ unit, date }: { unit: { id: number }; date: string }) {
  const { toast } = useToast();
  const url = `/my-unit/${unit.id}/checklist`;
  const [day, setDay] = useState<Day | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | 'add' | null>(null);
  const [adding, setAdding] = useState(false);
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
  const add = (title: string, answerType: string) => run('add', () => api.post(url, { titles: [title], answerType }));
  /** What is already in the checklist is not added twice. */
  const ready = day?.ready ? READY[day.ready] : null;
  const addAll = ready && day?.usual.length ? () => run('add', () => api.post(url, { titles: day.usual, answerType: ready.answerType })) : undefined;
  // One after the other: leaving a remark by tapping an answer saves both, and the report waits for them.
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const mark = (id: number, body: object) => {
    const saved = last.current.then(() => api.put(`${url}/${id}/mark`, body));
    last.current = saved.catch(() => undefined);
    return saved;
  };
  const answer = (i: Check, value: string | null) => run(i.id, () => mark(i.id, { answer: value }));
  const remark = async (id: number, note: string | null) => {
    try {
      await mark(id, { note });
      setDay((d) => d && { ...d, items: d.items.map((i) => (i.id === id ? { ...i, note } : i)) });
      return true;
    } catch (err) { toast(`Remark not saved. ${errorMessage(err)}`, 'error'); return false; }
  };

  const download = async (format: 'pdf' | 'xlsx') => {
    setSaving(format);
    try { await downloadFile(`${url}/export?date=${date}&format=${format}`, `checklist-${date}.${format}`); } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(''); }
  };

  if (error && !day) return <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>;
  if (!day) return <div className="card p-4"><Skeleton lines={6} /></div>;
  const answered = day.items.filter((i) => i.result !== 'open').length;
  const isToday = date === todayDateString();
  return (
    <>
      {day.items.length > 0 && <p className="text-sm font-semibold text-ink-900" aria-live="polite">{answered} of {day.items.length} answered</p>}
      {day.items.length > 0 && (day.submission || !isToday) && (
        <div className="card space-y-3 p-4">
          <p className="text-sm text-ink-800">{day.submission ? <><strong className="font-semibold text-emerald-800">Submitted</strong> by {day.submission.by}, {formatDateTime(day.submission.at)}</> : 'This day was not submitted.'}</p>
          {day.packing && day.submission && isToday && day.reportTo.length > 0 && <p className="text-sm text-ink-800"><span>The daily report went to</span> <strong className="font-semibold">{day.reportTo.join(', ')}</strong></p>}
          {day.submission?.remarks && <p className="whitespace-pre-line break-words text-sm text-ink-700">{day.submission.remarks}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-primary min-h-12" disabled={saving !== ''} onClick={() => void download('pdf')}><Icon name="download" size={18} /> {saving === 'pdf' ? 'Making…' : 'PDF'}</button>
            <button type="button" className="btn-secondary min-h-12" disabled={saving !== ''} onClick={() => void download('xlsx')}><Icon name="download" size={18} /> {saving === 'xlsx' ? 'Making…' : 'Excel'}</button>
          </div>
          {day.submission && isToday && <button type="button" className="btn-ghost -ml-3 min-h-11" disabled={busy !== null} onClick={() => void run('add', () => api.post(`${url}/reopen`, {}))}>Open again to change it</button>}
        </div>
      )}
      {day.items.length === 0 ? (
        <div className="card"><EmptyState title={day.canMark ? 'Your checklist is empty' : 'Nothing was answered on this day'} description={day.canMark ? (ready && addAll ? ready.start : 'Add your own questions. Only your section uses this list.') : undefined}
          action={day.canMark && ready && addAll ? <button type="button" className="btn-primary min-h-12" disabled={busy !== null} onClick={() => void addAll()}>{busy === 'add' ? 'Saving…' : ready.use}</button> : undefined} /></div>
      ) : (
        <ul className="card divide-y divide-ink-100">
          {day.items.map((i) => (
            <li key={i.id} className="space-y-2.5 p-3.5">
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 break-words pt-2 text-base font-medium text-ink-900">{i.title}{i.result !== 'open' && i.markedBy && <span className="block text-xs font-normal text-ink-600">{i.markedAt && `${formatTime(i.markedAt).slice(0, 5)}, `}{i.markedBy}</span>}</p>
                {day.canMark && i.active && <button type="button" className="btn-ghost min-h-11 shrink-0" aria-label={`Change ${i.title}`} onClick={() => setEditing(i)}>Edit</button>}
              </div>
              {day.canMark && i.active ? <Answer key={`${i.id}-${i.answer}`} item={i} type={day.answerTypes.find((t) => t.key === i.answerType) ?? day.answerTypes[0]} busy={busy === i.id} onAnswer={(value) => void answer(i, value)} />
                : <p className={cx('text-sm font-semibold', TONE[i.result])}>{i.label ?? 'Not answered'}</p>}
              {day.canMark && i.active && day.answerTypes.find((t) => t.key === i.answerType)?.remark ? <Remark title={i.title} note={i.note} onSave={(note) => remark(i.id, note)} />
                : i.note && <p className="whitespace-pre-line break-words text-sm text-ink-700">{i.note}</p>}
            </li>
          ))}
        </ul>
      )}
      {day.canMark && <button type="button" className="btn-secondary min-h-12 w-full text-base" onClick={() => setAdding(true)}><Icon name="plus" size={20} /> Add a question</button>}
      {adding && <AddQuestion types={day.answerTypes} ideas={day.usual} listName={ready?.name} busy={busy !== null} onAdd={add} onAddAll={addAll && (async () => { if (await addAll()) setAdding(false); })} onClose={() => setAdding(false)} />}
      {day.canMark && day.items.length > 0 && <button type="button" className="btn-primary min-h-12 w-full" onClick={() => setSubmitting(true)}>{day.packing ? 'Send daily report' : 'Submit checklist'}</button>}
      {submitting && <SubmitDay day={day} busy={busy !== null} onClose={() => setSubmitting(false)} onSubmit={async (remarks) => { if (await run('add', async () => { await last.current; await api.post(`${url}/submit`, { remarks }); })) setSubmitting(false); }} />}
      {editing && <EditLine item={editing} types={day.answerTypes} onClose={() => setEditing(null)} onSave={async (change) => { const id = editing.id; setEditing(null); await run(id, () => api.patch(`${url}/${id}`, change)); }} />}
    </>
  );
}

const TONE: Record<Result, string> = { done: 'text-emerald-800', wip: 'text-amber-800', not_done: 'text-red-700', na: 'text-ink-700', open: 'text-ink-600' };

/** The answers of one question. Tapping the chosen answer again takes it away. */
function Answer({ item, type, busy, onAnswer }: { item: Check; type: AnswerType; busy: boolean; onAnswer: (value: string | null) => void }) {
  const [typed, setTyped] = useState(item.answer && item.answer !== 'na' ? item.answer : '');
  const button = (value: string, label: string, good: boolean | 'part' | null) => {
    const on = item.answer === value;
    return (
      <button key={value} type="button" aria-pressed={on} aria-label={`${item.title}: ${label}`} disabled={busy} onClick={() => onAnswer(on ? null : value)}
        className={cx('min-h-11 min-w-0 rounded-lg border px-1.5 text-sm font-semibold', type.remark ? 'flex-auto' : 'flex-1', !on ? 'border-ink-300 bg-surface text-ink-800 active:bg-ink-100' : good === null ? 'border-ink-600 bg-ink-600 text-white' : good === 'part' ? 'border-amber-700 bg-amber-700 text-white' : good ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-red-700 bg-red-700 text-white')}>{label}</button>
    );
  };
  if (type.input === 'choice') return <div className="flex gap-2">{type.options.map((o) => button(o.value, o.label, o.value === 'wip' ? 'part' : o.good))}{type.na && button('na', 'NA', null)}</div>;
  const changed = typed.trim() !== (item.answer && item.answer !== 'na' ? item.answer : '');
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onAnswer(typed.trim() || null); }}>
      <input className="input h-11 min-w-0 flex-[3] text-base" aria-label={item.title} placeholder={type.input === 'number' ? 'Number' : 'Write the answer'} inputMode={type.input === 'number' ? 'decimal' : undefined} maxLength={type.input === 'number' ? 12 : 200} value={typed} onChange={(e) => setTyped(e.target.value)} />
      {changed ? <button type="submit" className="btn-primary min-h-11 flex-1" disabled={busy}>Save</button> : button('na', 'NA', null)}
    </form>
  );
}

/** Saves by itself when the box is left. A remark that could not be saved stays in the box. */
function Remark({ title, note, onSave }: { title: string; note: string | null; onSave: (note: string | null) => Promise<boolean> }) {
  const [text, setText] = useState(note ?? '');
  const [state, setState] = useState<'' | 'saving' | 'saved'>('');
  const save = async () => {
    if (text.trim() === (note ?? '')) return;
    setState('saving');
    setState((await onSave(text.trim() || null)) ? 'saved' : '');
  };
  return (
    <div>
      <textarea className="input min-h-11 py-2.5 text-base [field-sizing:content]" rows={1} maxLength={255} aria-label={`${title}: Remark`} placeholder="Remark" value={text} onChange={(e) => { setText(e.target.value); setState(''); }} onBlur={() => void save()} />
      <p role="status" className="text-xs text-ink-600 empty:hidden">{state === 'saving' ? 'Saving…' : state === 'saved' ? 'Remark saved' : ''}</p>
    </div>
  );
}

function AnswerChoice({ types, value, onChange }: { types: AnswerType[]; value: string; onChange: (key: string) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-ink-800">How is it answered?</legend>
      <div className="divide-y divide-ink-100 rounded-lg border border-ink-200">
        {types.map((t) => (
          <label key={t.key} className="flex min-h-12 cursor-pointer items-center gap-3 px-3 text-base text-ink-900">
            <input type="radio" name="answer-type" className="h-5 w-5 shrink-0 accent-brand-700" checked={value === t.key} onChange={() => onChange(t.key)} /><span>{t.label}</span>
          </label>
        ))}
      </div>
      <p className="mt-1.5 text-sm text-ink-600">{types.find((t) => t.key === value)?.remark ? 'With a box for a remark.' : 'NA (not applicable) is always there as well.'}</p>
    </fieldset>
  );
}

/** Stays open after each question, because a list is usually written in one go. */
function AddQuestion({ types, ideas, listName, busy, onAdd, onAddAll, onClose }: { types: AnswerType[]; ideas: string[]; listName?: string; busy: boolean; onAdd: (title: string, answerType: string) => Promise<boolean>; onAddAll?: () => Promise<void>; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [answerType, setAnswerType] = useState(types[0].key);
  const [added, setAdded] = useState(0);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await onAdd(title.trim(), answerType)) { setTitle(''); setAdded((n) => n + 1); }
  };
  return (
    <Modal open size="md" onClose={onClose} title="Add a question" description="It comes back every day until you take it off.">
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        {added > 0 && <p role="status" className="text-sm font-medium text-emerald-800">Added. Write the next one or tap Finished.</p>}
        <Field label="What to check" required><input className="input" minLength={2} maxLength={160} placeholder="For example: Are all lights working?" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <AnswerChoice types={types} value={answerType} onChange={setAnswerType} />
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary min-h-12" onClick={onClose}>{added > 0 ? 'Finished' : 'Cancel'}</button>
          <button type="submit" className="btn-primary min-h-12" disabled={busy || title.trim().length < 2}>{busy ? 'Saving…' : 'Add'}</button>
        </div>
        {ideas.length > 0 && (
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-brand-700">{listName ?? 'Show some ideas'}</summary>
            {onAddAll && <button type="button" className="btn-secondary mb-2 min-h-12 w-full" disabled={busy} onClick={() => void onAddAll()}>Add all of these</button>}
            <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
              {ideas.map((idea) => <li key={idea}><button type="button" className="row-tap min-h-11 w-full px-3 py-2 text-left text-base text-ink-900" onClick={() => setTitle(idea)}>{idea}</button></li>)}
            </ul>
          </details>
        )}
      </form>
    </Modal>
  );
}

function SubmitDay({ day, busy, onClose, onSubmit }: { day: Day; busy: boolean; onClose: () => void; onSubmit: (remarks: string | null) => Promise<void> }) {
  // Opened again after it was sent: what was written before is still there.
  const [remarks, setRemarks] = useState(day.remarks ?? '');
  const open = day.items.filter((i) => i.result === 'open').length;
  const count = (result: Result) => day.items.filter((i) => i.result === result).length;
  return (
    <Modal open size="sm" onClose={onClose} title={day.packing ? 'Send the daily report?' : "Submit today's checklist?"} description="Afterwards you can download the report as PDF or Excel.">
      <form className="touch space-y-4" onSubmit={(e) => { e.preventDefault(); void onSubmit(remarks.trim() || null); }}>
        {day.packing && (
          <>
            <dl className="grid grid-cols-3 gap-2 text-center">
              {([['Completed', 'done'], ['WIP', 'wip'], ['Not completed', 'not_done']] as const).map(([label, result]) => <div key={label} className="flex flex-col-reverse rounded-lg border border-ink-200 px-1 py-2"><dt className="text-xs text-ink-700">{label}</dt><dd className={cx('text-xl font-semibold tabular-nums', TONE[result])}>{count(result)}</dd></div>)}
            </dl>
            {day.reportTo.length > 0 ? <p className="text-sm text-ink-800"><span>The report goes to</span> <strong className="font-semibold">{day.reportTo.join(', ')}</strong></p>
              : <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Your store has no Store Manager or Assistant Store Manager in the app yet. The report is saved, but nobody is told about it.</p>}
          </>
        )}
        {open > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{open} {open === 1 ? 'question has' : 'questions have'} no answer yet. The report shows {open === 1 ? 'it' : 'them'} as not answered.</p>}
        <Field label={day.packing ? 'Issues and follow-up (optional)' : 'Remarks (optional)'}><textarea className="input min-h-24" maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Back</button>
          <button type="submit" className="btn-primary" disabled={busy}>{day.packing ? (busy ? 'Sending…' : 'Send') : busy ? 'Submitting…' : 'Submit'}</button>
        </div>
      </form>
    </Modal>
  );
}

function EditLine({ item, types, onClose, onSave }: { item: Check; types: AnswerType[]; onClose: () => void; onSave: (change: { title?: string; answerType?: string; active?: boolean }) => Promise<void> }) {
  const [title, setTitle] = useState(item.title);
  const [answerType, setAnswerType] = useState(item.answerType);
  const save = (e: FormEvent) => { e.preventDefault(); void onSave({ title: title.trim(), ...(answerType === item.answerType ? {} : { answerType }) }); };
  return (
    <Modal open size="sm" onClose={onClose} title="Change this question" description="Days that are already answered stay as they are.">
      <form className="touch space-y-4" onSubmit={save}>
        <Field label="What to check" required><input className="input" required minLength={2} maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <AnswerChoice types={types} value={answerType} onChange={setAnswerType} />
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary text-red-700" onClick={() => void onSave({ active: false })}>Take off the list</button>
          <button type="submit" className="btn-primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}
