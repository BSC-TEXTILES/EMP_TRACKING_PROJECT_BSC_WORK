import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useToast } from '../contexts/ToastContext';
import { Badge, Skeleton } from './ui';
import { Icon } from './icons';

type ActionKey = 'view' | 'create' | 'edit' | 'delete' | 'export' | 'approve';
type PermissionMode = 'role_default' | 'custom' | 'full_access';
type IdCardMode = 'none' | 'view_only' | 'custom' | 'full';

interface ModuleDef {
  key: string;
  label: string;
  category: string;
  hasExternalLink?: boolean;
  actions: Partial<Record<ActionKey, string[]>>;
}

interface ModulePerm {
  moduleKey: string;
  view: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
  export: boolean;
  approve: boolean;
}

interface AccessResponse {
  employee: {
    id: number;
    employeeCode: string;
    fullName: string;
    email: string;
    status: string;
    roleName: string;
    roleSlug: string;
    designationTitle: string;
    locationCode: string | null;
    locationName: string | null;
  };
  catalog: ModuleDef[];
  idCardCatalog: { code: string; label: string }[];
  permissionMode: PermissionMode;
  fullProjectAccess: boolean;
  idCardMode: IdCardMode;
  modules: ModulePerm[];
  roleDefaultModules: ModulePerm[];
  idCardPermissions: Record<string, boolean>;
  storeAccess: {
    allLocations: boolean;
    locationIds: number[];
    floorIds: number[];
    sectionIds: number[];
    availableLocations: { id: number; code: string; name: string }[];
    availableFloors: { id: number; locationId: number | null; code: string; name: string }[];
    availableSections: { id: number; floorId: number | null; code: string; name: string }[];
  };
  auditLogs: {
    id: number;
    adminName: string;
    moduleKey: string;
    actionPerformed: string;
    previousValue: string | null;
    newValue: string | null;
    locationScope: string | null;
    createdAt: string;
  }[];
}

const ACTIONS: { key: ActionKey; label: string }[] = [
  { key: 'view', label: 'VIEW' },
  { key: 'create', label: 'CREATE' },
  { key: 'edit', label: 'EDIT' },
  { key: 'delete', label: 'DELETE' },
  { key: 'export', label: 'EXPORT' },
  { key: 'approve', label: 'APPROVE' },
];

