import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { Badge, Card, Field, Modal, Skeleton } from '../../components/ui';
import MultiSelect from '../../components/MultiSelect';
import type { OrgOption } from './types';

interface Person { employeeId: number; name: string; code: string; designation: string | null; why: string; warning: string | null }
interface SetRow {
  ruleId: number; taskSet: string; recipient: 'head' | 'staff' | 'floor'; designations: string[]; departmentName: string | null; isActive: boolean; storeOnly: boolean;
  floorName: string | null; people: Person[]; taskCount: number; needsPerson: string | null;
}
interface Department { id: number | null; name: string; missing: boolean; heads: { id: number; name: string }[]; staffCount: number; sets: SetRow[] }
type Slot = 'morning' | 'operations' | 'evening' | 'closing';
type Priority = 'low' | 'medium' | 'high' | 'critical';
interface SetTask {
  id: number; baseId: number; locationId: number | null; taskSet: string; title: string; description: string | null; priority: Priority; timeSlot: Slot;
  requiresEvidence: boolean; requiresMetric: boolean; metricLabel: string | null; metricUnit: string | null; isActive: boolean;
}
interface Board {
  locationId: number; locationName: string; canChangeAllStores: boolean; departments: Department[]; floors: SetRow[]; setTasks: SetTask[]; designations: string[];
  needsPerson: { ruleId: number; taskSet: string; recipient: string; departmentId: number | null; departmentMissing: boolean; place: string; reason: string }[];
  warnings: { employeeId: number; name: string; taskSets: string[]; warnings: string[] }[];
}

const SLOT: Record<Slot, string> = { morning: 'Morning', operations: 'Daytime', evening: 'Evening', closing: 'Closing' };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

type Editing = { set: SetRow } | null;
type Listing = { taskSet: string } | null;
type TaskForm = { task?: SetTask; taskSet?: string; departmentName?: string } | null;

