import { StatCard } from '../../components/ui';
import { Icon } from '../../components/icons';
import { cx } from '../../lib/format';
import { SLOTS, type TaskListSummary } from './taskConfig';

export type SummaryFilter = '' | 'assigned' | 'in_progress' | 'review' | 'completed' | 'overdue';

const SUMMARY_CARDS: { id: SummaryFilter; label: string; hint: string; icon: string; tone: 'brand' | 'success' | 'warning' | 'danger' | 'neutral' }[] = [
  { id: '', label: 'Total tasks', hint: 'All scheduled store operations', icon: 'tasks', tone: 'brand' },
  { id: 'assigned', label: 'Assigned and ready', hint: 'Ready to accept or start', icon: 'inbox', tone: 'brand' },
  { id: 'in_progress', label: 'In progress', hint: 'Being worked on now', icon: 'activity', tone: 'warning' },
  { id: 'review', label: 'Under review', hint: 'Waiting for manager sign-off', icon: 'eye', tone: 'neutral' },
  { id: 'completed', label: 'Verified and done', hint: 'Finished and approved', icon: 'checkCircle', tone: 'success' },
  { id: 'overdue', label: 'Overdue', hint: 'Past the deadline', icon: 'alertTriangle', tone: 'danger' },
];

/** Live database metric cards with interactive filter toggles. */
export function SummaryCards({
  summary,
  active,
  loading,
  onSelect,
}: {
  summary?: TaskListSummary;
  active: SummaryFilter;
  loading: boolean;
  onSelect: (id: SummaryFilter) => void;
}) {
  const getCount = (id: SummaryFilter): number | null => {
    if (!summary) return null;
    switch (id) {
      case '':
        return summary.total;
      case 'assigned':
        return summary.stages.assigned;
      case 'in_progress':
        return summary.stages.in_progress;
      case 'review':
        return summary.stages.review;
      case 'completed':
        return summary.completed;
      case 'overdue':
        return summary.overdue;
    }
  };

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {SUMMARY_CARDS.map((card) => {
        const count = getCount(card.id);
        const selected = active === card.id;
        return (
          <StatCard key={card.label} label={card.label} hint={card.hint} tone={card.tone} icon={<Icon name={card.icon} size={18} />} active={selected}
            value={count === null ? (loading ? <span className="inline-block h-7 w-12 animate-pulse rounded bg-ink-200" /> : '—') : count.toLocaleString()}
            onClick={() => onSelect(selected && card.id !== '' ? '' : card.id)} />
        );
      })}
    </div>
  );
}

/** Daily Store SOP Operational Pipeline cards */
export function SlotCards({
  slots,
  active,
  onSelect,
}: {
  slots?: Record<string, { total: number; done: number }>;
  active: string;
  onSelect: (slot: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {SLOTS.map((slot) => {
        const stats = slots?.[slot.id] ?? { total: 0, done: 0 };
        const percent = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
        const selected = active === slot.id;
        const isComplete = percent === 100 && stats.total > 0;

        return (
          <button
            key={slot.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onSelect(selected ? '' : slot.id)}
            className={cx(
              'card group relative flex min-w-0 flex-col justify-between p-4 text-left transition',
              'hover:border-brand-600 hover:shadow-sm',
              selected
                ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600'
                : '',
            )}
          >
            {/* Top row: Icon, Title, and Hours */}
            <div className="flex items-start gap-3">
              <span
                className={cx(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors',
                  selected
                    ? 'bg-brand-700 text-white shadow-sm'
                    : isComplete
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400'
                      : 'bg-brand-50 text-brand-700 dark:bg-brand-950/40 dark:text-brand-300',
                )}
              >
                <Icon name={slot.icon} size={19} strokeWidth={2.2} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-sm font-semibold text-ink-900 group-hover:text-brand-700">
                    {slot.label}
                  </span>
                  <span
                    className={cx(
                      'shrink-0 text-sm font-bold tabular-nums',
                      isComplete ? 'text-emerald-600' : 'text-brand-700',
                    )}
                  >
                    {percent}%
                  </span>
                </div>
                <span className="inline-block rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-semibold text-ink-600 dark:bg-ink-800 dark:text-ink-300">
                  {slot.hours}
                </span>
              </div>
            </div>

            {/* Description */}
            <p className="mt-2 text-xs text-ink-600 leading-normal break-words" title={slot.desc}>
              {slot.desc}
            </p>

            {/* Progress bar and task stats */}
            <div className="mt-3 w-full border-t border-ink-100 pt-2.5 dark:border-ink-800/80">
              <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                <div
                  className={cx(
                    'h-full rounded-full transition-all duration-300',
                    isComplete ? 'bg-emerald-500' : 'bg-brand-600',
                  )}
                  style={{ width: `${percent}%` }}
                />
              </div>
              <div className="mt-2 flex items-center justify-between text-xs font-medium">
                <span className="text-ink-600">
                  <strong className="font-bold text-ink-900 tabular-nums">{stats.done}</strong>
                  <span className="text-ink-400"> / </span>
                  <span className="tabular-nums">{stats.total}</span> completed
                </span>
                <span
                  className={cx(
                    'text-[11px] font-bold uppercase tracking-wide',
                    selected ? 'text-brand-700 underline' : 'text-ink-400 group-hover:text-brand-700',
                  )}
                >
                  {selected ? 'Filtering' : 'View shift'}
                </span>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
