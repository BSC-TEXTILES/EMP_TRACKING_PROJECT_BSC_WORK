import { cx, formatDayLabel, shiftDate, todayDateString } from '../lib/format';
import { Icon } from './icons';

/** One day at a time: the day before, a chosen date, the day after. `all` shows every day together. */
export function DayPicker({ day, onDay, allowAll = false }: { day: string; onDay: (day: string) => void; allowAll?: boolean }) {
  const today = todayDateString();
  const at = day === 'all' ? today : day;
  const quick = [[today, 'Today'], [shiftDate(today, -1), 'Yesterday'], ...(allowAll ? [['all', 'All days']] : [])];
  const arrow = 'btn-secondary h-11 w-11 shrink-0 justify-center px-0 sm:h-10 sm:w-10';
  return (
    <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-center" role="group" aria-label="Which day">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none">
        <button type="button" className={arrow} aria-label="Day before" title="Day before" onClick={() => onDay(shiftDate(at, -1))}><Icon name="chevronLeft" size={18} /></button>
        <input type="date" className="input h-11 min-w-0 flex-1 sm:h-10 sm:w-40 sm:flex-none" aria-label="Date" value={day === 'all' ? '' : day} onChange={(e) => e.target.value && onDay(e.target.value)} />
        <button type="button" className={arrow} aria-label="Next day" title="Next day" disabled={day === 'all'} onClick={() => onDay(shiftDate(at, 1))}><Icon name="chevronRight" size={18} /></button>
      </div>
      <div className="flex gap-1 rounded-lg bg-ink-100 p-1 [&>button]:flex-1 sm:[&>button]:flex-none">
        {quick.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={day === value} onClick={() => onDay(value)}
            className={cx('min-h-9 whitespace-nowrap rounded-md px-3 text-sm font-medium sm:min-h-8', day === value ? 'bg-surface text-ink-900 shadow-sm' : 'text-ink-600 hover:text-ink-900')}>{label}</button>
        ))}
      </div>
      {!quick.some(([value]) => value === day) && <p className="text-sm font-medium text-ink-800">{formatDayLabel(day)}</p>}
    </div>
  );
}
