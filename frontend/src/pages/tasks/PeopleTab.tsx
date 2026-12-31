import { useState } from 'react';
import { useApi } from '../../lib/hooks';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { cx, formatTime } from '../../lib/format';
import type { TaskSummary } from '../../lib/types';
import { Avatar, EmptyState, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { TaskPhotos } from '../../components/TaskPhotos';
import type { TaskListResponse } from './taskConfig';

export interface DayPerson {
  id: number; name: string; code: string; photoUrl: string | null; designation: string | null; department: string | null; store: string | null;
  total: number; done: number; toCheck: number; sentBack: number; late: number; photos: number; lastDoneAt: string | null;
}

const DONE = ['completed', 'verified', 'approved', 'pending_approval'];

/** What one person did in a task: finished or not, the number, the note and the photos. */
export function TaskLine({ task, onOpen }: { task: TaskSummary; onOpen: (task: TaskSummary) => void }) {
  const done = DONE.includes(task.status);
  const at = task.submittedAt ?? task.completedAt;
  const state = task.status === 'pending_approval' ? 'Done, waiting to be checked' : done ? 'Done and checked' : task.status === 'rejected' ? 'Sent back' : task.status === 'cancelled' ? 'Cancelled'
    : task.isOverdue ? 'Not done, late' : ['in_progress', 'accepted'].includes(task.status) ? 'Started' : task.status === 'on_hold' ? 'On hold' : 'Not done yet';
  return (
    <li className="flex items-start gap-3 py-3">
      <Icon name={done ? 'checkCircle' : 'clock'} size={18} className={cx('mt-0.5 shrink-0', done ? 'text-emerald-700' : task.isOverdue || task.status === 'rejected' ? 'text-red-700' : 'text-ink-400')} />
      <div className="min-w-0 flex-1">
        <button type="button" className="block max-w-full break-words text-left text-sm font-medium text-ink-900 hover:text-brand-700 hover:underline" onClick={() => onOpen(task)}>{task.title}</button>
        <p className={cx('text-xs', task.status === 'rejected' || (task.isOverdue && !done) ? 'font-medium text-red-700' : 'text-ink-600')}>{state}{done && at ? ` · ${formatTime(at)}` : ''}</p>
        {task.requiresMetric && <p className="mt-0.5 text-sm text-ink-800">{task.metricLabel ?? 'Number'}: <strong className="font-semibold tabular-nums">{task.metricValue === null || task.metricValue === undefined ? 'not entered' : `${task.metricValue.toLocaleString('en-IN')}${task.metricUnit ? ` ${task.metricUnit}` : ''}`}</strong></p>}
        {task.note && <p className="mt-0.5 break-words text-sm text-ink-700">{task.note}</p>}
        {(task.photoIds?.length ?? 0) > 0 && <div className="mt-2"><TaskPhotos ids={task.photoIds!} title={task.title} about={task.assigneeNames ?? undefined} limit={6} /></div>}
        {task.requiresEvidence && !task.photoIds?.length && done && <p className="mt-0.5 text-xs text-ink-600">No photo added</p>}
      </div>
    </li>
  );
}

function PersonTasks({ person, day, onOpen }: { person: DayPerson; day: string; onOpen: (task: TaskSummary) => void }) {
  const { data, error, reload } = useApi<TaskListResponse>(`/tasks?view=all&assigneeId=${person.id}&day=${day}&pageSize=200`, [person.id, day]);
  useSocketEvent('task:updated', () => void reload());
  if (error && !data) return <p role="alert" className="py-3 text-sm text-red-700">{error}</p>;
  if (!data) return <div className="py-3"><Skeleton lines={4} /></div>;
  return <ul className="divide-y divide-ink-100">{data.items.filter((t) => t.status !== 'cancelled').sort((a, b) => a.id - b.id).map((t) => <TaskLine key={t.id} task={t} onOpen={onOpen} />)}</ul>;
}

/** Everyone with tasks on a day. A tap on a person shows what they did. */
export function PeopleTab({ day, locationId, onOpen }: { day: string; locationId: string; onOpen: (task: TaskSummary) => void }) {
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState<'all' | 'open' | 'done'>('all');
  const [open, setOpen] = useState<number | null>(null);
  const query = new URLSearchParams({ day, ...(locationId ? { locationId } : {}) }).toString();
  const { data, error, reload } = useApi<{ people: DayPerson[] }>(`/tasks/people?${query}`, [query]);
  useSocketEvent('task:updated', () => void reload());
  useSocketEvent('task:created', () => void reload());
  if (error && !data) return <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4"><p className="text-sm text-red-700">{error}</p><button type="button" className="btn-secondary" onClick={() => void reload()}>Try again</button></div>;
  if (!data) return <div className="card p-4"><Skeleton lines={8} /></div>;
  const term = search.trim().toLowerCase();
  const complete = (p: DayPerson) => p.done === p.total;
  const people = data.people.filter((p) => (only === 'all' || (only === 'done') === complete(p)) && (!term || [p.name, p.code, p.designation, p.department].some((v) => v?.toLowerCase().includes(term))));
  const finished = data.people.filter(complete).length;
  return (
    <section className="card overflow-hidden" aria-label="Tasks by person">
      <div className="flex flex-col gap-3 border-b border-ink-100 p-3 sm:flex-row sm:items-center sm:p-4">
        <div className="relative sm:w-72">
          <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
          <input className="input h-11 pl-9 sm:h-10" placeholder="Search a person or designation" aria-label="Search a person" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex gap-1 self-start rounded-lg bg-ink-100 p-1 sm:self-auto">
          {([['all', `Everyone (${data.people.length})`], ['open', `Not finished (${data.people.length - finished})`], ['done', `Finished (${finished})`]] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={only === value} onClick={() => setOnly(value)} className={cx('min-h-9 rounded-md px-2.5 text-sm font-medium sm:min-h-8', only === value ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-600 hover:text-ink-900')}>{label}</button>
          ))}
        </div>
      </div>
      {people.length === 0 ? <EmptyState title={data.people.length === 0 ? 'Nobody had tasks on this day' : 'Nobody matches'} description={data.people.length === 0 ? 'Choose another day or store.' : 'Clear the search to see everyone.'} /> : (
        <ul className="divide-y divide-ink-100">
          {people.map((p) => {
            const shown = open === p.id;
            return (
              <li key={p.id}>
                <button type="button" aria-expanded={shown} className="flex min-h-16 w-full items-center gap-3 px-3 py-3 text-left hover:bg-ink-50 sm:px-4" onClick={() => setOpen(shown ? null : p.id)}>
                  <Avatar name={p.name} src={p.photoUrl} size={38} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink-900">{p.name}</span>
                    <span className="block truncate text-xs text-ink-600">{[p.designation, p.department, p.store].filter(Boolean).join(' · ')}</span>
                    <span className="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-600 md:hidden">
                      <span className="font-medium text-ink-900">{p.done} of {p.total} done</span>{p.late > 0 && <span className="font-medium text-red-700">{p.late} late</span>}{p.photos > 0 && <span>{p.photos} photo{p.photos === 1 ? '' : 's'}</span>}
                    </span>
                  </span>
                  <span className="hidden w-64 shrink-0 md:block">
                    <span className="flex justify-between text-xs"><span className="font-medium text-ink-900">{p.done} of {p.total} done</span><span className="text-ink-600">{p.lastDoneAt ? `last at ${formatTime(p.lastDoneAt)}` : ''}</span></span>
                    <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-ink-200"><span className={cx('block h-full rounded-full', complete(p) ? 'bg-emerald-600' : 'bg-brand-600')} style={{ width: `${(p.done / p.total) * 100}%` }} /></span>
                  </span>
                  <span className="hidden w-40 shrink-0 flex-wrap justify-end gap-1 lg:flex">
                    {p.late > 0 && <span className="badge bg-red-50 text-red-700">{p.late} late</span>}
                    {p.sentBack > 0 && <span className="badge bg-amber-50 text-amber-800">{p.sentBack} sent back</span>}
                    {p.photos > 0 && <span className="badge bg-ink-100 text-ink-700"><Icon name="camera" size={12} /> {p.photos}</span>}
                  </span>
                  <Icon name="chevronDown" size={18} className={cx('shrink-0 text-ink-400 transition-transform', shown && 'rotate-180')} />
                </button>
                {shown && <div className="border-t border-ink-100 bg-ink-50/60 px-4 sm:pl-16"><PersonTasks person={p} day={day} onOpen={onOpen} /></div>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
