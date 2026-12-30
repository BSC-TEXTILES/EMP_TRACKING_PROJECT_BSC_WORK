import { useEffect, useState } from 'react';
import { useApi } from '../../lib/hooks';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import { formatDate, formatTime } from '../../lib/format';
import type { TaskSummary } from '../../lib/types';
import { EmptyState, Pagination, Skeleton } from '../../components/ui';
import { TaskPhotos } from '../../components/TaskPhotos';
import { displayName, type TaskListResponse } from './taskConfig';

/** Every photo that was added to a task on the chosen day, with who added it. */
export function PhotosTab({ day, locationId, view, assigneeId, onOpen }: { day: string; locationId: string; view: string; assigneeId: string; onOpen: (task: TaskSummary) => void }) {
  const [page, setPage] = useState(1);
  const filter = new URLSearchParams({ view, photos: 'true', ...(day !== 'all' ? { day } : {}), ...(locationId ? { locationId } : {}), ...(assigneeId ? { assigneeId } : {}) }).toString();
  useEffect(() => setPage(1), [filter]);
  const query = `${filter}&pageSize=24&page=${page}&sort=due&dir=desc`;
  const { data, error, reload } = useApi<TaskListResponse>(`/tasks?${query}`, [query]);
  useSocketEvent('task:updated', () => void reload());
  if (error && !data) return <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-4"><p className="text-sm text-red-700">{error}</p><button type="button" className="btn-secondary" onClick={() => void reload()}>Try again</button></div>;
  if (!data) return <div className="card p-4"><Skeleton lines={8} /></div>;
  if (data.items.length === 0) return <div className="card"><EmptyState title="No photos on this day" description="Photos appear here as soon as someone adds one to a task. Choose another day to see earlier photos." /></div>;
  return (
    <section aria-label="Photos of tasks">
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.items.map((t) => {
          const at = t.submittedAt ?? t.completedAt;
          const who = displayName(t.assigneeNames);
          const when = [formatDate(t.startDate ?? t.dueDate ?? at), at ? formatTime(at) : null].filter(Boolean).join(', ');
          return (
            <li key={t.id} className="card flex flex-col gap-3 p-4">
              <div className="min-w-0">
                <button type="button" className="break-words text-left text-sm font-semibold text-ink-900 hover:text-brand-700 hover:underline" onClick={() => onOpen(t)}>{t.title}</button>
                <p className="mt-0.5 text-xs text-ink-600">{[who, t.locationCodes, when].filter(Boolean).join(' · ')}</p>
                {t.metricValue !== null && t.metricValue !== undefined && <p className="mt-1 text-sm text-ink-800">{t.metricLabel ?? 'Number'}: <strong className="font-semibold tabular-nums">{t.metricValue.toLocaleString('en-IN')}</strong></p>}
                {t.note && <p className="mt-1 break-words text-sm text-ink-700">{t.note}</p>}
              </div>
              <TaskPhotos ids={t.photoIds ?? []} title={t.title} about={`${who}, ${when}`} size="lg" />
            </li>
          );
        })}
      </ul>
      <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
    </section>
  );
}
