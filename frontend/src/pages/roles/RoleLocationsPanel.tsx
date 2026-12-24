import { Badge, EmptyState, Skeleton } from '../../components/ui';
import { Icon } from '../../components/icons';
import { cx } from '../../lib/format';

export interface LocationItem {
  id: number;
  name: string;
  code: string;
  city: string | null;
}

export interface RoleLocationsPanelProps {
  roleName: string;
  locations: LocationItem[] | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  draft: Set<number>;
  onChange: (next: Set<number>) => void;
  editable: boolean;
  readOnlyReason?: string;
  dirty: boolean;
  saving: boolean;
  saveError: string;
  onSave: () => void;
  onReset: () => void;
}

export function RoleLocationsPanel({
  roleName,
  locations,
  loading,
  error,
  onRetry,
  draft,
  onChange,
  editable,
  readOnlyReason,
  dirty,
  saving,
  saveError,
  onSave,
  onReset,
}: RoleLocationsPanelProps) {
  const list = locations ?? [];
  const selectedCount = list.filter((location) => draft.has(location.id)).length;

  const toggle = (id: number, checked: boolean) => {
    if (!editable || saving) return;
    const next = new Set(draft);
    if (checked) next.add(id);
    else next.delete(id);
    onChange(next);
  };

  const selectAll = () => onChange(new Set(list.map((location) => location.id)));
  const clearAll = () => onChange(new Set<number>());

  return (
    <div className="space-y-4">
      {!editable && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 py-2.5 text-xs text-ink-600">
          <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-ink-500" />
          <span>{readOnlyReason ?? 'You can view this role, but your account cannot change its location access.'}</span>
        </div>
      )}

      <div className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2.5 text-xs text-ink-600">
        <span className="font-medium text-ink-700">How role locations work: </span>
        employees who hold <span className="font-medium text-ink-700">{roleName}</span> can access the selected locations in addition
        to their primary location. Leave every location unchecked to rely on each employee&apos;s own primary location.
      </div>

      {loading && !locations ? (
        <div className="py-4">
          <Skeleton lines={4} />
        </div>
      ) : error && !locations ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-700">
          <span className="flex items-start gap-2">
            <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
            <span>Couldn&apos;t load locations: {error}</span>
          </span>
          <button type="button" className="btn-secondary btn-sm" onClick={onRetry}>
            <Icon name="refresh" size={14} />
            Retry
          </button>
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          title="No locations available"
          description="There are no active locations in your scope to assign to this role."
          action={
            <button type="button" className="btn-secondary btn-sm" onClick={onRetry} disabled={loading}>
              <Icon name="refresh" size={14} />
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          }
        />
      ) : (
        <>
          {error && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              <span>Couldn&apos;t refresh locations: {error}</span>
              <button type="button" className="btn-secondary btn-sm" onClick={onRetry} disabled={loading}>
                Retry
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
              <span>
                <span className="font-semibold text-ink-800">{selectedCount}</span> of {list.length} locations selected
              </span>
              {dirty && editable && <Badge tone="warning">Unsaved changes</Badge>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!editable || saving || selectedCount === list.length}
                onClick={selectAll}
              >
                Select all
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!editable || saving || selectedCount === 0}
                onClick={clearAll}
              >
                Clear
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!editable || !dirty || saving}
                onClick={onReset}
              >
                <Icon name="undo" size={14} />
                Reset
              </button>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={!editable || !dirty || saving}
                onClick={onSave}
                aria-busy={saving || undefined}
              >
                <Icon name="save" size={14} />
                {saving ? 'Saving…' : 'Save location access'}
              </button>
            </div>
          </div>

          {saveError && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
              <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            {list.map((location) => {
              const checked = draft.has(location.id);
              const disabled = !editable || saving;
              return (
                <label
                  key={location.id}
                  className={cx(
                    'flex items-start gap-3 rounded-lg border p-3 transition',
                    checked ? 'border-brand-300 bg-brand-50/60' : 'border-ink-200 bg-surface',
                    disabled ? 'cursor-not-allowed opacity-75' : 'cursor-pointer hover:border-brand-300',
                  )}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-ink-300 accent-brand-600 disabled:cursor-not-allowed"
                    checked={checked}
                    disabled={disabled}
                    onChange={(event) => toggle(location.id, event.target.checked)}
                  />
                  <span className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-brand-50 text-brand-700">
                      <Icon name="building" size={16} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-ink-800">{location.name}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-500">
                        <code className="font-mono text-[11px] font-medium text-ink-600">{location.code}</code>
                        <span aria-hidden>·</span>
                        <span>{location.city?.trim() || '—'}</span>
                      </span>
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
