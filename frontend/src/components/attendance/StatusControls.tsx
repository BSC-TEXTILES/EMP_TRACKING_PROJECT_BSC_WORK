import { cx } from '../../lib/format';
import { Icon } from '../icons';
import { CHOICES, asChoice, choiceClass, choiceLabel, type AnyStatus, type HalfSession } from './attendanceShared';

type Props = {
  name: string;
  status: AnyStatus;
  session?: HalfSession | null;
  /** The person's weekly off: only then can the day be set back to Weekly Off. */
  offDay?: boolean;
  /** A future date takes only Leave and Holiday. */
  future?: boolean;
  disabled?: boolean;
  onChange: (status: AnyStatus, session: HalfSession | null) => void;
};

const allowed = (value: AnyStatus, future?: boolean) => !future || value === 'leave' || value === 'holiday' || value === 'weekly_off';

/** The status dropdown of the web tables, in the colour of the chosen status. */
export function StatusSelect({ name, status, session, offDay, future, disabled, onChange }: Props) {
  const current = asChoice(status);
  const listed = CHOICES.some((c) => c.value === current);
  return (
    <div className="flex items-center gap-1.5">
      <select aria-label={`Attendance for ${name}`} disabled={disabled} value={current === 'not_marked' ? '' : current}
        className={cx('h-9 w-40 rounded-full border px-3 text-sm font-semibold disabled:opacity-70', choiceClass(status))}
        onChange={(e) => { const v = e.target.value as AnyStatus; onChange(v, v === 'half_day' ? 'morning' : null); }}>
        <option value="" disabled className="bg-surface text-ink-900">Not marked</option>
        {CHOICES.map((c) => <option key={c.value} value={c.value} disabled={!allowed(c.value, future)} className={c.cls}>{c.label}</option>)}
        {(offDay || current === 'weekly_off') && <option value="weekly_off" className="bg-surface text-ink-900">Weekly Off</option>}
        {!listed && current !== 'not_marked' && current !== 'weekly_off' && <option value={current} className="bg-surface text-ink-900">{choiceLabel(current)}</option>}
      </select>
      {current === 'half_day' && (
        <select aria-label={`Half worked by ${name}`} disabled={disabled} value={session ?? 'morning'} className="input h-9 w-28 text-sm" onChange={(e) => onChange('half_day', e.target.value as HalfSession)}>
          <option value="morning">Morning</option>
          <option value="afternoon">Afternoon</option>
        </select>
      )}
    </div>
  );
}

/** The same choices for phones: the everyday ones are buttons in one row, the rest open from the last one. */
export function StatusButtons({ name, status, session, offDay, future, disabled, onChange }: Props) {
  const current = asChoice(status);
  const base = 'min-h-11 rounded-lg border px-1 text-sm font-medium leading-tight disabled:opacity-60';
  const off = 'border-ink-300 bg-surface text-ink-700 active:bg-ink-100';
  // A future day takes only Leave and Holiday, so those are the buttons there.
  const quick = CHOICES.filter((c) => (future ? allowed(c.value, true) : c.value === 'present' || c.value === 'absent' || c.value === 'half_day'));
  const more: { value: AnyStatus; label: string }[] = future ? [] : CHOICES.filter((c) => !quick.includes(c));
  if (offDay || current === 'weekly_off') more.push({ value: 'weekly_off', label: 'Weekly Off' });
  if (current === 'on_duty') more.push({ value: 'on_duty', label: 'On Duty' });
  const inMore = more.some((c) => c.value === current);
  return (
    <div className="space-y-1.5">
      <div className="grid auto-cols-fr grid-flow-col gap-1.5" role="group" aria-label={`Attendance for ${name}`}>
        {quick.map((c) => (
          <button key={c.value} type="button" disabled={disabled} aria-pressed={current === c.value}
            onClick={() => { if (current !== c.value) onChange(c.value, c.value === 'half_day' ? 'morning' : null); }}
            className={cx(base, current === c.value ? c.cls : off)}>{c.label}</button>
        ))}
        {more.length > 0 && (
          <span className={cx(base, 'relative flex items-center justify-center gap-0.5 text-center focus-within:ring-2 focus-within:ring-brand-500', inMore ? choiceClass(current) : off, disabled && 'opacity-60')}>
            {inMore ? choiceLabel(current) : 'More'}<Icon name="chevronDown" size={14} className="shrink-0" />
            <select aria-label={`Other attendance for ${name}`} disabled={disabled} value={inMore ? current : ''} className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              onChange={(e) => onChange(e.target.value as AnyStatus, null)}>
              <option value="" disabled>Choose</option>
              {more.map((c) => <option key={c.value} value={c.value} disabled={c.value === 'on_duty'}>{c.label}</option>)}
            </select>
          </span>
        )}
      </div>
      {current === 'half_day' && (
        <div className="grid grid-cols-2 gap-1.5" role="group" aria-label={`Half worked by ${name}`}>
          {(['morning', 'afternoon'] as const).map((h) => (
            <button key={h} type="button" disabled={disabled} aria-pressed={(session ?? 'morning') === h} onClick={() => { if ((session ?? 'morning') !== h) onChange('half_day', h); }}
              className={cx(base, (session ?? 'morning') === h ? 'border-amber-400 bg-amber-100 text-amber-950' : off)}>{h === 'morning' ? 'Morning' : 'Afternoon'}</button>
          ))}
        </div>
      )}
    </div>
  );
}
