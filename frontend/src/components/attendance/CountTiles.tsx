import { cx } from '../../lib/format';

export interface CountTile { key: string; label: string; value?: number; hint?: string; tone: 'neutral' | 'success' | 'danger' | 'brand' | 'warning' | 'violet' | 'sky'; active?: boolean; onClick?: () => void }

const DOT: Record<CountTile['tone'], string> = { neutral: 'bg-ink-400', success: 'bg-emerald-600', danger: 'bg-red-600', brand: 'bg-blue-600', warning: 'bg-amber-500', violet: 'bg-violet-600', sky: 'bg-sky-500' };

/** How far the day is, and one small button per status. A tap shows only those people. */
export function CountTiles({ tiles, marked, total, className }: { tiles: CountTile[]; marked?: number; total?: number; className?: string }) {
  const percent = total ? Math.round(((marked ?? 0) / total) * 100) : 0;
  return (
    <section className={cx('card overflow-hidden', className)} aria-label="Attendance of the day">
      {marked !== undefined && total !== undefined && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-ink-100 px-4 py-3">
          <p className="text-sm text-ink-700"><strong className="text-lg font-semibold tabular-nums text-ink-900">{marked}</strong> of <span className="tabular-nums">{total}</span> people marked</p>
          <div className="h-2 min-w-32 flex-1 overflow-hidden rounded-full bg-ink-200" role="progressbar" aria-label="People marked" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className={cx('h-full rounded-full transition-[width]', percent === 100 ? 'bg-emerald-600' : 'bg-brand-600')} style={{ width: `${percent}%` }} />
          </div>
          <span className="text-sm font-semibold tabular-nums text-ink-900">{percent}%</span>
        </div>
      )}
      <div className="grid grid-cols-3 gap-1.5 p-2 sm:grid-cols-4 xl:grid-flow-col xl:auto-cols-fr xl:grid-cols-none">
        {tiles.map((t) => (
          <button key={t.key} type="button" aria-pressed={t.active} title={t.hint || undefined} onClick={t.onClick}
            className={cx('min-w-0 rounded-lg border px-3 py-2 text-left', t.active ? 'border-brand-600 bg-brand-50' : 'border-transparent hover:bg-ink-100')}>
            <span className="flex items-center gap-1.5 text-xs font-medium text-ink-600"><span className={cx('h-2 w-2 shrink-0 rounded-full', DOT[t.tone])} aria-hidden /><span className="truncate">{t.label}</span></span>
            <span className="mt-0.5 block text-xl font-semibold leading-tight tabular-nums text-ink-900">{t.value ?? '–'}</span>
            {t.hint && <span className="hidden truncate text-xs text-ink-600 sm:block">{t.hint}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}
