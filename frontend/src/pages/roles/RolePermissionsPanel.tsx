import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, EmptyState } from '../../components/ui';
import { Icon } from '../../components/icons';
import { cx, titleize } from '../../lib/format';
import {
  MATRIX_COLUMNS,
  triState,
  type ActionKey,
  type ModuleGroup,
  type PermissionItem,
  type TriState,
} from './permissionMatrix';

interface TriCheckboxProps {
  state: TriState;
  onChange: (checked: boolean) => void;
  label: string;
  title?: string;
  disabled?: boolean;
}

function TriCheckbox({ state, onChange, label, title, disabled = false }: TriCheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  const indeterminate = state === 'some';
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === 'all'}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      aria-label={label}
      title={title ?? label}
      className="h-4 w-4 cursor-pointer rounded border-ink-300 align-middle accent-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
    />
  );
}

export interface RolePermissionsPanelProps {
  roleName: string;
  view: 'matrix' | 'tree';
  permissions: PermissionItem[];
  groups: ModuleGroup[];
  draft: Set<number>;
  editable: boolean;
  readOnlyReason?: string;
  dirty: boolean;
  saving: boolean;
  saveError: string;
  onTogglePermission: (id: number, checked: boolean) => void;
  onToggleMany: (ids: number[], checked: boolean) => void;
  onSave: () => void;
  onReset: () => void;
}

