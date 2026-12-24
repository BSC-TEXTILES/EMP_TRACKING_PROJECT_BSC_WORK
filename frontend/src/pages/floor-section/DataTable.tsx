import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon } from '../../components/icons';
import { Pagination } from '../../components/ui';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Value used for sorting; columns without one are not sortable. */
  sortValue?: (row: T) => string | number;
  className?: string;
  align?: 'left' | 'right';
}

const PAGE_SIZE = 25;

/** Sortable, paginated table with a sticky header that scrolls sideways on small screens. */
export function DataTable<T extends { id: number }>({
  rows,
  columns,
  empty,
  initialSort,
  caption,
}: {
  rows: T[];
  columns: Column<T>[];
  empty: ReactNode;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  caption: string;
}) {
  const [sort, setSort] = useState(initialSort ?? null);
  const [page, setPage] = useState(1);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const column = columns.find((c) => c.key === sort.key);
    if (!column?.sortValue) return rows;
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = column.sortValue!(a);
      const bv = column.sortValue!(b);
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * factor;
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * factor;
    });
  }, [rows, columns, sort]);

  // A filter change can leave the current page past the end.
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  useEffect(() => {
    if (page > pages) setPage(pages);
  }, [page, pages]);

  if (rows.length === 0) return <>{empty}</>;

  const visible = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  return (
    <>
      <div className="max-h-[65vh] overflow-auto">
        <table className="table-base">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 z-[1]">
            <tr>
              {columns.map((col) => {
                const active = sort?.key === col.key;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={col.align === 'right' ? 'text-right' : undefined}
                    aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {col.sortValue ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 hover:text-ink-900"
                        onClick={() => {
                          setSort((prev) => (prev?.key === col.key ? { key: col.key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key: col.key, dir: 'asc' }));
                          setPage(1);
                        }}
                      >
                        {col.header}
                        <Icon
                          name={active && sort!.dir === 'desc' ? 'chevronDown' : 'chevronUp'}
                          size={12}
                          className={active ? 'text-ink-700' : 'text-ink-300'}
                        />
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.id}>
                {columns.map((col) => (
                  <td key={col.key} className={[col.className, col.align === 'right' ? 'text-right' : ''].filter(Boolean).join(' ')}>
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="border-t border-ink-100">
        <Pagination page={page} pageSize={PAGE_SIZE} total={sorted.length} onPage={setPage} />
      </div>
    </>
  );
}

/** Active / inactive pill used in every master list. */
export function StatusPill({ active }: { active: boolean }) {
  return (
    <span className={`badge ${active ? 'bg-emerald-100 text-emerald-800' : 'bg-ink-100 text-ink-600'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-600' : 'bg-ink-400'}`} aria-hidden />
      {active ? 'Active' : 'Inactive'}
    </span>
  );
}

/** Search box + status filter row shared by the master lists. */
export function ListToolbar({
  search,
  onSearch,
  status,
  onStatus,
  placeholder,
  children,
  action,
}: {
  search: string;
  onSearch: (value: string) => void;
  status: string;
  onStatus: (value: string) => void;
  placeholder: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-ink-200 p-4 lg:flex-row lg:items-end">
      <div className="grid flex-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block sm:col-span-2 lg:col-span-1">
          <span className="label">Search</span>
          <input className="input" type="search" placeholder={placeholder} value={search} onChange={(e) => onSearch(e.target.value)} />
        </label>
        {children}
        <label className="block">
          <span className="label">Status</span>
          <select className="input" value={status} onChange={(e) => onStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>
      </div>
      {action && <div className="flex shrink-0 gap-2">{action}</div>}
    </div>
  );
}

export function matchesStatus(isActive: boolean, status: string): boolean {
  return !status || (status === 'active' ? isActive : !isActive);
}

export function matchesSearch(search: string, ...values: (string | null | undefined)[]): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return values.some((v) => v?.toLowerCase().includes(q));
}