/** Which daily tasks go to which department and person in one store, and changing that. */
export function WhoDoesWhatTab({ locations }: { locations: OrgOption[] }) {
  const [locationId, setLocationId] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Editing>(null);
  const [listing, setListing] = useState<Listing>(null);
  const [form, setForm] = useState<TaskForm>(null);
  const store = locationId || String(locations[0]?.id ?? '');

  const load = useCallback(async () => {
    if (!store) return;
    try {
      setBoard(await api.get<Board>(`/store-tasks/who-does-what?locationId=${store}`));
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [store]);
  useEffect(() => { setBoard(null); void load(); }, [load]);
  useSocketEvent('org:structure-updated', () => void load());

  const headLink = `/mall/floor-sections?tab=heads&store=${store}&show=department`;
  const needs = board?.needsPerson.filter((n) => !n.departmentMissing) ?? [];
  const missing = board?.needsPerson.filter((n) => n.departmentMissing) ?? [];

  const setBlock = (set: SetRow, key: string) => (
    <div key={key} className="border-t border-ink-100 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="text-sm font-medium text-ink-900">
            {set.floorName ? `${set.floorName}: ` : ''}{set.taskSet} <span className="font-normal text-ink-600">· {plural(set.taskCount, 'task')} a day</span>
            {!set.isActive && <Badge className="ml-2">Off</Badge>}{set.storeOnly && <Badge tone="info" className="ml-2">This store only</Badge>}
          </p>
          <p className="text-xs text-ink-600">
            {set.recipient === 'head' ? 'Goes to the head' : set.recipient === 'floor' ? `Goes to the floor supervisor, else ${set.designations.join(' or ')}` : set.designations.length ? `Goes to staff with the designation ${set.designations.join(' or ')}` : 'Goes to all staff of the department'}
          </p>
          {set.isActive && (set.people.length > 0 ? (
            <ul className="mt-1.5 space-y-0.5 text-sm text-ink-800">
              {set.people.map((p) => <li key={p.employeeId} className="break-words">{p.name}<span className="text-xs text-ink-600"> · {p.why}</span>{p.warning && <Badge tone="warning" className="ml-2">{p.warning}</Badge>}</li>)}
            </ul>
          ) : <p className="mt-1.5 text-sm text-amber-800">{set.needsPerson ?? 'Nobody'}</p>)}
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary btn-sm" onClick={() => setListing({ taskSet: set.taskSet })}>Tasks</button>
          <button type="button" className="btn-secondary btn-sm" onClick={() => setEditing({ set })}>Change who</button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="touch space-y-4">
      <Card className="card-pad"><div className="max-w-sm">
        <Field label="Store"><select className="input" value={store} onChange={(e) => setLocationId(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
      </div></Card>
      {error && <Card className="card-pad flex flex-wrap items-center justify-between gap-3 text-sm text-red-700"><span role="alert">{error}</span><button type="button" className="btn-secondary" onClick={() => void load()}>Try again</button></Card>}
      {!board ? !error && <Card className="card-pad"><Skeleton lines={8} /></Card> : (
        <>
          {needs.length > 0 && (
            <Card className="border-amber-300">
              <h2 className="px-4 pt-4 text-base font-semibold text-ink-900">Needs a person ({needs.length})</h2>
              <p className="px-4 pb-3 text-sm text-ink-600">These tasks are not given to anyone until someone is set.</p>
              <ul className="divide-y divide-ink-100 border-t border-ink-100">
                {needs.map((n, i) => (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
                    <div className="min-w-0 flex-1 basis-56"><p className="text-sm font-medium text-ink-900">{n.place}: {n.taskSet}</p><p className="text-sm text-ink-600">{n.reason}</p></div>
                    {n.recipient === 'head' ? <Link className="btn-primary btn-sm" to={headLink}>Set the head</Link>
                      : n.recipient === 'floor' ? <Link className="btn-primary btn-sm" to="/mall/floor-sections?tab=floors">Set the floor supervisor</Link>
                        : <Link className="btn-secondary btn-sm" to="/admin/employees">Open employees</Link>}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {board.warnings.length > 0 && (
            <Card className="card-pad text-sm">
              <h2 className="font-semibold text-ink-900">Please check</h2>
              <ul className="mt-1 space-y-0.5 text-ink-700">{board.warnings.map((w) => <li key={w.employeeId} className="break-words">{w.name} ({w.taskSets.join(', ')}): {w.warnings.join(', ')}</li>)}</ul>
            </Card>
          )}
          {missing.length > 0 && <p className="text-sm text-ink-600">This store has no department called {[...new Set(missing.map((m) => m.place))].join(', ')}, so the tasks for {missing.length === 1 ? 'it' : 'them'} are not given to anyone.</p>}

          {board.floors.length > 0 && (
            <Card><div className="px-4 py-3"><h2 className="text-base font-semibold text-ink-900">Floors</h2></div>{board.floors.map((set, i) => setBlock(set, `f${i}`))}</Card>
          )}
          {board.departments.filter((d) => !d.missing).map((d) => (
            <Card key={d.name}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="min-w-0">
                  <h2 className="break-words text-base font-semibold text-ink-900">{d.name}</h2>
                  <p className="text-sm text-ink-600">
                    {d.heads.length ? `Head: ${d.heads.map((h) => h.name).join(', ')}` : <>No head set. <Link className="font-medium text-brand-700 underline" to={headLink}>Set the head</Link></>} · {plural(d.staffCount, 'employee')}
                  </p>
                </div>
                <button type="button" className={d.sets.length ? 'btn-ghost btn-sm' : 'btn-secondary btn-sm'} onClick={() => setForm({ departmentName: d.name })}>Add task</button>
              </div>
              {d.sets.length === 0 ? <p className="border-t border-ink-100 px-4 py-3 text-sm text-ink-600">No tasks yet</p> : d.sets.map((set) => setBlock(set, `r${set.ruleId}`))}
            </Card>
          ))}
        </>
      )}
      {board && editing && <RuleModal board={board} set={editing.set} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {board && listing && <TasksModal board={board} taskSet={listing.taskSet} onClose={() => setListing(null)} onChanged={() => void load()} onEdit={(task) => setForm({ task })} onAdd={() => setForm({ taskSet: listing.taskSet })} />}
      {board && form && <TaskModal board={board} form={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); void load(); }} />}
    </div>
  );
}

/** Store Managers change their own store; people with all stores choose. */
function ScopeField({ board, value, onChange, storeOnly }: { board: Board; value: 'store' | 'all'; onChange: (v: 'store' | 'all') => void; storeOnly?: boolean }) {
  if (!board.canChangeAllStores || storeOnly) return <p className="text-sm text-ink-600">This changes {board.locationName} only.</p>;
  return (
    <Field label="Change it for" hint={value === 'all' ? 'A store that has its own version keeps it.' : undefined}>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value as 'store' | 'all')}>
        <option value="store">{board.locationName} only</option>
        <option value="all">All stores</option>
      </select>
    </Field>
  );
}

function RuleModal({ board, set, onClose, onSaved }: { board: Board; set: SetRow; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [scope, setScope] = useState<'store' | 'all'>('store');
  const names = board.departments.filter((d) => !d.missing).map((d) => d.name);
  const current = board.departments.find((d) => d.sets.some((s) => s.ruleId === set.ruleId));
  const [department, setDepartment] = useState(current && !current.missing ? current.name : '');
  const titles = [...new Set([...board.designations, ...set.designations])];
  const [chosen, setChosen] = useState<number[]>(() => set.designations.map((d) => titles.findIndex((t) => same(t, d))).filter((i) => i >= 0));
  const [active, setActive] = useState(set.isActive);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const usesDesignations = set.recipient !== 'head' && set.designations.length > 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.put(`/store-tasks/rules/${set.ruleId}`, {
        locationId: scope === 'all' ? null : board.locationId,
        ...(set.recipient !== 'floor' && department && department !== current?.name ? { departmentName: department } : {}),
        ...(usesDesignations ? { designations: chosen.map((i) => titles[i]) } : {}),
        isActive: active,
      });
      toast('Saved. It applies from the next time tasks are assigned.', 'success');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Who does the ${set.taskSet} tasks`}>
      <form onSubmit={save} className="touch space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {set.recipient !== 'floor' && (
          <Field label={set.recipient === 'head' ? 'The head of' : 'Staff of'} required>
            <select className="input" value={department} required onChange={(e) => setDepartment(e.target.value)}>
              <option value="" disabled>{current?.missing ? `${current.name} (not in this store)` : 'Choose a department'}</option>
              {names.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </Field>
        )}
        {usesDesignations && <MultiSelect label={set.recipient === 'floor' ? 'If the floor has no supervisor, people with' : 'With the designation'} placeholder="Choose one or more" options={titles.map((label, id) => ({ id, label }))} value={chosen} onChange={setChosen} />}
        <label className="flex min-h-11 items-center gap-3 text-sm text-ink-800"><input type="checkbox" className="h-5 w-5" checked={active} onChange={(e) => setActive(e.target.checked)} />Give these tasks out every day</label>
        <ScopeField board={board} value={scope} onChange={setScope} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="submit" className="btn-primary" disabled={busy || (usesDesignations && chosen.length === 0)}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

function TasksModal({ board, taskSet, onClose, onChanged, onEdit, onAdd }: { board: Board; taskSet: string; onClose: () => void; onChanged: () => void; onEdit: (task: SetTask) => void; onAdd: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const tasks = board.setTasks.filter((t) => same(t.taskSet, taskSet));
  const toggle = async (task: SetTask) => {
    setBusy(task.id);
    try {
      await api.put(`/store-tasks/set-tasks/${task.id}`, { locationId: board.locationId, isActive: !task.isActive });
      onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal open onClose={onClose} size="lg" title={`${taskSet} tasks`} description={`Switching a task on or off here changes ${board.locationName} only. Use Edit for all stores.`}
      footer={<div className="touch flex w-full justify-between gap-2"><button type="button" className="btn-secondary" onClick={onAdd}>Add task</button><button type="button" className="btn-primary" onClick={onClose}>Close</button></div>}>
      <ul className="touch divide-y divide-ink-100">
        {[...tasks].sort((a, b) => Number(b.isActive) - Number(a.isActive)).map((t) => (
          <li key={t.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className={t.isActive ? 'break-words text-sm font-medium text-ink-900' : 'break-words text-sm font-medium text-ink-500'}>{t.title}{!t.isActive && ' (off)'}</p>
              {t.description && <p className="break-words text-xs text-ink-600">{t.description}</p>}
              <p className="text-xs text-ink-600">{[SLOT[t.timeSlot], t.requiresEvidence && 'photo or file needed', t.requiresMetric && `number needed: ${t.metricLabel ?? ''}`, t.locationId && 'this store only'].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary btn-sm" onClick={() => onEdit(t)}>Edit</button>
              <button type="button" className="btn-ghost btn-sm" disabled={busy === t.id} aria-label={`Switch ${t.isActive ? 'off' : 'on'} ${t.title}`} onClick={() => void toggle(t)}>{t.isActive ? 'Switch off' : 'Switch on'}</button>
            </div>
          </li>
        ))}
        {tasks.length === 0 && <li className="py-4 text-sm text-ink-600">No tasks yet</li>}
      </ul>
    </Modal>
  );
}

function TaskModal({ board, form, onClose, onSaved }: { board: Board; form: NonNullable<TaskForm>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const { task } = form;
  const [scope, setScope] = useState<'store' | 'all'>('store');
  const [photo, setPhoto] = useState(task?.requiresEvidence ?? false);
  const [metric, setMetric] = useState(task?.requiresMetric ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A task or set that exists in this store only cannot be changed for all stores.
  const setIsLocal = form.taskSet ? board.departments.flatMap((d) => d.sets).some((s) => s.taskSet === form.taskSet && s.storeOnly && !board.setTasks.some((t) => same(t.taskSet, form.taskSet!) && t.locationId === null)) : false;
  const localOnly = task ? task.locationId !== null && task.baseId === task.id : setIsLocal;

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (k: string) => String(fd.get(k) ?? '').trim();
    const body = {
      locationId: scope === 'all' ? null : board.locationId, title: text('title'), description: text('description') || null, priority: text('priority'), timeSlot: text('timeSlot'),
      requiresEvidence: photo, requiresMetric: metric, metricLabel: metric ? text('metricLabel') || null : null, metricUnit: metric ? text('metricUnit') || null : null,
    };
    setBusy(true);
    setError('');
    try {
      if (task) await api.put(`/store-tasks/set-tasks/${task.id}`, body);
      else await api.post('/store-tasks/set-tasks', { ...body, ...(form.taskSet ? { taskSet: form.taskSet } : { departmentName: form.departmentName, recipient: text('recipient') }) });
      toast('Saved. It applies from the next time tasks are assigned.', 'success');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={task ? 'Edit task' : `Add a daily task${form.departmentName ? ` for ${form.departmentName}` : ''}`}>
      <form onSubmit={save} className="touch space-y-4">
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <Field label="Task" required><input name="title" className="input" required minLength={3} maxLength={200} defaultValue={task?.title} /></Field>
        <Field label="Details"><textarea name="description" className="input min-h-16" maxLength={2000} defaultValue={task?.description ?? ''} /></Field>
        {form.departmentName && (
          <Field label="Who does it" required>
            <select name="recipient" className="input" defaultValue="head"><option value="head">The department head</option><option value="staff">All staff of the department</option></select>
          </Field>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="When" required><select name="timeSlot" className="input" defaultValue={task?.timeSlot ?? 'morning'}>{Object.entries(SLOT).map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></Field>
          <Field label="Priority" required><select name="priority" className="input" defaultValue={task?.priority ?? 'medium'}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></Field>
        </div>
        <div>
          <label className="flex min-h-11 items-center gap-3 text-sm text-ink-800"><input type="checkbox" className="h-5 w-5" checked={photo} onChange={(e) => setPhoto(e.target.checked)} />A photo or file is needed to finish it</label>
          <label className="flex min-h-11 items-center gap-3 text-sm text-ink-800"><input type="checkbox" className="h-5 w-5" checked={metric} onChange={(e) => setMetric(e.target.checked)} />A number is needed to finish it</label>
        </div>
        {metric && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Number for" required><input name="metricLabel" className="input" required maxLength={64} defaultValue={task?.metricLabel ?? ''} placeholder="Total sales" /></Field>
            <Field label="Unit"><input name="metricUnit" className="input" maxLength={24} defaultValue={task?.metricUnit ?? ''} placeholder="₹" /></Field>
          </div>
        )}
        <ScopeField board={board} value={scope} onChange={setScope} storeOnly={localOnly} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}
