import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fileUrl, photoUrl } from '../lib/api';
import { cx } from '../lib/format';
import { useDialogBehavior } from './ui';
import { Icon } from './icons';

/** Small pictures of the photos added to a task. A tap opens them in full size, one after the other. */
export function TaskPhotos({ ids, title, about, size = 'md', limit }: { ids: number[]; title: string; about?: string; size?: 'sm' | 'md' | 'lg'; limit?: number }) {
  const [open, setOpen] = useState<number | null>(null);
  const [missing, setMissing] = useState<number[]>([]);
  if (ids.length === 0) return null;
  const shown = limit ? ids.slice(0, limit) : ids;
  const box = { sm: 'h-10 w-10', md: 'h-16 w-16', lg: 'h-24 w-24 sm:h-28 sm:w-28' }[size];
  return (
    <>
      <ul className="flex flex-wrap gap-2">
        {shown.map((id, i) => (
          <li key={id}>
            <button type="button" className={cx('relative block overflow-hidden rounded-lg border border-ink-200 bg-ink-100 hover:border-brand-500', box)} aria-label={`Open photo ${i + 1} of ${ids.length}: ${title}`}
              onClick={(e) => { e.stopPropagation(); setOpen(i); }}>
              {missing.includes(id) ? <span className="flex h-full w-full items-center justify-center text-ink-500" title="This photo is no longer on the server"><Icon name="image" size={18} /></span>
                : <img src={photoUrl(id)} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" onError={() => setMissing((list) => [...list, id])} />}
              {i === shown.length - 1 && ids.length > shown.length && <span className="absolute inset-0 flex items-center justify-center bg-ink-900/60 text-sm font-semibold text-white">+{ids.length - shown.length}</span>}
            </button>
          </li>
        ))}
      </ul>
      {open !== null && <PhotoViewer ids={ids} start={open} title={title} about={about} onClose={() => setOpen(null)} />}
    </>
  );
}

function PhotoViewer({ ids, start, title, about, onClose }: { ids: number[]; start: number; title: string; about?: string; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const [failed, setFailed] = useState(false);
  const dialog = useDialogBehavior<HTMLDivElement>({ open: true, onClose });
  const touch = useRef<number | null>(null);
  const move = (by: number) => { setFailed(false); setAt((n) => (n + by + ids.length) % ids.length); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ids.length < 2) return;
      if (e.key === 'ArrowRight') move(1);
      if (e.key === 'ArrowLeft') move(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.length]);
  const round = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70';
  return createPortal(
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Photos of ${title}`} data-dialog-root className="fixed inset-0 z-[60] flex flex-col bg-black/90 text-white outline-none" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-start gap-3 p-3 sm:p-4">
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold sm:text-base">{title}</p>
          <p className="text-xs text-white/80">{[about, ids.length > 1 ? `Photo ${at + 1} of ${ids.length}` : null].filter(Boolean).join(' · ')}</p>
        </div>
        <a href={fileUrl(ids[at], true)} className={round} aria-label="Download this photo" title="Download"><Icon name="download" size={18} /></a>
        <button type="button" className={round} aria-label="Close" onClick={onClose}><Icon name="x" size={20} /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-4" onClick={onClose}
        onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
        onTouchEnd={(e) => { const by = touch.current === null ? 0 : e.changedTouches[0].clientX - touch.current; touch.current = null; if (ids.length > 1 && Math.abs(by) > 50) move(by < 0 ? 1 : -1); }}>
        {failed ? <p className="text-sm">This photo cannot be opened. It may have been removed.</p>
          : <img key={ids[at]} src={photoUrl(ids[at])} alt={`Photo ${at + 1} of ${title}`} onError={() => setFailed(true)} onClick={(e) => e.stopPropagation()} className="max-h-full max-w-full rounded-lg object-contain" />}
        {ids.length > 1 && (
          <>
            <button type="button" className={cx(round, 'absolute left-3')} aria-label="Photo before" onClick={(e) => { e.stopPropagation(); move(-1); }}><Icon name="chevronLeft" size={22} /></button>
            <button type="button" className={cx(round, 'absolute right-3')} aria-label="Next photo" onClick={(e) => { e.stopPropagation(); move(1); }}><Icon name="chevronRight" size={22} /></button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
