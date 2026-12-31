import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { cx, formatDate, todayDateString } from '../../lib/format';
import { photoUnderLimit } from '../../lib/photo';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { TaskPhotos } from '../../components/TaskPhotos';
import { AddFile } from '../../components/EmployeeDocuments';

/** The daily SOPs of a section / department head, the extra tasks given to them, and how far their staff are. Laid out for a phone. */

export interface DayTask {
  id: number; title: string; description: string | null; status: string; done: boolean; overdue: boolean; dueDate: string | null; dueTime: string | null;
  needsPhoto: boolean; needsNumber: boolean; numberLabel: string | null; numberUnit: string | null; numberValue: string | null; rejectionReason: string | null;
  note: string | null; canCorrect: boolean;
  /** Photos of the bills: cannot be finished without one. */
  photoRequired: boolean; photoIds: number[];
}
const MAX_PHOTOS = 10;
interface Answer { note: string; photos: File[]; number: number | null; noNumber: boolean }
const dayBefore = (date: string) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
interface StaffMember { id: number; name: string; photoUrl: string | null; designation: string | null; total: number; done: number; overdue: number; open: string[]; openTasks: { id: number; title: string; canFinish: boolean }[] }

const canStart = ['assigned', 'not_started', 'acknowledged', 'accepted', 'pending', 'overdue', 'delayed', 'rejected', 'on_hold'];

