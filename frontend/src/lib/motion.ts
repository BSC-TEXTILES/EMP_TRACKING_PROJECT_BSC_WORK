import { useLayoutEffect, useRef } from 'react';

/** Movement shows what changed: where a page came from, which tab is chosen, that a window closed. The timings are in index.css. */
export const lessMotion = (): boolean => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/** After a tap that changes a list further down: shows its beginning, if it is not on the screen yet. */
export function showList(el: Element | null): void {
  if (!el) return;
  const top = el.getBoundingClientRect().top;
  if (top < 0 || top > window.innerHeight * 0.6) el.scrollIntoView({ block: 'start', behavior: lessMotion() ? 'auto' : 'smooth' });
}

const LEAVE_MS = 180;

/**
 * React takes a closed window away at once. A still copy of it stays for a moment to leave smoothly;
 * the copy cannot be clicked, focused or read out.
 */
export function leaveSmoothly(root: Element | null): void {
  if (!root || lessMotion() || document.visibilityState !== 'visible' || root.querySelector('video, iframe, canvas')) return;
  const copy = root.cloneNode(true) as HTMLElement;
  for (const el of [copy, ...copy.querySelectorAll('*')]) for (const name of ['id', 'role', 'name', 'data-dialog-root', 'aria-live']) el.removeAttribute(name);
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  copy.classList.add('is-closing');
  const scrolled = [...root.querySelectorAll('.scroll-area')].map((el) => el.scrollTop);
  document.body.appendChild(copy);
  copy.querySelectorAll('.scroll-area').forEach((el, i) => { el.scrollTop = scrolled[i] ?? 0; });
  window.setTimeout(() => copy.remove(), LEAVE_MS);
}

/** A marker that glides to the chosen item inside `box`. Put both refs in place; `box` must be positioned. */
export function useGlide(chosen: string) {
  const box = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  const place = (glide: boolean) => {
    const item = box.current?.querySelector<HTMLElement>(chosen);
    const b = bar.current;
    if (!b) return;
    if (!item || item.offsetWidth === 0) {
      b.style.opacity = '0';
      placed.current = false;
      return;
    }
    const jump = !glide || !placed.current;
    if (jump) b.style.transition = 'none';
    b.style.width = `${item.offsetWidth}px`;
    b.style.transform = `translateX(${item.offsetLeft}px)`;
    b.style.opacity = '1';
    if (jump) {
      void b.offsetWidth;
      b.style.transition = '';
    }
    placed.current = true;
  };
  useLayoutEffect(() => place(true));
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return;
    let first = true;
    const watch = new ResizeObserver(() => {
      if (!first || !placed.current) place(false);
      first = false;
    });
    watch.observe(box.current);
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { box, bar };
}
