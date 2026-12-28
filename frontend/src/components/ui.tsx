import { Link } from 'react-router-dom';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cx, initials, priorityTone, statusTone, titleize } from '../lib/format';
import { leaveSmoothly, lessMotion, useGlide } from '../lib/motion';
import { mediaUrl } from '../lib/native';
import { Icon } from './icons';

export function Avatar({
  name,
  src,
  size = 36,
  className,
  online,
}: {
  name?: string | null;
  src?: string | null;
  size?: number;
  className?: string;
  online?: boolean;
}) {
  const style = { width: size, height: size, fontSize: Math.max(10, size * 0.36) };
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const image = src && !failed ? (
    <img
      src={mediaUrl(src)}
      alt={name ?? 'Employee'}
      style={style}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={cx('rounded-full object-cover border border-ink-200', className)}
    />
  ) : (
    <span
      style={style}
      className={cx('inline-flex shrink-0 items-center justify-center rounded-full bg-brand-100 font-semibold text-brand-800', className)}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
  if (online === undefined) return image;
  return (
    <span className="relative inline-flex shrink-0">
      {image}
      <span
        className={cx(
          'absolute bottom-0 right-0 block rounded-full ring-2 ring-white',
          online ? 'bg-emerald-500' : 'bg-ink-300',
        )}
        style={{ width: Math.max(7, size * 0.26), height: Math.max(7, size * 0.26) }}
        title={online ? 'Online' : 'Offline'}
      />
    </span>
  );
}

export function Badge({ children, tone = 'neutral', className }: { children: ReactNode; tone?: string; className?: string }) {
  const tones: Record<string, string> = {
    neutral: 'bg-ink-100 text-ink-600',
    brand: 'bg-brand-100 text-brand-700',
    success: 'bg-emerald-100 text-emerald-700',
    warning: 'bg-amber-100 text-amber-700',
    danger: 'bg-red-100 text-red-700',
    info: 'bg-sky-100 text-sky-700',
  };
  return <span className={cx('badge', tones[tone] ?? tones.neutral, className)}>{children}</span>;
}

export function StatusBadge({ status, className }: { status?: string | null; className?: string }) {
  if (!status) return null;
  const tone = statusTone[status] ?? 'bg-ink-100 text-ink-600';
  return <span className={cx('badge', tone, className)}>{titleize(status)}</span>;
}

export function PriorityBadge({ priority }: { priority?: string | null }) {
  if (!priority) return null;
  return <span className={cx('badge', priorityTone[priority] ?? 'bg-ink-100 text-ink-600')}>{titleize(priority)}</span>;
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('card', className)}>{children}</div>;
}

export function SectionHeader({
  title,
  description,
  action,
  className,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('flex flex-wrap items-start justify-between gap-3', className)}>
      <div>
        <h2 className="text-base font-semibold text-ink-800">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-ink-500">{description}</p>}
      </div>
      {action}
    </div>
  );
}

// ------------------------------ Dialog stack ------------------------------
const dialogStack: symbol[] = [];
let previousBodyOverflow: string | null = null;

/** True while any shared or custom dialog (via useDialogBehavior) is open. */
export function hasOpenDialog(): boolean {
  return dialogStack.length > 0;
}

function syncDialogFlag(): void {
  if (typeof document !== 'undefined') {
    if (dialogStack.length > 0) document.body.setAttribute('data-dialog-open', 'true');
    else document.body.removeAttribute('data-dialog-open');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('app:dialog-change', { detail: { open: dialogStack.length > 0 } }));
  }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ');

function getFocusable(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true' && el.tabIndex >= 0 && el.getClientRects().length > 0,
  );
}

/**
 * Shared dialog behaviour for shared `Modal` and custom portals:
 * focus trap, initial focus, focus restore, Escape (top-most dialog only),
 * scroll lock, and a stack flag that other overlays (e.g. PWA prompt) can observe.
 */
