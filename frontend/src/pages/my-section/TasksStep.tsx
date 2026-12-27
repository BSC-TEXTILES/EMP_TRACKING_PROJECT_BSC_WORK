import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage } from '../../lib/api';
import { cx, formatDate, todayDateString } from '../../lib/format';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Avatar, EmptyState, Field, Modal, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';

/** The daily SOPs of a section / department head, the extra tasks given to them, and how far their staff are. Laid out for a phone. */

export interface DayTask {
  id: number; title: string; description: string | null; status: string; done: boolean; overdue: boolean; dueDate: string | null; dueTime: string | null;
  needsPhoto: boolean; needsNumber: boolean; numberLabel: string | null; numberUnit: string | null; rejectionReason: string | null;
}
interface StaffMember { id: number; name: string; photoUrl: string | null; designation: string | null; total: number; done: number; overdue: number; open: string[]; openTasks: { id: number; title: string; canFinish: boolean }[] }

const canStart = ['assigned', 'not_started', 'acknowledged', 'accepted', 'pending', 'overdue', 'delayed', 'rejected', 'on_hold'];

export function TasksStep({ unit, registerUrl, sops, isToday }: { unit: { departmentId: number | null }; registerUrl: string; sops: ReactNode; isToday: boolean }) {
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
          <h2 className="text-base font-semibold text-ink-900">Daily SOPs</h2>
          {sops}
          {isToday && <><h2 className="pt-2 text-base font-semibold text-ink-900">Extra tasks</h2><MyTasks /></>}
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get<{ records: { employeeId: number; fullName: string }[] }>(registerUrl).then((r) => setTeam(r.records.filter((p) => p.employeeId !== user?.id))).catch(() => {}); }, [registerUrl, user?.id]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/tasks', { title: title.trim(), description: details.trim() || undefined, departmentId, assigneeIds: who === 'me' ? [user!.id] : [Number(who)], startDate: todayDateString(), dueDate: date, dueTime: time || undefined });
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
        <div className="grid grid-cols-2 gap-3">
          <Field label="Until" required><input type="date" className="input" required min={todayDateString()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Time (optional)"><input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
        </div>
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

function MyTasks() {
  const { toast } = useToast();
  const [tasks, setTasks] = useState<DayTask[] | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<number | null>(null);
  const [finishing, setFinishing] = useState<DayTask | null>(null);

  const load = useCallback(async () => {
    try {
      setTasks((await api.get<{ tasks: DayTask[] }>('/store-tasks/my-day')).tasks);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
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
  const finish = (task: DayTask, input: { note: string; photo: File | null; number: number | null }) =>
    run(task, async () => {
      const evidenceFileId = input.photo ? (await api.uploadFile(input.photo)).id : undefined;
      if (task.status !== 'in_progress') await begin(task);
      const note = input.note.trim();
      await act(task, { action: 'submit', completionNote: note.length >= 5 ? note : note ? `Done: ${note}` : 'Completed', evidenceFileId, ...(input.number === null ? {} : { metricValue: input.number }) });
    }, 'Done. Sent to your manager to check.');

  if (error && !tasks) return <Problem message={error} onRetry={() => void load()} />;
  if (!tasks) return <div className="card p-4"><Skeleton lines={8} /></div>;
  if (tasks.length === 0) return <div className="card"><EmptyState title="No tasks for you today" description="New tasks appear here every morning." /></div>;

  const overdue = tasks.filter((t) => t.overdue);
  const open = tasks.filter((t) => !t.done && !t.overdue);
  const done = tasks.filter((t) => t.done);
  const row = (t: DayTask) => (
    <li key={t.id} className="p-3.5">
      <p className="break-words text-base font-medium text-ink-900">{t.title}</p>
      {t.description && <p className="mt-0.5 break-words text-sm text-ink-600">{t.description}</p>}
      <p className="mt-1 text-sm text-ink-600">
        {t.overdue && t.dueDate ? <span className="font-medium text-red-700">Was due {formatDate(t.dueDate)}</span> : t.dueTime ? `By ${t.dueTime}` : 'Today'}
        {t.status === 'in_progress' && <span className="font-medium text-brand-700"> · Started</span>}
        {t.status === 'on_hold' && ' · On hold'}
        {t.needsNumber && ' · Number needed'}
      </p>
      {t.rejectionReason && <p className="mt-1 break-words text-sm font-medium text-red-700">Sent back: {t.rejectionReason}</p>}
      {t.status === 'escalated' ? <p className="mt-2 text-sm text-ink-600">Your manager is looking into this one.</p> : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary min-h-12 text-base" aria-label={`Start ${t.title}`} disabled={saving !== null || !canStart.includes(t.status)} onClick={() => void run(t, () => begin(t), 'Started.')}>
            {t.status === 'in_progress' ? 'Started' : 'Start'}
          </button>
          <button type="button" className="btn-primary min-h-12 text-base" aria-label={`Done ${t.title}`} disabled={saving !== null}
            onClick={() => (t.needsPhoto || t.needsNumber ? setFinishing(t) : void finish(t, { note: '', photo: null, number: null }))}>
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
          <strong className="font-semibold text-ink-900">{done.length} of {done.length + open.length} done today.</strong>
          {overdue.length > 0 && <span className="font-medium text-red-700"> {overdue.length} overdue from earlier.</span>}
        </p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-ink-200" role="progressbar" aria-label="Tasks done today" aria-valuemin={0} aria-valuemax={done.length + open.length} aria-valuenow={done.length}>
          <div className="h-full rounded-full bg-emerald-600" style={{ width: `${done.length + open.length ? (done.length / (done.length + open.length)) * 100 : 0}%` }} />
        </div>
      </div>
      {open.length > 0 && <section><h2 className="mb-2 text-sm font-semibold text-ink-900">Today</h2><ul className="card divide-y divide-ink-100">{open.map(row)}</ul></section>}
      {overdue.length > 0 && <section><h2 className="mb-2 text-sm font-semibold text-red-700">Overdue</h2><ul className="card divide-y divide-ink-100">{overdue.map(row)}</ul></section>}
      {done.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-ink-900">Finished</h2>
          <ul className="card divide-y divide-ink-100">
            {done.map((t) => (
              <li key={t.id} className="flex items-start gap-3 px-3.5 py-3">
                <Icon name="check" size={20} className="mt-0.5 shrink-0 text-emerald-700" />
                <div className="min-w-0"><p className="break-words text-sm text-ink-700">{t.title}</p><p className="text-xs text-ink-600">{t.status === 'pending_approval' ? 'Waiting for your manager to check' : 'Checked'}</p></div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {finishing && <FinishModal task={finishing} busy={saving !== null} onClose={() => setFinishing(null)} onDone={(input) => void finish(finishing, input)} />}
    </>
  );
}

function FinishModal({ task, busy, onClose, onDone }: { task: DayTask; busy: boolean; onClose: () => void; onDone: (input: { note: string; photo: File | null; number: number | null }) => void }) {
  const [photo, setPhoto] = useState<File | null>(null);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (task.needsNumber && (value.trim() === '' || !Number.isFinite(Number(value)))) return setError('Enter the number first.');
    setError('');
    return onDone({ note, photo, number: task.needsNumber ? Number(value) : null });
  };
  return (
    <Modal open onClose={onClose} title={task.title} size="sm">
      <form onSubmit={submit} className="space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {task.needsNumber && (
          <Field label={`${task.numberLabel ?? 'Number'}${task.numberUnit ? ` (${task.numberUnit})` : ''}`} required>
            <input type="number" inputMode="decimal" step="any" className="input h-12 text-base" value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
        )}
        {task.needsPhoto && (
          <div>
            <span className="label">Photo (optional)</span>
            <label className="btn-secondary flex min-h-12 w-full cursor-pointer text-base">
              <Icon name="upload" size={18} className="shrink-0" /><span className="min-w-0 truncate">{photo ? photo.name : 'Take or choose a photo'}</span>
              <input type="file" accept="image/*,application/pdf" className="sr-only" aria-label="Photo" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
            </label>
          </div>
        )}
        <Field label="Note (optional)"><textarea className="input min-h-16 text-base" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn-secondary min-h-12 text-base" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary min-h-12 text-base" disabled={busy}>{busy ? 'Saving…' : 'Done'}</button>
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