export default function ManageAccessModal({
  employeeId,
  onClose,
  onSaved,
}: {
  employeeId: number | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const toast = useToast();
  const [data, setData] = useState<AccessResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [tab, setTab] = useState<'modules' | 'stores'>('modules');
  const [mode, setMode] = useState<PermissionMode>('role_default');
  const [modules, setModules] = useState<ModulePerm[]>([]);
  const [idCardMode, setIdCardMode] = useState<IdCardMode>('none');
  const [idCardPerms, setIdCardPerms] = useState<Record<string, boolean>>({});
  const [allLocations, setAllLocations] = useState(false);
  const [locationIds, setLocationIds] = useState<number[]>([]);
  const [floorIds, setFloorIds] = useState<number[]>([]);
  const [sectionIds, setSectionIds] = useState<number[]>([]);

  const [search, setSearch] = useState('');
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    if (!employeeId) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.get<AccessResponse>(`/user-access/employees/${employeeId}`);
      setData(res);
      setMode(res.permissionMode);
      setModules(res.modules);
      setIdCardMode(res.idCardMode);
      setIdCardPerms(res.idCardPermissions);
      setAllLocations(res.storeAccess.allLocations);
      setLocationIds(res.storeAccess.locationIds);
      setFloorIds(res.storeAccess.floorIds);
      setSectionIds(res.storeAccess.sectionIds);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    if (employeeId) {
      setTab('modules');
      setSearch('');
      void load();
    } else {
      setData(null);
    }
  }, [employeeId, load]);

  const categories = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    const groups = new Map<string, ModuleDef[]>();
    for (const mod of data.catalog) {
      if (term && !mod.label.toLowerCase().includes(term) && !mod.category.toLowerCase().includes(term)) {
        continue;
      }
      if (!groups.has(mod.category)) groups.set(mod.category, []);
      groups.get(mod.category)!.push(mod);
    }
    return [...groups.entries()];
  }, [data, search]);

  const permByKey = useMemo(() => new Map(modules.map((m) => [m.moduleKey, m])), [modules]);
  const grantedModuleCount = useMemo(() => modules.filter((m) => m.view).length, [modules]);

  if (!employeeId) return null;

  const updateModulePerm = (moduleKey: string, action: ActionKey | 'all', checked: boolean) => {
    setMode('custom');
    setModules((prev) =>
      prev.map((m) => {
        if (m.moduleKey !== moduleKey) return m;
        if (action === 'all') {
          return {
            moduleKey,
            view: checked,
            create: checked,
            edit: checked,
            delete: checked,
            export: checked,
            approve: checked,
          };
        }
        if (action === 'view' && !checked) {
          return { moduleKey, view: false, create: false, edit: false, delete: false, export: false, approve: false };
        }
        const next = { ...m, [action]: checked };
        if (checked && action !== 'view') next.view = true;
        return next;
      }),
    );
  };

  const toggleCategoryAction = (mods: ModuleDef[], action: ActionKey | 'all', checked: boolean) => {
    setMode('custom');
    const keys = new Set(mods.map((m) => m.key));
    setModules((prev) =>
      prev.map((m) => {
        if (!keys.has(m.moduleKey)) return m;
        if (action === 'all') {
          return {
            ...m,
            view: checked,
            create: checked,
            edit: checked,
            delete: checked,
            export: checked,
            approve: checked,
          };
        }
        if (action === 'view' && !checked) {
          return { ...m, view: false, create: false, edit: false, delete: false, export: false, approve: false };
        }
        const next = { ...m, [action]: checked };
        if (checked && action !== 'view') next.view = true;
        return next;
      }),
    );
  };

  const toggleGlobalAction = (action: ActionKey | 'all', checked: boolean) => {
    if (!data) return;
    toggleCategoryAction(data.catalog, action, checked);
  };

  const applySelectAll = () => {
    if (!data) return;
    setMode('custom');
    setModules((prev) =>
      prev.map((m) => ({
        ...m,
        view: true,
        create: true,
        edit: true,
        delete: true,
        export: true,
        approve: true,
      })),
    );
  };

  const applyDeselectAll = () => {
    setMode('custom');
    setModules((prev) =>
      prev.map((m) => ({
        ...m,
        view: false,
        create: false,
        edit: false,
        delete: false,
        export: false,
        approve: false,
      })),
    );
  };

  const applyViewOnlyAll = () => {
    setMode('custom');
    setModules((prev) =>
      prev.map((m) => ({
        ...m,
        view: true,
        create: false,
        edit: false,
        delete: false,
        export: false,
        approve: false,
      })),
    );
  };

  const applyRoleDefaults = () => {
    if (!data) return;
    setMode('role_default');
    setModules(data.roleDefaultModules.map((m) => ({ ...m })));
  };

  const applyIdCardPreset = (preset: IdCardMode) => {
    if (!data) return;
    setMode('custom');
    setIdCardMode(preset);
    const next: Record<string, boolean> = {};
    for (const p of data.idCardCatalog) {
      if (preset === 'full') next[p.code] = true;
      else if (preset === 'view_only') next[p.code] = p.code === 'id_card.view';
      else if (preset === 'none') next[p.code] = false;
      else next[p.code] = idCardPerms[p.code] ?? false;
    }
    setIdCardPerms(next);
    updateModulePerm('id_card', 'view', preset !== 'none');
    if (preset === 'full') updateModulePerm('id_card', 'all', true);
    if (preset === 'view_only') {
      setModules((prev) =>
        prev.map((m) =>
          m.moduleKey === 'id_card'
            ? { ...m, view: true, create: false, edit: false, delete: false, export: false, approve: false }
            : m,
        ),
      );
    }
  };

  const handleGrantFullProjectAccess = async () => {
    if (!data) return;
    if (
      !window.confirm(
        `GRANT FULL PROJECT ACCESS to ${data.employee.fullName} (${data.employee.email})?\n\nThis grants View, Create, Edit, Delete, Export, and Approve across all existing and future modules, plus All Locations.`,
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      await api.put(`/user-access/employees/${employeeId}`, {
        permissionMode: 'full_access',
        fullProjectAccess: true,
        idCardMode: 'full',
        allLocations: true,
        modules: modules.map((m) => ({
          ...m,
          view: true,
          create: true,
          edit: true,
          delete: true,
          export: true,
          approve: true,
        })),
      });
      toast.success(`Full Project Access granted to ${data.employee.fullName}.`);
      onSaved?.();
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!data) return;
    setSaving(true);
    try {
      await api.put(`/user-access/employees/${employeeId}`, {
        permissionMode: mode,
        fullProjectAccess: mode === 'full_access',
        idCardMode,
        modules,
        idCardPermissions: idCardPerms,
        allLocations,
        locationIds,
        floorIds,
        sectionIds,
      });
      toast.success(`Permissions updated for ${data.employee.fullName}. Applied immediately.`);
      onSaved?.();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs">
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-ink-200 bg-surface shadow-2xl">
        {/* Dark Teal / Slate Header matching reference screenshot */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[#435b59] px-5 py-4 text-white">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/15">
              <Icon name="shield" size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold">
                {data ? `Access for @${data.employee.email}` : 'Loading employee access…'}
              </h2>
              {data && (
                <p className="truncate text-xs text-slate-200">
                  {data.employee.fullName} ({data.employee.employeeCode}) · Role: {data.employee.roleName} · Changes apply to the user immediately, without signing in again.
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {data && (
              mode === 'full_access' ? (
                <button
                  type="button"
                  onClick={applyRoleDefaults}
                  className="rounded-lg border border-amber-300/60 bg-amber-500/20 px-3 py-1.5 text-xs font-bold text-amber-100 hover:bg-amber-500/30"
                >
                  Revoke Full Access
                </button>
              ) : (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleGrantFullProjectAccess()}
                  className="rounded-lg bg-[#d9b64e] px-3 py-1.5 text-xs font-bold text-slate-900 shadow-xs hover:bg-[#e5c45f]"
                >
                  GRANT FULL PROJECT ACCESS
                </button>
              )
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-200 hover:bg-white/15 hover:text-white"
              aria-label="Close"
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>

        {/* Primary Tabs */}
        <div className="flex items-center gap-6 border-b border-ink-200 bg-surface px-5">
          <button
            type="button"
            onClick={() => setTab('modules')}
            className={`inline-flex items-center gap-2 border-b-2 py-3 text-sm font-semibold transition ${
              tab === 'modules' ? 'border-[#435b59] text-[#2c403e]' : 'border-transparent text-ink-500 hover:text-ink-800'
            }`}
          >
            <Icon name="shield" size={15} />
            Module permissions
          </button>
          <button
            type="button"
            onClick={() => setTab('stores')}
            className={`inline-flex items-center gap-2 border-b-2 py-3 text-sm font-semibold transition ${
              tab === 'stores' ? 'border-[#435b59] text-[#2c403e]' : 'border-transparent text-ink-500 hover:text-ink-800'
            }`}
          >
            <Icon name="org" size={15} />
            VM store &amp; floor access
          </button>
        </div>

        {/* Body */}
        {loading ? (
          <div className="p-6"><Skeleton lines={8} /></div>
        ) : error ? (
          <div className="p-6 text-sm text-red-600">{error}</div>
        ) : data && tab === 'modules' ? (
          <>
            {/* Toolbar matching reference screenshot */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-200 bg-ink-50 px-5 py-3">
              <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-ink-700">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name="permMode"
                    checked={mode !== 'role_default'}
                    onChange={() => setMode('custom')}
                  />
                  <span>{mode === 'full_access' ? 'Full Project Access' : 'Custom permissions'}</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name="permMode"
                    checked={mode === 'role_default'}
                    onChange={applyRoleDefaults}
                  />
                  <span>Use {data.employee.roleName} role defaults</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={applySelectAll} className="btn-secondary btn-sm">Select all</button>
                <button type="button" onClick={applyDeselectAll} className="btn-secondary btn-sm">Deselect all</button>
                <button type="button" onClick={applyViewOnlyAll} className="btn-secondary btn-sm">View only, all modules</button>
                <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800">
                  {grantedModuleCount} modules
                </span>
                <input
                  className="input h-8 w-44 py-0 text-xs"
                  placeholder="Filter modules..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>

            {/* Scrollable Permission Matrix */}
            <div className="flex-1 overflow-auto">
              <table className="w-full border-collapse text-sm">
                <thead className="sticky top-0 z-10 border-b border-ink-200 bg-ink-50 text-[11px] font-bold uppercase tracking-wider text-ink-600">
                  <tr>
                    <th className="px-5 py-2.5 text-left">MODULE</th>
                    {ACTIONS.map((a) => (
                      <th key={a.key} className="w-20 px-2 py-2.5 text-center">
                        <div>{a.label}</div>
                        <input
                          type="checkbox"
                          className="mt-1 h-4 w-4 cursor-pointer accent-[#435b59]"
                          checked={data.catalog.every((c) => permByKey.get(c.key)?.[a.key])}
                          onChange={(e) => toggleGlobalAction(a.key, e.target.checked)}
                          aria-label={`Toggle ${a.label} for all modules`}
                        />
                      </th>
                    ))}
                    <th className="w-20 px-2 py-2.5 text-center">
                      <div>ALL</div>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {categories.map(([cat, mods]) => {
                    const collapsed = Boolean(collapsedCats[cat]);
                    const grantedInCat = mods.filter((m) => permByKey.get(m.key)?.view).length;
                    return (
                      <Fragment key={cat}>
                        <tr className="bg-ink-50/70">
                          <td className="px-5 py-2 font-bold text-xs uppercase tracking-wider text-ink-700">
                            <button
                              type="button"
                              className="inline-flex items-center gap-1.5"
                              onClick={() => setCollapsedCats((c) => ({ ...c, [cat]: !c[cat] }))}
                            >
                              <span>{collapsed ? '▸' : '▾'}</span>
                              <span>{cat}</span>
                              <span className="ml-1 font-normal text-ink-500">
                                {grantedInCat}/{mods.length} granted
                              </span>
                            </button>
                          </td>
                          {ACTIONS.map((a) => (
                            <td key={a.key} className="px-2 py-2 text-center">
                              <input
                                type="checkbox"
                                className="h-4 w-4 cursor-pointer accent-[#435b59]"
                                checked={mods.every((m) => permByKey.get(m.key)?.[a.key])}
                                onChange={(e) => toggleCategoryAction(mods, a.key, e.target.checked)}
                              />
                            </td>
                          ))}
                          <td className="px-2 py-2 text-center">
                            <input
                              type="checkbox"
                              className="h-4 w-4 cursor-pointer accent-[#435b59]"
                              checked={mods.every((m) => {
                                const p = permByKey.get(m.key);
                                return p && p.view && p.create && p.edit && p.delete && p.export && p.approve;
                              })}
                              onChange={(e) => toggleCategoryAction(mods, 'all', e.target.checked)}
                            />
                          </td>
                        </tr>
                        {!collapsed &&
                          mods.map((mod) => {
                            const perm = permByKey.get(mod.key) ?? {
                              moduleKey: mod.key,
                              view: false,
                              create: false,
                              edit: false,
                              delete: false,
                              export: false,
                              approve: false,
                            };
                            const allChecked =
                              perm.view && perm.create && perm.edit && perm.delete && perm.export && perm.approve;
                            return (
                              <tr key={mod.key} className="hover:bg-ink-50/50">
                                <td className="px-5 py-2.5 pl-9 font-medium text-ink-800">
                                  {mod.label}
                                  {mod.hasExternalLink && (
                                    <span className="ml-1.5 text-xs text-ink-400">↗</span>
                                  )}
                                </td>
                                {ACTIONS.map((a) => (
                                  <td key={a.key} className="px-2 py-2.5 text-center">
                                    <input
                                      type="checkbox"
                                      className="h-4 w-4 cursor-pointer accent-[#435b59]"
                                      checked={perm[a.key]}
                                      onChange={(e) => updateModulePerm(mod.key, a.key, e.target.checked)}
                                    />
                                  </td>
                                ))}
                                <td className="px-2 py-2.5 text-center">
                                  <input
                                    type="checkbox"
                                    className="h-4 w-4 cursor-pointer accent-[#435b59]"
                                    checked={allChecked}
                                    onChange={(e) => updateModulePerm(mod.key, 'all', e.target.checked)}
                                  />
                                </td>
                              </tr>
                            );
                          })}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>

              {/* Special Granular Employee ID Card Permissions Section */}
              <div className="border-t border-ink-200 bg-ink-50/40 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-brand-900">Employee ID Card Module — Granular Access</h3>
                    <p className="text-xs text-ink-500">
                      Configure full, view-only, or granular ID Card permissions (public QR view remains restricted).
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['full', 'Full ID Card Access'],
                        ['view_only', 'View Only ID Card'],
                        ['custom', 'Custom'],
                        ['none', 'No ID Card Access'],
                      ] as const
                    ).map(([preset, label]) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => applyIdCardPreset(preset)}
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                          idCardMode === preset
                            ? 'bg-[#435b59] text-white'
                            : 'border border-ink-300 bg-surface text-ink-700 hover:bg-ink-100'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {data.idCardCatalog.map((p) => (
                    <label
                      key={p.code}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-surface px-3 py-2 text-xs font-medium text-ink-800"
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[#435b59]"
                        checked={Boolean(idCardPerms[p.code])}
                        onChange={(e) => {
                          setMode('custom');
                          setIdCardMode('custom');
                          setIdCardPerms((prev) => ({ ...prev, [p.code]: e.target.checked }));
                        }}
                      />
                      <span>{p.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </>
        ) : data && tab === 'stores' ? (
          <div className="flex-1 overflow-auto p-5 space-y-6">
            {/* Store / Location Access */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-brand-900">Store / Location Access</h3>
                  <p className="text-xs text-ink-500">Assign BEL, DAV, SHI, or All Locations independently of module permissions.</p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 py-1.5 text-xs font-bold text-brand-900">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[#435b59]"
                    checked={allLocations}
                    onChange={(e) => setAllLocations(e.target.checked)}
                  />
                  All Locations Access
                </label>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {data.storeAccess.availableLocations.map((loc) => (
                  <label
                    key={loc.id}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-ink-200 bg-surface p-3 text-sm font-medium"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#435b59]"
                      disabled={allLocations}
                      checked={allLocations || locationIds.includes(loc.id)}
                      onChange={(e) =>
                        setLocationIds((prev) =>
                          e.target.checked ? [...prev, loc.id] : prev.filter((id) => id !== loc.id),
                        )
                      }
                    />
                    <span>
                      <strong className="font-mono text-brand-800">{loc.code}</strong> · {loc.name}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {/* Floor Access */}
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-brand-900">Floor Access</h3>
              <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {data.storeAccess.availableFloors.map((f) => (
                  <label
                    key={f.id}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-surface px-3 py-2 text-xs font-medium"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#435b59]"
                      checked={floorIds.includes(f.id)}
                      onChange={(e) =>
                        setFloorIds((prev) => (e.target.checked ? [...prev, f.id] : prev.filter((id) => id !== f.id)))
                      }
                    />
                    <span>{f.name} ({f.code})</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Section Access */}
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-brand-900">Section Access</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {data.storeAccess.availableSections.map((s) => (
                  <label
                    key={s.id}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-surface px-3 py-2 text-xs font-medium"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#435b59]"
                      checked={sectionIds.includes(s.id)}
                      onChange={(e) =>
                        setSectionIds((prev) =>
                          e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id),
                        )
                      }
                    />
                    <span>{s.name}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Permission Audit Trail */}
            <div className="space-y-2 border-t border-ink-200 pt-4">
              <h3 className="text-sm font-bold text-brand-900">Permission Change Audit Trail</h3>
              {data.auditLogs.length === 0 ? (
                <p className="text-xs text-ink-500">No permission changes recorded for this employee yet.</p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-ink-200">
                  <table className="table-base text-xs">
                    <thead>
                      <tr>
                        <th>Date &amp; Time</th>
                        <th>Admin</th>
                        <th>Action</th>
                        <th>Module</th>
                        <th>Store Scope</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.auditLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="whitespace-nowrap">{formatDateTime(log.createdAt)}</td>
                          <td>{log.adminName}</td>
                          <td><Badge tone="neutral">{log.actionPerformed}</Badge></td>
                          <td>{log.moduleKey}</td>
                          <td>{log.locationScope || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-200 bg-surface px-5 py-3">
          <p className="text-xs text-ink-500">
            Any action automatically includes View; removing View removes the rest.
          </p>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              disabled={saving || loading || !data}
              onClick={() => void handleSave()}
              className="rounded-lg bg-[#435b59] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#364b49] disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save permissions'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