export function RolePermissionsPanel({
  roleName,
  view,
  permissions,
  groups,
  draft,
  editable,
  readOnlyReason,
  dirty,
  saving,
  saveError,
  onTogglePermission,
  onToggleMany,
  onSave,
  onReset,
}: RolePermissionsPanelProps) {
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const permissionById = useMemo(() => new Map(permissions.map((p) => [p.id, p])), [permissions]);
  const allIds = useMemo(() => permissions.map((p) => p.id), [permissions]);
  const selectedCount = useMemo(() => allIds.filter((id) => draft.has(id)).length, [allIds, draft]);
  const grantedModules = useMemo(
    () => groups.filter((group) => group.allIds.some((id) => draft.has(id))).length,
    [groups, draft],
  );

  const columnIds = useMemo(() => {
    const result = {} as Record<ActionKey, number[]>;
    for (const column of MATRIX_COLUMNS) {
      result[column.key] = groups.flatMap((group) => group.columns[column.key].map((p) => p.id));
    }
    return result;
  }, [groups]);

  const columnStates = useMemo(() => {
    const result = {} as Record<ActionKey, TriState>;
    for (const column of MATRIX_COLUMNS) {
      result[column.key] = triState(columnIds[column.key], draft);
    }
    return result;
  }, [columnIds, draft]);

  const allState = useMemo(() => triState(allIds, draft), [allIds, draft]);

  const treeGroups = useMemo(() => {
    const term = search.trim().toLowerCase();
    return groups
      .map((group) => {
        const moduleMatches =
          !term ||
          group.meta.label.toLowerCase().includes(term) ||
          group.module.toLowerCase().includes(term) ||
          group.meta.description.toLowerCase().includes(term);
        const items = group.allIds
          .map((id) => permissionById.get(id))
          .filter((permission): permission is PermissionItem => {
            if (!permission) return false;
            if (moduleMatches) return true;
            return (
              permission.code.toLowerCase().includes(term) ||
              permission.action.toLowerCase().includes(term) ||
              (permission.description ?? '').toLowerCase().includes(term)
            );
          });
        return { group, items };
      })
      .filter((entry) => entry.items.length > 0);
  }, [groups, permissionById, search]);

  const matchingIds = useMemo(() => treeGroups.flatMap((entry) => entry.items.map((p) => p.id)), [treeGroups]);
  const matchingSelected = useMemo(() => matchingIds.filter((id) => draft.has(id)).length, [matchingIds, draft]);
  const searching = search.trim().length > 0;

  const toggleCategory = (moduleKey: string) => {
    setCollapsed((prev) => ({ ...prev, [moduleKey]: !prev[moduleKey] }));
  };

  if (permissions.length === 0) {
    return (
      <EmptyState
        title="No permissions defined"
        description="The permission catalog is empty, so there is nothing to configure for this role."
      />
    );
  }

  const saveDisabled = !editable || !dirty || saving;

  return (
    <div className="space-y-4">
      {!editable && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 py-2.5 text-xs text-ink-600">
          <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-ink-500" />
          <span>{readOnlyReason ?? 'You can view this role, but your account cannot change its permissions.'}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
          <span>
            <span className="font-semibold text-ink-800">{selectedCount}</span> of {permissions.length} permissions selected
          </span>
          <span aria-hidden>·</span>
          <span>
            <span className="font-semibold text-ink-800">{grantedModules}</span> of {groups.length} modules in use
          </span>
          {dirty && editable && <Badge tone="warning">Unsaved changes</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={onReset}
            disabled={!editable || !dirty || saving}
          >
            <Icon name="undo" size={14} />
            Reset
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={onSave}
            disabled={saveDisabled}
            aria-busy={saving || undefined}
          >
            <Icon name="save" size={14} />
            {saving ? 'Saving…' : 'Save permissions'}
          </button>
        </div>
      </div>

      {saveError && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
          <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {view === 'matrix' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink-500">
              Each column groups the actions available for a module. Use the checkboxes to grant or revoke access for{' '}
              <span className="font-medium text-ink-700">{roleName}</span>.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!editable || saving || selectedCount === permissions.length}
                onClick={() => onToggleMany(allIds, true)}
              >
                Select all
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!editable || saving || selectedCount === 0}
                onClick={() => onToggleMany(allIds, false)}
              >
                Clear all
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-ink-200">
            <table className="w-full min-w-[860px] border-collapse text-sm">
              <caption className="sr-only">Permission matrix for {roleName}</caption>
              <thead>
                <tr className="border-b border-ink-200 bg-ink-50 text-xs font-semibold text-ink-600">
                  <th scope="col" className="sticky left-0 z-10 min-w-[230px] border-r border-ink-100 bg-ink-50 px-3 py-2.5 text-left">
                    Module
                  </th>
                  {MATRIX_COLUMNS.map((column) => (
                    <th key={column.key} scope="col" className="px-2 py-2 text-center align-middle font-semibold">
                      <span className="flex flex-col items-center gap-1.5">
                        <TriCheckbox
                          state={columnStates[column.key]}
                          onChange={(checked) => onToggleMany(columnIds[column.key], checked)}
                          label={`${checkedActionLabel(columnStates[column.key])} permission for every module`}
                          title={`Toggle ${column.label} across all modules`}
                          disabled={!editable || saving || columnIds[column.key].length === 0}
                        />
                        <span>{column.label}</span>
                      </span>
                    </th>
                  ))}
                  <th scope="col" className="px-2 py-2 text-center align-middle font-semibold">
                    <span className="flex flex-col items-center gap-1.5">
                      <TriCheckbox
                        state={allState}
                        onChange={(checked) => onToggleMany(allIds, checked)}
                        label={`${checkedActionLabel(allState)} all permissions`}
                        title="Toggle every permission"
                        disabled={!editable || saving}
                      />
                      <span>All</span>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => {
                  const isCollapsed = Boolean(collapsed[group.module]);
                  const groupSelected = group.allIds.filter((id) => draft.has(id)).length;
                  const groupState = triState(group.allIds, draft);
                  return (
                    <Fragment key={group.module}>
                      <tr className="border-b border-ink-100 bg-ink-50/70">
                        <th
                          scope="colgroup"
                          className="sticky left-0 z-10 border-r border-ink-100 bg-ink-50 px-3 py-2 text-left"
                        >
                          <button
                            type="button"
                            onClick={() => toggleCategory(group.module)}
                            aria-expanded={!isCollapsed}
                            className="inline-flex w-full items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wide text-ink-600 hover:text-ink-900"
                          >
                            <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={14} className="shrink-0 text-ink-400" />
                            <span>{group.meta.label}</span>
                            <span className="ml-1 rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-medium normal-case tracking-normal tabular-nums text-ink-500">
                              {groupSelected}/{group.allIds.length}
                            </span>
                          </button>
                        </th>
                        {MATRIX_COLUMNS.map((column) => {
                          const ids = group.columns[column.key].map((p) => p.id);
                          return (
                            <td key={column.key} className="border-b border-ink-100 px-2 py-2 text-center align-middle">
                              {ids.length > 0 ? (
                                <TriCheckbox
                                  state={triState(ids, draft)}
                                  onChange={(checked) => onToggleMany(ids, checked)}
                                  label={`${column.label} for ${group.meta.label}`}
                                  title={`${column.label}: ${group.columns[column.key].map((p) => p.code).join(', ')}`}
                                  disabled={!editable || saving}
                                />
                              ) : (
                                <span className="text-ink-300" aria-hidden>
                                  —
                                </span>
                              )}
                            </td>
                          );
                        })}
                        <td className="border-b border-ink-100 px-2 py-2 text-center align-middle">
                          <TriCheckbox
                            state={groupState}
                            onChange={(checked) => onToggleMany(group.allIds, checked)}
                            label={`All permissions for ${group.meta.label}`}
                            title={`Toggle all ${group.allIds.length} permissions in ${group.meta.label}`}
                            disabled={!editable || saving}
                          />
                        </td>
                      </tr>
                      {!isCollapsed &&
                        group.allIds.flatMap((id) => {
                          const permission = permissionById.get(id);
                          if (!permission) return [];
                          const column = MATRIX_COLUMNS.find((c) => group.columns[c.key].some((p) => p.id === id));
                          if (!column) return [];
                          const selected = draft.has(id);
                          return [
                            <tr key={id} className="border-b border-ink-100 bg-ink-50/20 last:border-b-0">
                              <th
                                scope="row"
                                className="sticky left-0 z-10 border-r border-ink-100 bg-surface px-3 py-2 pl-9 text-left font-normal"
                              >
                                <code className="font-mono text-xs font-medium text-ink-800">{permission.code}</code>
                                {permission.description && (
                                  <span className="mt-0.5 block max-w-[230px] text-[11px] leading-snug text-ink-500">
                                    {permission.description}
                                  </span>
                                )}
                              </th>
                              {MATRIX_COLUMNS.map((col) => (
                                <td key={col.key} className="px-2 py-2 text-center align-middle">
                                  {col.key === column.key ? (
                                    <TriCheckbox
                                      state={selected ? 'all' : 'none'}
                                      onChange={(checked) => onTogglePermission(permission.id, checked)}
                                      label={`${permission.code}: ${permission.description ?? titleize(permission.action)}`}
                                      title={`${permission.code} — ${permission.description ?? titleize(permission.action)}`}
                                      disabled={!editable || saving}
                                    />
                                  ) : (
                                    <span className="text-ink-300" aria-hidden>
                                      —
                                    </span>
                                  )}
                                </td>
                              ))}
                              <td className="px-2 py-2 text-center align-middle">
                                <span className="text-ink-300" aria-hidden>
                                  —
                                </span>
                              </td>
                            </tr>,
                          ];
                        })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative w-full sm:max-w-xs">
              <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
              <label htmlFor="role-permission-search" className="sr-only">
                Search permissions
              </label>
              <input
                id="role-permission-search"
                type="search"
                className="input pl-9 pr-8"
                placeholder="Search permissions or modules…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {searching && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear permission search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700"
                >
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!editable || saving || matchingIds.length === 0 || matchingSelected === matchingIds.length}
                onClick={() => onToggleMany(matchingIds, true)}
              >
                {searching ? 'Select matching' : 'Select all'}
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!editable || saving || matchingSelected === 0}
                onClick={() => onToggleMany(matchingIds, false)}
              >
                {searching ? 'Clear matching' : 'Clear all'}
              </button>
            </div>
          </div>

          {treeGroups.length === 0 ? (
            <EmptyState
              title="No permissions match your search"
              description={`Nothing matched "${search.trim()}". Try a different permission code, action or module name.`}
              action={
                <button type="button" className="btn-secondary btn-sm" onClick={() => setSearch('')}>
                  Clear search
                </button>
              }
            />
          ) : (
            <div className="space-y-3">
              {treeGroups.map(({ group, items }) => {
                const visibleIds = items.map((p) => p.id);
                const selectedInGroup = visibleIds.filter((id) => draft.has(id)).length;
                const groupState = triState(visibleIds, draft);
                return (
                  <section key={group.module} className="overflow-hidden rounded-lg border border-ink-200" aria-label={group.meta.label}>
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink-100 bg-ink-50/60 px-3 py-2.5">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-brand-50 text-brand-700">
                          <Icon name={group.meta.icon} size={16} />
                        </span>
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-ink-800">{group.meta.label}</h3>
                          <p className="text-xs text-ink-500">{group.meta.description}</p>
                        </div>
                      </div>
                      <label
                        className={cx(
                          'inline-flex items-center gap-2 text-xs font-medium text-ink-600',
                          editable && !saving ? 'cursor-pointer' : 'cursor-not-allowed opacity-70',
                        )}
                      >
                        <span className="tabular-nums text-ink-500">
                          {selectedInGroup}/{visibleIds.length}
                        </span>
                        <TriCheckbox
                          state={groupState}
                          onChange={(checked) => onToggleMany(visibleIds, checked)}
                          label={`Select all permissions in ${group.meta.label}`}
                          title={`Toggle the ${visibleIds.length} permission(s) shown for ${group.meta.label}`}
                          disabled={!editable || saving}
                        />
                        <span>All</span>
                      </label>
                    </div>
                    <ul className="divide-y divide-ink-100">
                      {items.map((permission) => {
                        const checked = draft.has(permission.id);
                        return (
                          <li key={permission.id}>
                            <label
                              className={cx(
                                'flex items-start gap-3 px-3 py-2.5',
                                editable && !saving ? 'cursor-pointer hover:bg-ink-50' : 'cursor-default',
                              )}
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5 h-4 w-4 shrink-0 rounded border-ink-300 accent-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
                                checked={checked}
                                disabled={!editable || saving}
                                onChange={(event) => onTogglePermission(permission.id, event.target.checked)}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="flex flex-wrap items-center gap-2">
                                  <code className="font-mono text-xs font-medium text-ink-800">{permission.code}</code>
                                  <Badge tone={checked ? 'brand' : 'neutral'}>{titleize(permission.action)}</Badge>
                                </span>
                                {permission.description && (
                                  <span className="mt-1 block text-sm text-ink-600">{permission.description}</span>
                                )}
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function checkedActionLabel(state: TriState): string {
  if (state === 'all') return 'Clear';
  return 'Select';
}