export function useDialogBehavior<T extends HTMLElement = HTMLDivElement>({
  open,
  onClose,
  initialFocusRef,
}: {
  open: boolean;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
}) {
  const dialogRef = useRef<T | null>(null);
  const onCloseRef = useRef(onClose);
  const initialFocusRefHolder = useRef(initialFocusRef);
  onCloseRef.current = onClose;
  initialFocusRefHolder.current = initialFocusRef;

  // Windows that come in with a moving background also leave with it.
  useLayoutEffect(() => {
    if (!open) return;
    const root = dialogRef.current?.closest('.backdrop-enter') ?? null;
    const since = Date.now();
    return () => { if (Date.now() - since > 150) leaveSmoothly(root); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const token = Symbol('dialog');
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogStack.push(token);
    if (dialogStack.length === 1) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    syncDialogFlag();

    let frame = 0;
    const focusInitial = () => {
      const current = dialogRef.current;
      if (!current) return;
      const explicit = initialFocusRefHolder.current?.current;
      if (explicit && current.contains(explicit)) {
        explicit.focus();
        return;
      }
      const marked = current.querySelector<HTMLElement>('[data-dialog-initial-focus]');
      if (marked) {
        marked.focus();
        return;
      }
      current.focus();
    };
    frame = requestAnimationFrame(focusInitial);

    const onKeyDown = (event: KeyboardEvent) => {
      if (dialogStack[dialogStack.length - 1] !== token) return;
      const current = dialogRef.current;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !current) return;
      const focusable = getFocusable(current);
      if (focusable.length === 0) {
        event.preventDefault();
        current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!active || !current.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
      const index = dialogStack.indexOf(token);
      if (index >= 0) dialogStack.splice(index, 1);
      if (dialogStack.length === 0) {
        document.body.style.overflow = previousBodyOverflow ?? '';
        previousBodyOverflow = null;
      }
      syncDialogFlag();
      if (previouslyFocused && document.contains(previouslyFocused)) {
        const active = document.activeElement;
        const focusStaysInDialog = active instanceof HTMLElement && active.closest('[data-dialog-root]') !== null;
        if (!focusStaysInDialog) {
          requestAnimationFrame(() => {
            const activeNow = document.activeElement;
            const stillInDialog = activeNow instanceof HTMLElement && activeNow.closest('[data-dialog-root]') !== null;
            if (!stillInDialog && document.contains(previouslyFocused)) previouslyFocused.focus();
          });
        }
      }
    };
  }, [open]);

  return dialogRef;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useDialogBehavior<HTMLDivElement>({ open, onClose });

  if (!open) return null;
  const widths = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' };
  return createPortal(
    <div className="backdrop-enter fixed inset-0 z-50 flex items-end justify-center bg-ink-900/50 p-0 sm:items-center sm:p-4">
      <div className="absolute inset-0" onClick={onClose} aria-hidden />
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        data-dialog-root
        className={cx(
          'modal-enter relative z-10 flex max-h-[92vh] w-full flex-col rounded-t-xl border border-ink-200 bg-surface shadow-xl outline-none sm:rounded-xl',
          widths[size],
          className,
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-ink-200 px-5 py-4">
          <div className="min-w-0">
            <h3 id={titleId} className="text-base font-semibold text-ink-900">{title}</h3>
            {description && <p id={descriptionId} className="mt-0.5 text-sm text-ink-500">{description}</p>}
          </div>
          <button type="button" className="btn-ghost btn-sm -mr-2 min-h-11 min-w-11 shrink-0 sm:min-h-0 sm:min-w-0" onClick={onClose} aria-label="Close dialog">
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="scroll-area flex-1 px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-200 px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: string;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'brand';
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={title}
      description={description}
      size="sm"
      className="touch"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy} data-dialog-initial-focus>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn-danger' : 'btn-primary'}
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

export function Field({ label, hint, error, required, children }: { label: string; hint?: string; error?: string; required?: boolean; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">
        {label} {required && <span className="text-red-500">*</span>}
      </span>
      {children}
      {error ? (
        <span role="alert" className="mt-1 block text-xs font-medium text-red-600">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-xs text-ink-400">{hint}</span>
      ) : null}
    </label>
  );
}

export function EmptyState({
  title,
  description,
  action,
  compact = false,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cx('flex flex-col items-center justify-center text-center', compact ? 'py-6' : 'py-10')}>
      <p className="text-sm font-medium text-ink-700">{title}</p>
      {description && <p className="mt-1 max-w-md text-xs text-ink-500">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Skeleton({ lines = 4, className }: { lines?: number; className?: string }) {
  return (
    <div className={cx('space-y-3', className)}>
      {Array.from({ length: lines }).map((_, index) => (
        <div key={index} className="skeleton h-4" style={{ width: `${100 - (index % 3) * 12}%` }} />
      ))}
    </div>
  );
}

export function Tabs({
  tabs,
  value,
  onChange,
  className,
  ariaLabel = 'Sections',
}: {
  tabs: { value: string; label: string; count?: number }[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const baseId = useId();
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const { box, bar } = useGlide('[aria-selected="true"]');
  const shown = useRef(false);
  // On a phone the chosen tab may be outside the row; bring it to the middle.
  useEffect(() => {
    const [row, tab] = [box.current, tabRefs.current.get(value)];
    if (row && tab && row.scrollWidth > row.clientWidth) row.scrollTo({ left: tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2, behavior: shown.current && !lessMotion() ? 'smooth' : 'auto' });
    shown.current = true;
  }, [value, box]);

  const moveAndSelect = (currentIndex: number, delta: number) => {
    if (tabs.length === 0) return;
    const nextIndex = (currentIndex + delta + tabs.length) % tabs.length;
    const next = tabs[nextIndex];
    onChange(next.value);
    const node = tabRefs.current.get(next.value);
    node?.focus();
  };

  return (
    <div ref={box} className={cx('relative flex gap-1 overflow-x-auto border-b border-ink-200 max-sm:[scrollbar-width:none]', className)} role="tablist" aria-label={ariaLabel} aria-orientation="horizontal">
      <span ref={bar} aria-hidden className="glide pointer-events-none absolute bottom-0 left-0 z-10 h-0.5 rounded-full bg-brand-700 opacity-0" />
      {tabs.map((tab, index) => {
        const selected = value === tab.value;
        return (
          <button
            key={tab.value}
            ref={(node) => {
              if (node) tabRefs.current.set(tab.value, node);
              else tabRefs.current.delete(tab.value);
            }}
            id={`${baseId}-tab-${tab.value}`}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                moveAndSelect(index, 1);
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                moveAndSelect(index, -1);
              } else if (event.key === 'Home') {
                event.preventDefault();
                const first = tabs[0];
                onChange(first.value);
                tabRefs.current.get(first.value)?.focus();
              } else if (event.key === 'End') {
                event.preventDefault();
                const last = tabs[tabs.length - 1];
                onChange(last.value);
                tabRefs.current.get(last.value)?.focus();
              }
            }}
            className={cx(
              'shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors',
              selected
                ? 'border-transparent text-brand-700'
                : 'border-transparent text-ink-500 hover:border-ink-300 hover:text-ink-700',
            )}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span className="ml-1.5 rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-ink-600">{tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function ProgressBar({ value, tone = 'brand', label }: { value: number; tone?: 'brand' | 'success' | 'warning' | 'danger'; label?: string }) {
  const tones = { brand: 'bg-brand-600', success: 'bg-emerald-600', warning: 'bg-amber-500', danger: 'bg-red-600' };
  return (
    <div>
      {label && (
        <div className="mb-1 flex justify-between text-xs text-ink-500">
          <span>{label}</span>
          <span className="font-semibold text-ink-700">{Math.round(value)}%</span>
        </div>
      )}
      <div className="h-2 w-full overflow-hidden rounded-full bg-ink-200" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cx('h-full rounded-full', tones[tone])} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </div>
    </div>
  );
}

/** The one number card of the website. With a tone and no icon the number itself carries the colour. */
export function StatCard({
  label,
  value,
  hint,
  tone,
  icon,
  onClick,
  to,
  active,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'brand' | 'success' | 'warning' | 'danger' | 'neutral';
  icon?: ReactNode;
  onClick?: () => void;
  to?: string;
  /** Set on cards that filter the page: true for the chosen one. */
  active?: boolean;
}) {
  const badge = { brand: 'bg-brand-50 text-brand-700', success: 'bg-emerald-50 text-emerald-700', warning: 'bg-amber-50 text-amber-700', danger: 'bg-red-50 text-red-700', neutral: 'bg-ink-100 text-ink-600' };
  const number = { brand: 'text-ink-900', success: 'text-emerald-700', warning: 'text-amber-700', danger: 'text-red-700', neutral: 'text-ink-900' };
  const body = (
    <>
      <span className="min-w-0">
        <span className="block text-xs font-medium text-ink-600">{label}</span>
        <span className={cx('mt-1 block text-xl font-semibold tabular-nums [overflow-wrap:anywhere] sm:text-2xl', icon || !tone ? 'text-ink-900' : number[tone])}>{value}</span>
        {hint && <span className="mt-0.5 block text-xs text-ink-600">{hint}</span>}
      </span>
      {icon && <span className={cx('hidden h-9 w-9 shrink-0 sm:flex items-center justify-center rounded-lg', badge[tone ?? 'brand'])}>{icon}</span>}
    </>
  );
  const box = cx('stat-card card flex w-full items-start justify-between gap-3 p-4 text-left transition', (onClick || to) && 'hover:border-brand-600 hover:shadow-sm', active && 'border-brand-600 bg-brand-50 ring-1 ring-brand-600');
  if (to) return <Link to={to} className={box}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} aria-pressed={active} className={cx(box, 'cursor-pointer')}>{body}</button>;
  return <div className={box}>{body}</div>;
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm text-ink-500">
      <span>
        Showing {Math.min(total, (page - 1) * pageSize + 1)}–{Math.min(total, page * pageSize)} of {total}
      </span>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </button>
        <span className="px-1">
          Page {page} of {pages}
        </span>
        <button type="button" className="btn-secondary btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </button>
      </div>
    </div>
  );
}

export function ConfirmButton({
  children,
  onConfirm,
  confirmText = 'Confirm',
  confirmLabel,
  description,
  className = 'btn-danger btn-sm',
  disabled,
  title,
}: {
  children: ReactNode;
  onConfirm: () => void | Promise<void>;
  confirmText?: string;
  confirmLabel?: string;
  description?: string;
  className?: string;
  disabled?: boolean;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button type="button" className={className} disabled={disabled} title={title} onClick={() => setOpen(true)}>
        {children}
      </button>
      <ConfirmDialog
        open={open}
        title={confirmText}
        description={description}
        confirmLabel={confirmLabel ?? 'Confirm'}
        busy={busy}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        onConfirm={async () => {
          setBusy(true);
          try {
            await onConfirm();
            setOpen(false);
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
}

export function KeyValue({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-ink-500">{label}</dt>
      <dd className="mt-0.5 text-sm tabular-nums text-ink-800">{value ?? '—'}</dd>
    </div>
  );
}

/** The one page heading of the website: title and one line of text on the left, buttons and filters on the right. */
export function PageHeader({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** A line of details below the text, such as the date or live status. */
  children?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-ink-200 pb-3.5">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight text-ink-900 sm:text-xl">{title}</h1>
        {description && <p className="mt-0.5 text-xs text-ink-600">{description}</p>}
        {children && <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-ink-600">{children}</div>}
      </div>
      {actions && <div className="page-actions flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function IconTextButton({
  children,
  className = 'btn-primary',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={className} {...props}>
      {children}
    </button>
  );
}

export function Switch({
  checked,
  onChange,
  disabled,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={cx('inline-flex items-center cursor-pointer', className)}>
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        onChange={(e) => !disabled && onChange(e.target.checked)}
        disabled={disabled}
      />
      <span
        className={cx(
          'relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full border-2 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-2',
          checked ? 'bg-brand-600 border-brand-600' : 'bg-ink-200 border-ink-300',
          disabled && 'opacity-50 cursor-not-allowed',
        )}
        role="switch"
        aria-checked={checked}
      >
        <span
          className={cx(
            'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-5' : 'translate-x-1',
          )}
        />
      </span>
    </label>
  );
}