export function TasksStep({ unit, registerUrl, sops, date, onDate }: { unit: { departmentId: number | null }; registerUrl: string; sops: ReactNode; date: string; onDate: (date: string) => void }) {
  const { user } = useAuth();
  const biller = Boolean(user?.biller);
  const today = todayDateString();
  const yesterday = dayBefore(today);
  const [view, setView] = useState<'mine' | 'staff'>('mine');
  const [adding, setAdding] = useState(false);
  return (
    <>
      {adding && <AddTask departmentId={unit.departmentId} registerUrl={registerUrl} onClose={() => setAdding(false)} onSaved={(forMe) => { setAdding(false); setView(forMe ? 'mine' : 'staff'); }} />}
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-ink-100 p-1" role="tablist" aria-label="My work or my staff">
        {([['mine', 'My work'], ['staff', 'My staff']] as const).map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
            className={cx('min-h-11 rounded-md px-3 text-base font-medium', view === v ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-600')}>{label}</button>
        ))}
      </div>
      {view === 'mine' ? (
        <>
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Which day">
            {([[today, 'Today'], [yesterday, 'Yesterday']] as const).map(([day, label]) => (
              <button key={day} type="button" aria-pressed={date === day} onClick={() => onDate(day)}
                className={cx('min-h-11 rounded-lg border px-3 text-base font-medium', date === day ? 'border-brand-600 bg-brand-50 text-brand-900' : 'border-ink-300 text-ink-700')}>{label}</button>
            ))}
          </div>
          <Link to="/daily-figures" className="flex min-h-11 items-center gap-2 text-base font-medium text-brand-700"><Icon name="chart" size={18} /> What I entered on earlier days</Link>
          {date !== today && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">You are filling in {formatDate(date)}. Give the figures as they were at closing time that day.</p>}
          {biller ? (
            <>
              <h2 className="text-base font-semibold text-ink-900">Daily billing tasks</h2>
              <p className="text-sm text-ink-600">Finish them at any time of the day.</p>
              <MyTasks key={`tasks-${date}`} date={date} />
              {sops}
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold text-ink-900">Daily SOPs</h2>
              {sops}
              <h2 className="pt-2 text-base font-semibold text-ink-900">{user?.packing || user?.housekeeping ? 'Daily tasks' : 'Extra tasks'}</h2><MyTasks key={`tasks-${date}`} date={date} />
            </>
          )}
        </>
      ) : <Staff />}
      <button type="button" className="btn-secondary min-h-12 w-full text-base" onClick={() => setAdding(true)}><Icon name="plus" size={20} /> Give an extra task</button>
    </>
  );
}

/** Work for the head themselves or for people of their team. */
function AddTask({ departmentId, registerUrl, onClose, onSaved }: { departmentId: number | null; registerUrl: string; onClose: () => void; onSaved: (forMe: boolean) => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [team, setTeam] = useState<{ employeeId: number; fullName: string }[]>([]);
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [who, setWho] = useState('me');
  const [date, setDate] = useState(todayDateString());
  const [time, setTime] = useState('');
  const noDeadline = Boolean(user?.biller) && who === 'me';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get<{ records: { employeeId: number; fullName: string }[] }>(registerUrl).then((r) => setTeam(r.records.filter((p) => p.employeeId !== user?.id))).catch(() => {}); }, [registerUrl, user?.id]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/tasks', { title: title.trim(), description: details.trim() || undefined, departmentId, assigneeIds: who === 'me' ? [user!.id] : [Number(who)], startDate: todayDateString(), ...(noDeadline ? {} : { dueDate: date, dueTime: time || undefined }) });
      toast('Task added.', 'success');
      onSaved(who === 'me');
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title="Add a task">
      <form className="touch space-y-4" onSubmit={(e) => void save(e)}>
        <Field label="What has to be done?" required><input className="input" required minLength={3} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Who does it?"><select className="input" value={who} onChange={(e) => setWho(e.target.value)}><option value="me">Me</option>{team.map((p) => <option key={p.employeeId} value={p.employeeId}>{p.fullName}</option>)}</select></Field>
        {!noDeadline && <div className="grid grid-cols-2 gap-3">
          <Field label="Until" required><input type="date" className="input" required min={todayDateString()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Time (optional)"><input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
        </div>}
        <Field label="More information (optional)"><textarea className="input min-h-20" maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || title.trim().length < 3}>{busy ? 'Saving…' : 'Add task'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Problem({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4">
      <p className="text-sm text-red-700">{message}</p>
      <button type="button" className="btn-secondary min-h-11" onClick={onRetry}>Try again</button>
    </div>
  );
}

function MyTasks({ date }: { date: string }) {
  const isToday = date === todayDateString();
  const { toast } = useToast();
  const [tasks, setTasks] = useState<DayTask[] | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<number | null>(null);
  const [finishing, setFinishing] = useState<DayTask | null>(null);
  // Photos that arrived are not sent again when a later step fails and the person presses Done once more.
  const sent = useRef(new Map<File, number>());

  const load = useCallback(async () => {
    try {
      setTasks((await api.get<{ tasks: DayTask[] }>(`/store-tasks/my-day?date=${date}`)).tasks);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [date]);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('task:updated', () => void load());

  const act = (task: DayTask, body: Record<string, unknown>) => api.post(`/tasks/${task.id}/action`, body);
  const begin = async (task: DayTask) => {
    if (task.status === 'on_hold') return act(task, { action: 'resume' });
    if (task.status === 'rejected') await act(task, { action: 'accept' });
    return act(task, { action: 'start' });
  };
  const run = async (task: DayTask, work: () => Promise<unknown>, message: string) => {
    setSaving(task.id);
    try {
      await work();
      setFinishing(null);
      toast(message, 'success');
    } catch (err) {
      toast(`Not saved. ${errorMessage(err)}`, 'error');
    } finally {
      await load();
      setSaving(null);
    }
  };
  const finish = (task: DayTask, input: Answer) =>
    run(task, async () => {
      for (const photo of input.photos) if (!sent.current.has(photo)) sent.current.set(photo, (await api.uploadFile(await photoUnderLimit(photo))).id);
      const evidenceFileIds = input.photos.length > 0 ? input.photos.map((p) => sent.current.get(p)!) : undefined;
      const status = tasks?.find((t) => t.id === task.id)?.status ?? task.status;
      const note = input.note.trim();
      const written = input.noNumber || note.length >= 5 ? note : note ? `Done: ${note}` : '';
      const answer = { evidenceFileIds, ...(input.noNumber ? { metricUnavailable: true } : input.number === null ? {} : { metricValue: input.number }) };
      if (task.canCorrect) return act(task, { action: 'correct', completionNote: written || undefined, ...answer });
      if (status !== 'in_progress') await begin({ ...task, status });
      return act(task, { action: 'submit', completionNote: written || 'Completed', ...answer });
    }, task.canCorrect ? 'Changed. Your manager can see the new answer.' : 'Done. Sent to your manager to check.');

  if (error && !tasks) return <Problem message={error} onRetry={() => void load()} />;
  if (!tasks) return <div className="card p-4"><Skeleton lines={8} /></div>;
  if (tasks.length === 0) return <div className="card"><EmptyState title={isToday ? 'No tasks for you today' : 'No tasks for you on this day'} description={isToday ? 'New tasks appear here every morning.' : undefined} /></div>;

  // On an earlier day everything still open is late, so one list is enough.
  const overdue = tasks.filter((t) => isToday && t.overdue);
  const open = tasks.filter((t) => !t.done && !(isToday && t.overdue));
  const done = tasks.filter((t) => t.done);
  const row = (t: DayTask) => (
    <li key={t.id} className="p-3.5">
      <p className="break-words text-base font-medium text-ink-900">{t.title}</p>
      {t.description && <p className="mt-0.5 break-words text-sm text-ink-600">{t.description}</p>}
      <p className="mt-1 text-sm text-ink-600">
        {t.overdue && t.dueDate ? <span className="font-medium text-red-700">Was due {formatDate(t.dueDate)}</span> : t.dueTime ? `By ${t.dueTime}` : isToday ? 'Today' : formatDate(date)}
        {t.status === 'in_progress' && <span className="font-medium text-brand-700"> · Started</span>}
        {t.status === 'on_hold' && ' · On hold'}
        {t.needsNumber && ' · Number needed'}
        {t.photoRequired && t.needsPhoto && ' · Photo needed'}
      </p>
      {t.rejectionReason && <p className="mt-1 break-words text-sm font-medium text-red-700">Sent back: {t.rejectionReason}</p>}
      {t.status === 'escalated' ? <p className="mt-2 text-sm text-ink-600">Your manager is looking into this one.</p> : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary min-h-12 text-base" aria-label={`Start ${t.title}`} disabled={saving !== null || !canStart.includes(t.status)} onClick={() => void run(t, () => begin(t), 'Started.')}>
            {t.status === 'in_progress' ? 'Started' : 'Start'}
          </button>
          <button type="button" className="btn-primary min-h-12 text-base" aria-label={`Done ${t.title}`} disabled={saving !== null}
            onClick={() => (t.needsPhoto || t.needsNumber || t.photoRequired ? setFinishing(t) : void finish(t, { note: '', photos: [], number: null, noNumber: false }))}>
            {saving === t.id ? 'Saving…' : 'Done'}
          </button>
        </div>
      )}
    </li>
  );

  return (
    <>
      <div>
        <p className="text-sm text-ink-700" aria-live="polite">
          <strong className="font-semibold text-ink-900">{done.length} of {done.length + open.length} done{isToday ? ' today' : ''}.</strong>
          {overdue.length > 0 && <span className="font-medium text-red-700"> {overdue.length} overdue from earlier.</span>}
        </p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-ink-200" role="progressbar" aria-label="Tasks done today" aria-valuemin={0} aria-valuemax={done.length + open.length} aria-valuenow={done.length}>
          <div className="h-full rounded-full bg-emerald-600" style={{ width: `${done.length + open.length ? (done.length / (done.length + open.length)) * 100 : 0}%` }} />
        </div>
      </div>
      {open.length > 0 && <section><h2 className="mb-2 text-sm font-semibold text-ink-900">{isToday ? 'Today' : 'Not done yet'}</h2><ul className="card divide-y divide-ink-100">{open.map(row)}</ul></section>}
      {overdue.length > 0 && <section><h2 className="mb-2 text-sm font-semibold text-red-700">Overdue</h2><ul className="card divide-y divide-ink-100">{overdue.map(row)}</ul></section>}
      {done.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-ink-900">Finished</h2>
          <ul className="card divide-y divide-ink-100">
            {done.map((t) => (
              <li key={t.id} className="flex items-start gap-3 px-3.5 py-3">
                <Icon name="check" size={20} className="mt-0.5 shrink-0 text-emerald-700" />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm text-ink-700">{t.title}</p>
                  {t.needsNumber && <p className="break-words text-sm font-medium text-ink-900">{t.numberValue === null ? 'No number given' : `${t.numberLabel ?? 'Number'}: ${Number(t.numberValue).toLocaleString('en-IN')}`}</p>}
                  <p className="text-xs text-ink-600">{t.status === 'pending_approval' ? 'Waiting for your manager to check' : 'Checked'}</p>
                  {t.photoIds.length > 0 && <div className="my-1.5"><TaskPhotos ids={t.photoIds} title={t.title} /></div>}
                </div>
                {t.canCorrect && (t.needsNumber || t.needsPhoto || t.photoRequired) && <button type="button" className="btn-secondary min-h-11 shrink-0" aria-label={`${t.photoRequired && !t.needsNumber ? 'Add photo' : 'Change'}: ${t.title}`} disabled={saving !== null} onClick={() => setFinishing(t)}>{t.photoRequired && !t.needsNumber ? 'Add photo' : 'Change'}</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {finishing && <FinishModal task={finishing} day={isToday ? finishing.dueDate ?? date : date} busy={saving !== null} onClose={() => setFinishing(null)} onDone={(input) => void finish(finishing, input)} />}
    </>
  );
}

/** A photo or paper that was chosen but not sent yet. */
function Chosen({ file, busy, onRemove }: { file: File; busy: boolean; onRemove: () => void }) {
  const [picture, setPicture] = useState('');
  useEffect(() => {
    if (!file.type.startsWith('image/')) return setPicture('');
    const url = URL.createObjectURL(file);
    setPicture(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <li className="flex items-center gap-3 rounded-lg border border-ink-200 p-2">
      {picture ? <img src={picture} alt="The photo you chose" className="h-16 w-16 shrink-0 rounded-md object-cover" /> : <Icon name="file" size={24} className="shrink-0 text-ink-500" />}
      <span className="min-w-0 flex-1 truncate text-sm text-ink-700">{file.name}</span>
      <button type="button" className="btn-secondary min-h-11 shrink-0" disabled={busy} onClick={onRemove}>Remove</button>
    </li>
  );
}

function FinishModal({ task, day, busy, onClose, onDone }: { task: DayTask; day: string; busy: boolean; onClose: () => void; onDone: (input: Answer) => void }) {
  const [photos, setPhotos] = useState<File[]>([]);
  // A phone goes straight to its gallery; a computer may also send a PDF report.
  const onPhone = window.matchMedia('(pointer: coarse)').matches;
  const [value, setValue] = useState(task.canCorrect && task.numberValue !== null ? String(Number(task.numberValue)) : '');
  const [noNumber, setNoNumber] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  // Of bills there may be many photos; any other task takes one.
  const add = (files: File[]) => {
    if (task.photoRequired && files.some((f) => f.type === 'application/pdf')) return setError('Choose photos here, not a PDF.');
    setPhotos(task.photoRequired ? [...photos, ...files].slice(0, MAX_PHOTOS) : files.slice(0, 1));
    return setError(task.photoRequired && photos.length + files.length > MAX_PHOTOS ? `At most ${MAX_PHOTOS} photos at a time.` : '');
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (noNumber && note.trim().length < 5) return setError('Write why you cannot give the number.');
    if (task.needsNumber && !noNumber && (value.trim() === '' || !Number.isFinite(Number(value)))) return setError('Enter the number first.');
    const newNumber = task.needsNumber && (noNumber || Number(value) !== (task.numberValue === null ? null : Number(task.numberValue)));
    if (task.photoRequired && photos.length === 0 && (task.photoIds.length === 0 || (task.canCorrect && !newNumber))) return setError('Add at least one photo first.');
    setError('');
    return onDone({ note, photos, number: task.needsNumber && !noNumber ? Number(value) : null, noNumber });
  };
  return (
    <Modal open onClose={onClose} title={task.title} description={day === todayDateString() ? undefined : `For ${formatDate(day)}, as it was at closing time`} size="sm" className="touch">
      <form onSubmit={submit} className="space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {task.needsNumber && (
          <div>
            {!noNumber && (
              <Field label={`${task.numberLabel ?? 'Number'}${task.numberUnit ? ` (${task.numberUnit})` : ''}`} required>
                <input type="number" inputMode="decimal" step="any" className="input h-12 text-base" value={value} onChange={(e) => setValue(e.target.value)} />
              </Field>
            )}
            <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3 text-base text-ink-800">
              <input type="checkbox" className="h-5 w-5 shrink-0" checked={noNumber} onChange={(e) => { setNoNumber(e.target.checked); setError(''); }} /> I cannot see this number
            </label>
          </div>
        )}
        {(task.needsPhoto || task.photoRequired) && (
          <div>
            <span className="label">{!task.photoRequired ? 'Photo (optional)' : task.photoIds.length > 0 ? 'Photos' : 'Photos (at least one)'}</span>
            {task.photoRequired && task.description && !task.canCorrect && <p className="mb-2 text-sm text-ink-600">{task.description}</p>}
            {task.photoIds.length > 0 && <div className="my-1.5"><TaskPhotos ids={task.photoIds} title={task.title} /></div>}
            {photos.length > 0 && <ul className="space-y-2">{photos.map((file, i) => <Chosen key={`${i}-${file.name}-${file.lastModified}`} file={file} busy={busy} onRemove={() => setPhotos(photos.filter((p) => p !== file))} />)}</ul>}
            {photos.length < MAX_PHOTOS && <AddFile label={onPhone ? 'Choose from gallery' : task.photoRequired ? 'Choose photos' : 'Choose a file'} name={task.title} photoOnly={onPhone || task.photoRequired} multiple={task.photoRequired} busy={false} disabled={busy} onFiles={add} />}
          </div>
        )}
        <Field label={noNumber ? 'Why can you not see it?' : 'Note (optional)'} required={noNumber}><textarea className="input min-h-16 text-base" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary min-h-12 text-base" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary min-h-12 text-base" disabled={busy}>{busy ? 'Saving…' : task.canCorrect ? 'Save change' : 'Done'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Staff() {
  const { toast } = useToast();
  const finish = async (id: number) => {
    try { await api.post(`/store-tasks/team-tasks/${id}/done`, {}); toast('Done.', 'success'); } catch (err) { toast(errorMessage(err), 'error'); }
    await load();
  };
  const [people, setPeople] = useState<StaffMember[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(async () => {
    try {
      setPeople((await api.get<{ people: StaffMember[] }>('/store-tasks/team-progress')).people);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useSocketEvent('task:created', () => void load());
  useSocketEvent('task:updated', () => void load());

  if (error && !people) return <Problem message={error} onRetry={() => void load()} />;
  if (!people) return <div className="card p-4"><Skeleton lines={6} /></div>;
  if (people.length === 0) return <div className="card"><EmptyState title="Your staff have no tasks today" description="Their daily tasks appear here once they are assigned." /></div>;
  return (
    <ul className="card divide-y divide-ink-100">
      {people.map((p) => (
        <li key={p.id}>
          <button type="button" aria-expanded={open === p.id} className="flex min-h-16 w-full items-center gap-3 px-3.5 py-3 text-left active:bg-ink-50" onClick={() => setOpen(open === p.id ? null : p.id)}>
            <Avatar name={p.name} src={p.photoUrl} size={38} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base font-medium text-ink-900">{p.name}</span>
              <span className="block text-sm text-ink-600">{p.done} of {p.total} done{p.overdue > 0 && <span className="font-medium text-red-700"> · {p.overdue} overdue</span>}</span>
            </span>
            {p.done === p.total ? <Icon name="check" size={20} className="shrink-0 text-emerald-700" /> : <Icon name="chevronDown" size={18} className={cx('shrink-0 text-ink-400 transition-transform', open === p.id && 'rotate-180')} />}
          </button>
          {open === p.id && p.open.length > 0 && (
            <div className="px-3.5 pb-3.5">
              <p className="text-sm font-medium text-ink-900">Not done yet</p>
              <ul className="mt-1 divide-y divide-ink-100 text-sm text-ink-800">{p.openTasks.map((t) => <li key={t.id} className="flex min-h-12 items-center gap-3 py-1"><span className="min-w-0 flex-1 break-words">{t.title}</span>{t.canFinish && <button type="button" className="btn-secondary min-h-11 shrink-0" aria-label={`Done ${t.title}`} onClick={() => void finish(t.id)}>Done</button>}</li>)}</ul>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
