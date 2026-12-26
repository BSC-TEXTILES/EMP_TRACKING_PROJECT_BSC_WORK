import { useId, useMemo, useState } from 'react';
import { cx } from '../lib/format';
import { Icon } from './icons';

export interface MultiOption { id: number; label: string; hint?: string | null }

/** How many rows are drawn at once; typing narrows a longer list. */
const VISIBLE = 80;

/**
 * Searchable list where several values can be ticked. It opens in place rather than
 * as a floating menu, so it is never cut off inside a dialog or on a phone.
 */
export default function MultiSelect({ label, options, value, onChange, placeholder, hint, disabled }: {
  label: string;
  options: MultiOption[];
  value: number[];
  onChange: (ids: number[]) => void;
  placeholder: string;
  hint?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const chosen = useMemo(() => new Set(value), [value]);
  const words = search.trim().toLowerCase();
  const found = useMemo(
    () => (words ? options.filter((o) => `${o.label} ${o.hint ?? ''}`.toLowerCase().includes(words)) : options),
    [options, words],
  );
  const picked = useMemo(() => options.filter((o) => chosen.has(o.id)), [options, chosen]);
  const toggle = (optionId: number) => onChange(chosen.has(optionId) ? value.filter((v) => v !== optionId) : [...value, optionId]);

  return (
    <div>
      <span className="label" id={`${id}-label`}>{label}</span>
      <button type="button" disabled={disabled} aria-expanded={open} aria-controls={`${id}-list`} aria-labelledby={`${id}-label ${id}-value`}
        className="input flex items-center justify-between gap-2 text-left disabled:opacity-60" onClick={() => setOpen((o) => !o)}>
        <span id={`${id}-value`} className={cx('truncate', picked.length === 0 && 'text-ink-500')}>
          {picked.length === 0 ? placeholder : picked.length === 1 ? picked[0].label : `${picked.length} chosen`}
        </span>
        <span aria-hidden className={cx('shrink-0 text-ink-500 transition-transform', open && 'rotate-180')}><Icon name="chevronDown" size={16} /></span>
      </button>
      {hint && <span className="mt-1 block text-xs text-ink-500">{hint}</span>}
      {picked.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {picked.map((o) => (
            <li key={o.id} className="max-w-full">
              <button type="button" onClick={() => toggle(o.id)} aria-label={`Remove ${o.label}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-brand-50 px-2 py-1 text-left text-xs font-medium text-brand-800 hover:bg-brand-100">
                <span className="truncate">{o.label}{o.hint ? ` · ${o.hint}` : ''}</span><Icon name="x" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div id={`${id}-list`} className="mt-2 rounded-md border border-ink-300 bg-surface">
          <div className="flex items-center gap-2 border-b border-ink-200 p-2">
            <input className="input" autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Type to search" aria-label={`Search ${label.toLowerCase()}`}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); if (found.length === 1) { toggle(found[0].id); setSearch(''); } }
                if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
              }} />
            <button type="button" className="btn-secondary btn-sm shrink-0" onClick={() => { setOpen(false); setSearch(''); }}>Done</button>
          </div>
          <div className="max-h-56 overflow-y-auto overscroll-contain py-1" role="group" aria-labelledby={`${id}-label`}>
            {found.slice(0, VISIBLE).map((o) => (
              <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 text-sm hover:bg-ink-50 sm:min-h-9">
                <input type="checkbox" className="h-4 w-4 shrink-0" checked={chosen.has(o.id)} onChange={() => toggle(o.id)} />
                <span className="min-w-0"><span className="block truncate text-ink-900">{o.label}</span>{o.hint && <span className="block truncate text-xs text-ink-500">{o.hint}</span>}</span>
              </label>
            ))}
            {found.length === 0 && <p className="px-3 py-3 text-sm text-ink-500">{options.length === 0 ? 'Nothing to choose here.' : 'No match. Try another word.'}</p>}
            {found.length > VISIBLE && <p className="px-3 py-2 text-xs text-ink-500">{found.length - VISIBLE} more. Type to narrow the list.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
