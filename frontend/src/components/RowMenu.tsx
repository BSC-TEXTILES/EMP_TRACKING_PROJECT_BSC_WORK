import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../lib/format';
import { Icon } from './icons';

export interface RowAction { label: string; icon: string; onSelect: () => void; danger?: boolean }

/** The less used actions of one row, behind a button with three dots. Drawn above the page, so a scrolling table does not cut it off. */
export function RowMenu({ label, actions }: { label: string; actions: RowAction[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return;
    const at = button.current.getBoundingClientRect();
    const box = menu.current.getBoundingClientRect();
    const below = at.bottom + 4 + box.height <= window.innerHeight;
    setPlace({ top: below ? at.bottom + 4 : Math.max(8, at.top - box.height - 4), left: Math.max(8, Math.min(at.right - box.width, window.innerWidth - box.width - 8)) });
    menu.current.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    const outside = (e: MouseEvent) => { if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); button.current?.focus(); }
      if (e.key === 'Tab') close();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const list = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
      const now = list.indexOf(document.activeElement as HTMLButtonElement);
      list[(now + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  if (actions.length === 0) return null;
  return (
    <>
      <button ref={button} type="button" className="btn-ghost btn-sm h-9 w-9 px-0" aria-haspopup="menu" aria-expanded={open} aria-label={label} title="More actions" onClick={() => { setPlace(null); setOpen(!open); }}>
        <Icon name="moreVertical" size={18} />
      </button>
      {open && createPortal(
        <div ref={menu} role="menu" aria-label={label} style={{ top: place?.top ?? 0, left: place?.left ?? 0, visibility: place ? 'visible' : 'hidden' }}
          className="fixed z-50 min-w-48 rounded-lg border border-ink-200 bg-surface py-1 shadow-lg">
          {actions.map((a) => (
            <button key={a.label} type="button" role="menuitem" onClick={() => { setOpen(false); a.onSelect(); }}
              className={cx('flex min-h-10 w-full items-center gap-2.5 px-3.5 text-left text-sm font-medium hover:bg-ink-100 focus:bg-ink-100 focus:outline-none', a.danger ? 'text-red-700' : 'text-ink-800')}>
              <Icon name={a.icon} size={16} className="shrink-0" /> {a.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
