import { NavLink } from 'react-router-dom';
import { cx } from '../../lib/format';
import { useGlide } from '../../lib/motion';
import { isNative } from '../../lib/native';
import { Icon } from '../icons';

export interface BottomNavItem {
  to: string;
  label: string;
  icon: string;
  badge?: number;
}

/**
 * Mobile app tab bar: four or five main screens plus "More", which opens the full
 * navigation drawer. Sits above the home indicator (safe area).
 */
export function BottomNav({ items, onMore, moreBadge, hideOnDesktop }: { items: BottomNavItem[]; hideOnDesktop?: boolean; onMore: () => void; moreBadge?: number }) {
  const { box, bar } = useGlide('[aria-current="page"]');
  const triggerHaptic = async () => {
    if (!isNative) return;
    try {
      const { Haptics, ImpactStyle } = await import('@capacitor/haptics');
      await Haptics.impact({ style: ImpactStyle.Light });
    } catch {
      /* ignore */
    }
  };

  return (
    <nav
      aria-label="Main"
      className={cx('no-print fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-surface/95 backdrop-blur safe-bottom', hideOnDesktop && 'lg:hidden')}
    >
      <div ref={box} className="relative mx-auto flex max-w-lg">
        <span ref={bar} aria-hidden className="glide pointer-events-none absolute left-0 top-2 flex justify-center opacity-0"><span className="h-7 w-12 rounded-full bg-brand-50" /></span>
        {items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/' || item.to === '/my-section'}
            onClick={() => void triggerHaptic()}
            className={({ isActive }) => cx(
              'tap relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium select-none',
              isActive ? 'text-brand-700' : 'text-ink-500',
            )}
          >
            <>
                <span className="flex h-7 w-12 items-center justify-center rounded-full">
                  <Icon name={item.icon} size={20} />
                </span>
                <span className="max-w-full truncate px-1">{item.label}</span>
                {Boolean(item.badge) && <Dot value={item.badge!} />}
            </>
          </NavLink>
        ))}
        <button
          type="button"
          onClick={() => {
            void triggerHaptic();
            onMore();
          }}
          className="tap relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-ink-500 select-none"
        >
          <span className="flex h-7 w-12 items-center justify-center rounded-full">
            <Icon name="menu" size={20} />
          </span>
          <span>More</span>
          {Boolean(moreBadge) && <Dot value={moreBadge!} />}
        </button>
      </div>
    </nav>
  );
}

function Dot({ value }: { value: number }) {
  return (
    <span className="absolute right-[calc(50%-1.4rem)] top-1.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-4 text-white">
      {value > 99 ? '99+' : value}
    </span>
  );
}
