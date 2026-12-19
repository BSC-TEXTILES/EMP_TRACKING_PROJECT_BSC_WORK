import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, errorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { Badge, Skeleton } from './ui';
import { Icon } from './icons';

type ActionKey = 'view' | 'create' | 'edit' | 'delete' | 'export' | 'approve' | 'manage';
type PermissionMode = 'role_default' | 'custom' | 'full_access';
type IdCardMode = 'none' | 'view_only' | 'custom' | 'full';
type TabKey = 'modules' | 'location' | 'triggers' | 'audit';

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
  manage?: boolean;
}

interface AccessResponse {
  employee: {
    id: number; employeeCode: string; fullName: string; email: string; status: string;
    roleName: string; roleSlug: string; designationTitle: string;
    locationCode: string | null; locationName: string | null;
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
    availableEmployees?: { id: number; employeeCode: string; fullName: string; locationId: number | null; locationCode: string | null; floorId: number | null; sectionId: number | null; roleName: string }[];
  };
  auditLogs: {
    id: number; adminName: string; moduleKey: string; actionPerformed: string;
    previousValue: string | null; newValue: string | null; locationScope: string | null; createdAt: string;
  }[];
}

interface TriggerRule {
  id: number; name: string; eventType: string; roleSlug: string | null; userId: number | null;
  locationId: number | null; floorId: number | null; sectionId: number | null;
  conditions: Record<string, unknown>; actions: string[]; recipients: (string | number)[];
  isEnabled: boolean; lastRunAt: string | null; createdAt: string; updatedAt: string; createdByName: string | null;
}

interface TriggerRun {
  id: number; ruleId: number; ruleName: string; eventType: string; targetEmployeeId: number | null;
  targetName: string | null; status: string; result: Record<string, unknown>; createdAt: string;
}

interface TriggerResponse {
  rules: TriggerRule[];
  runs: TriggerRun[];
  events: string[];
  actions: string[];
  employees: { id: number; name: string; code: string; roleSlug: string; locationId: number | null }[];
  locations: { id: number; code: string; name: string }[];
  floors: { id: number; locationId: number | null; name: string }[];
  sections: { id: number; floorId: number | null; name: string }[];
}

interface TriggerForm {
  id?: number;
  name: string;
  eventType: string;
  roleSlug: string;
  userId: string;
  locationId: string;
  floorId: string;
  sectionId: string;
  conditions: string;
  actions: string[];
  recipients: string;
  isEnabled: boolean;
}

const ACTIONS: { key: ActionKey; label: string }[] = [
  { key: 'view', label: 'VIEW' },
  { key: 'create', label: 'CREATE' },
  { key: 'edit', label: 'EDIT' },
  { key: 'delete', label: 'DELETE' },
  { key: 'export', label: 'EXPORT' },
  { key: 'approve', label: 'APPROVE' },
  { key: 'manage', label: 'MANAGE' },
];

const ACTION_LABELS: Record<string, string> = {
  refresh_permissions: 'Refresh user permissions',
  revoke_location_access: 'Revoke removed location access',
  notify_employee: 'Notify affected employee',
  notify_recipients: 'Notify recipients',
  notify_manager: 'Notify reporting manager',
  audit: 'Write audit record',
};

const EVENT_LABELS: Record<string, string> = {
  'permission.saved': 'User permissions saved',
  'location.assigned': 'Employee assigned to location / floor',
  'location.access_removed': 'Location access removed',
  'section.assigned': 'Employee assigned to section',
  'request.submitted': 'Employee submits request',
  'approval.pending': 'Approval pending beyond time',
};

const EMPTY_FORM: TriggerForm = {
  name: '', eventType: 'permission.saved', roleSlug: '', userId: '', locationId: '', floorId: '', sectionId: '',
  conditions: '{}', actions: ['refresh_permissions', 'audit'], recipients: '', isEnabled: true,
};

function permOf(m?: Partial<ModulePerm>): Required<ModulePerm> {
  return {
    moduleKey: m?.moduleKey ?? '',
    view: Boolean(m?.view), create: Boolean(m?.create), edit: Boolean(m?.edit), delete: Boolean(m?.delete),
    export: Boolean(m?.export), approve: Boolean(m?.approve), manage: Boolean(m?.manage),
  };
}

function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export default function ManageAccessModal({
  employeeId, onClose, onSaved,
}: {
  employeeId: number | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const toast = useToast();
  const { user, has } = useAuth();
  const canGrantFullAccess = Boolean(
    user && (user.roleSlug === 'super_admin' || has('*', 'roles.manage', 'admin.dashboard') || (user.roleLevel ?? 0) >= 80),
  );

  const [data, setData] = useState<AccessResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<TabKey>('modules');
  const [dirty, setDirty] = useState(false);

  const [mode, setMode] = useState<PermissionMode>('role_default');
  const [modules, setModules] = useState<ModulePerm[]>([]);
  const [idCardMode, setIdCardMode] = useState<IdCardMode>('none');
  const [idCardPerms, setIdCardPerms] = useState<Record<string, boolean>>({});
  const [allLocations, setAllLocations] = useState(false);
  const [locationIds, setLocationIds] = useState<number[]>([]);
  const [floorIds, setFloorIds] = useState<number[]>([]);
  const [sectionIds, setSectionIds] = useState<number[]>([]);

  const [search, setSearch] = useState('');
  const [locationSearch, setLocationSearch] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});

  const [triggers, setTriggers] = useState<TriggerResponse | null>(null);
  const [triggerLoading, setTriggerLoading] = useState(false);
  const [triggerError, setTriggerError] = useState('');
  const [triggerForm, setTriggerForm] = useState<TriggerForm | null>(null);
  const [triggerSaving, setTriggerSaving] = useState(false);

  const load = useCallback(async () => {
    if (!employeeId) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.get<AccessResponse>(`/user-access/employees/${employeeId}`);
      setData(res);
      setMode(res.permissionMode);
      setModules(res.modules.map((m) => permOf(m)));
      setIdCardMode(res.idCardMode);
      setIdCardPerms(res.idCardPermissions);
      setAllLocations(res.storeAccess.allLocations);
      setLocationIds(res.storeAccess.locationIds);
      setFloorIds(res.storeAccess.floorIds);
      setSectionIds(res.storeAccess.sectionIds);
      setDirty(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  const loadTriggers = useCallback(async () => {
    setTriggerLoading(true);
    setTriggerError('');
    try {
      setTriggers(await api.get<TriggerResponse>('/user-access/trigger-rules'));
    } catch (err) {
      setTriggerError(errorMessage(err));
    } finally {
      setTriggerLoading(false);
    }
  }, []);

  useEffect(() => {
    if (employeeId) {
      setSearch('');
      setLocationSearch('');
      setAuditSearch('');
      setTab('modules');
      setTriggerForm(null);
      void load();
      void loadTriggers();
    } else {
      setData(null);
    }
  }, [employeeId, load, loadTriggers]);

  const requestClose = useCallback(() => {
    if (dirty && !window.confirm('You have unsaved permission changes. Discard them and close?')) return;
    onClose();
  }, [dirty, onClose]);

  useEffect(() => {
    if (!employeeId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onBeforeUnload);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.body.style.overflow = previous;
    };
  }, [employeeId, requestClose, dirty]);

  const categories = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    const groups = new Map<string, ModuleDef[]>();
    for (const mod of data.catalog) {
      if (term && !mod.label.toLowerCase().includes(term) && !mod.category.toLowerCase().includes(term)) continue;
      if (!groups.has(mod.category)) groups.set(mod.category, []);
      groups.get(mod.category)!.push(mod);
    }
    return [...groups.entries()];
  }, [data, search]);

  const permByKey = useMemo(() => new Map(modules.map((m) => [m.moduleKey, permOf(m)])), [modules]);
  const grantedModuleCount = useMemo(() => modules.filter((m) => m.view).length, [modules]);
  const grantedActionCount = useMemo(
    () => modules.reduce((sum, m) => sum + ACTIONS.filter((a) => Boolean(permOf(m)[a.key])).length, 0),
    [modules],
  );

  const filteredLocations = useMemo(() => {
    if (!data) return [];
    const term = locationSearch.trim().toLowerCase();
    return data.storeAccess.availableLocations.filter((l) => !term || `${l.name} ${l.code}`.toLowerCase().includes(term));
  }, [data, locationSearch]);

  const filteredAudit = useMemo(() => {
    if (!data) return [];
    const term = auditSearch.trim().toLowerCase();
    return data.auditLogs.filter((log) => !term || [log.adminName, log.moduleKey, log.actionPerformed, log.previousValue, log.newValue, log.createdAt].some((v) => v?.toLowerCase().includes(term)));
  }, [data, auditSearch]);

  if (!employeeId) return null;

  const mutate = (updater: () => void) => {
    updater();
    setDirty(true);
  };

  const updateModulePerm = (moduleKey: string, action: ActionKey | 'all', checked: boolean) => {
    mutate(() => {
      setMode('custom');
      setModules((prev) =>
        prev.map((m) => {
          if (m.moduleKey !== moduleKey) return m;
          if (action === 'all') {
            return { moduleKey, view: checked, create: checked, edit: checked, delete: checked, export: checked, approve: checked, manage: checked };
          }
          if (action === 'view' && !checked) {
            return { moduleKey, view: false, create: false, edit: false, delete: false, export: false, approve: false, manage: false };
          }
          const next = { ...permOf(m), [action]: checked };
          if (checked && action !== 'view') next.view = true;
          return next;
        }),
      );
      if (moduleKey === 'id_card' && action === 'view' && !checked) {
        setIdCardMode('none');
        setIdCardPerms((prev) => Object.fromEntries(Object.keys(prev).map((k) => [k, false])));
      } else if (moduleKey === 'id_card' && action === 'all') {
        setIdCardMode(checked ? 'full' : 'none');
        if (data) setIdCardPerms(Object.fromEntries(data.idCardCatalog.map((p) => [p.code, checked])));
      }
    });
  };

  const toggleCategoryAction = (mods: ModuleDef[], action: ActionKey | 'all', checked: boolean) => {
    mutate(() => {
      setMode('custom');
      const keys = new Set(mods.map((m) => m.key));
      setModules((prev) =>
        prev.map((m) => {
          if (!keys.has(m.moduleKey)) return m;
          if (action === 'all') {
            return { moduleKey: m.moduleKey, view: checked, create: checked, edit: checked, delete: checked, export: checked, approve: checked, manage: checked };
          }
          if (action === 'view' && !checked) {
            return { moduleKey: m.moduleKey, view: false, create: false, edit: false, delete: false, export: false, approve: false, manage: false };
          }
          const next = { ...permOf(m), [action]: checked };
          if (checked && action !== 'view') next.view = true;
          return next;
        }),
      );
    });
  };

  const applyPreset = (preset: 'all' | 'none' | 'view') => {
    if (!data) return;
    mutate(() => {
      setMode('custom');
      setModules((prev) =>
        prev.map((m) => ({
          moduleKey: m.moduleKey,
          view: preset !== 'none',
          create: preset === 'all', edit: preset === 'all', delete: preset === 'all',
          export: preset === 'all', approve: preset === 'all',
          manage: preset === 'all' && Boolean(data.catalog.find((c) => c.key === m.moduleKey)?.actions.manage ?? data.catalog.find((c) => c.key === m.moduleKey)?.actions.edit ?? data.catalog.find((c) => c.key === m.moduleKey)?.actions.approve),
        })),
      );
    });
  };

  const applyRoleDefaults = () => {
    if (!data) return;
    mutate(() => {
      setMode('role_default');
      setModules(data.roleDefaultModules.map((m) => permOf(m)));
      setIdCardMode('none');
    });
  };

  const applyIdCardPreset = (preset: IdCardMode) => {
    if (!data) return;
    mutate(() => {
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
      setModules((prev) => prev.map((m) => m.moduleKey === 'id_card'
        ? { ...permOf(m), view: preset !== 'none', create: preset === 'full', edit: preset === 'full', delete: preset === 'full', export: preset === 'full', approve: preset === 'full', manage: preset === 'full' }
        : m));
    });
  };

  const toggleId = (list: number[], setList: (next: number[]) => void, id: number, checked: boolean) => {
    mutate(() => setList(checked ? [...new Set([...list, id])] : list.filter((v) => v !== id)));
  };

  const toggleLocation = (id: number, checked: boolean) => {
    if (!data) return;
    const floors = data.storeAccess.availableFloors.filter((f) => f.locationId === id).map((f) => f.id);
    const sections = data.storeAccess.availableSections.filter((s) => {
      const floor = data.storeAccess.availableFloors.find((f) => f.id === s.floorId);
      return floor?.locationId === id;
    }).map((s) => s.id);
    mutate(() => {
      setLocationIds(checked ? [...new Set([...locationIds, id])] : locationIds.filter((v) => v !== id));
      setFloorIds(checked ? [...new Set([...floorIds, ...floors])] : floorIds.filter((v) => !floors.includes(v)));
      setSectionIds(checked ? [...new Set([...sectionIds, ...sections])] : sectionIds.filter((v) => !sections.includes(v)));
    });
  };

  const toggleFloor = (id: number, checked: boolean) => {
    if (!data) return;
    const sections = data.storeAccess.availableSections.filter((s) => s.floorId === id).map((s) => s.id);
    mutate(() => {
      setFloorIds(checked ? [...new Set([...floorIds, id])] : floorIds.filter((v) => v !== id));
      setSectionIds(checked ? [...new Set([...sectionIds, ...sections])] : sectionIds.filter((v) => !sections.includes(v)));
    });
  };

  const handleGrantFullProjectAccess = async () => {
    if (!data) return;
    if (!window.confirm(`GRANT FULL PROJECT ACCESS to ${data.employee.fullName} (${data.employee.email})?\n\nThis grants every permission across all modules and All Locations.`)) return;
    setSaving(true);
    try {
      await api.put(`/user-access/employees/${employeeId}`, {
        permissionMode: 'full_access', fullProjectAccess: true, idCardMode: 'full', allLocations: true,
        modules: modules.map((m) => ({ ...permOf(m), view: true, create: true, edit: true, delete: true, export: true, approve: true, manage: true })),
        idCardPermissions: Object.fromEntries((data.idCardCatalog ?? []).map((p) => [p.code, true])),
        locationIds, floorIds, sectionIds,
      });
      toast.success(`Full Project Access granted to ${data.employee.fullName}.`);
      setDirty(false);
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
    if (!window.confirm(`Save permission changes for ${data.employee.fullName}?\n\nChanges take effect immediately.`)) return;
    setSaving(true);
    try {
      await api.put(`/user-access/employees/${employeeId}`, {
        permissionMode: mode, fullProjectAccess: mode === 'full_access', idCardMode,
        modules: modules.map((m) => permOf(m)), idCardPermissions: idCardPerms,
        allLocations, locationIds, floorIds, sectionIds,
      });
      toast.success(`Permissions updated for ${data.employee.fullName}. Applied immediately.`);
      setDirty(false);
      onSaved?.();
      await load();
      void loadTriggers();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const openTriggerForm = (rule?: TriggerRule) => {
    if (!rule) {
      setTriggerForm({ ...EMPTY_FORM });
      return;
    }
    setTriggerForm({
      id: rule.id,
      name: rule.name,
      eventType: rule.eventType,
      roleSlug: rule.roleSlug ?? '',
      userId: rule.userId ? String(rule.userId) : '',
      locationId: rule.locationId ? String(rule.locationId) : '',
      floorId: rule.floorId ? String(rule.floorId) : '',
      sectionId: rule.sectionId ? String(rule.sectionId) : '',
      conditions: JSON.stringify(rule.conditions ?? {}, null, 2),
      actions: rule.actions,
      recipients: (rule.recipients ?? []).map(String).join(', '),
      isEnabled: rule.isEnabled,
    });
  };

  const saveTrigger = async () => {
    if (!triggerForm) return;
    let conditions: Record<string, unknown> = {};
    try {
      conditions = JSON.parse(triggerForm.conditions || '{}') as Record<string, unknown>;
      if (!conditions || typeof conditions !== 'object' || Array.isArray(conditions)) throw new Error('Conditions must be a JSON object.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Conditions must be valid JSON.');
      return;
    }
    if (!triggerForm.name.trim() || triggerForm.actions.length === 0) {
      toast.error('Enter a trigger name and select at least one action.');
      return;
    }
    const payload = {
      name: triggerForm.name.trim(), eventType: triggerForm.eventType,
      roleSlug: triggerForm.roleSlug || null,
      userId: triggerForm.userId ? Number(triggerForm.userId) : null,
      locationId: triggerForm.locationId ? Number(triggerForm.locationId) : null,
      floorId: triggerForm.floorId ? Number(triggerForm.floorId) : null,
      sectionId: triggerForm.sectionId ? Number(triggerForm.sectionId) : null,
      conditions,
      actions: triggerForm.actions,
      recipients: triggerForm.recipients.split(',').map((v) => v.trim()).filter(Boolean),
      isEnabled: triggerForm.isEnabled,
    };
    setTriggerSaving(true);
    try {
      if (triggerForm.id) await api.put(`/user-access/trigger-rules/${triggerForm.id}`, payload);
      else await api.post('/user-access/trigger-rules', payload);
      toast.success(triggerForm.id ? 'Trigger rule updated.' : 'Trigger rule created.');
      setTriggerForm(null);
      await loadTriggers();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTriggerSaving(false);
    }
  };

  const deleteTrigger = async (rule: TriggerRule) => {
    if (!window.confirm(`Delete trigger rule "${rule.name}"?`)) return;
    try {
      await api.del(`/user-access/trigger-rules/${rule.id}`);
      toast.success('Trigger rule deleted.');
      await loadTriggers();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const exportAudit = () => {
    if (!data) return;
    const rows = [['Date', 'Performed by', 'Module', 'Action', 'Previous', 'New', 'Location scope']];
    for (const log of filteredAudit) {
      rows.push([log.createdAt, log.adminName, log.moduleKey, log.actionPerformed, log.previousValue ?? '', log.newValue ?? '', log.locationScope ?? '']);
    }
    const blob = new Blob([rows.map((row) => row.map(csvEscape).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `access-audit-${data.employee.employeeCode}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const modal = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs"
      role="dialog" aria-modal="true" aria-label="User access"
      onClick={(e) => { if (e.target === e.currentTarget) requestClose(); }}
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-ink-200 bg-surface shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[#435b59] px-5 py-4 text-white">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/15"><Icon name="shield" size={20} /></div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold">{data ? `Access for @${data.employee.email}` : 'Loading user access…'}</h2>
              {data && (
                <p className="truncate text-xs text-slate-200">
                  {data.employee.fullName} ({data.employee.employeeCode}) · Role: {data.employee.roleName}
                  {data.employee.locationCode ? ` · Location: ${data.employee.locationCode}` : ''} · Changes apply immediately.
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {data && canGrantFullAccess && mode !== 'full_access' && (
              <button type="button" disabled={saving} onClick={() => void handleGrantFullProjectAccess()} className="rounded-md bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-amber-300">GRANT FULL PROJECT ACCESS</button>
            )}
            {dirty && <span className="rounded-full bg-amber-300/20 px-2 py-1 text-[11px] font-semibold text-amber-100">Unsaved changes</span>}
            <button type="button" onClick={requestClose} className="rounded-lg p-1.5 text-slate-200 hover:bg-white/15 hover:text-white" aria-label="Close"><Icon name="close" size={18} /></button>
          </div>
        </div>

        <div className="flex overflow-x-auto border-b border-ink-200 bg-surface px-4" role="tablist">
          {([
            ['modules', 'Module permissions'],
            ['location', 'Location, store & floor access'],
            ['triggers', 'Trigger rules'],
            ['audit', 'Access history'],
          ] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
              className={`whitespace-nowrap border-b-2 px-4 py-2.5 text-xs font-semibold ${tab === key ? 'border-[#435b59] text-[#314745]' : 'border-transparent text-ink-500 hover:text-ink-800'}`}>
              {label}
            </button>
          ))}
        </div>

        {loading ? <div className="p-6"><Skeleton lines={8} /></div>
          : error ? <div className="p-6 text-sm text-red-600" role="alert">{error}</div>
          : data ? (
            <>
              {tab === 'modules' && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-200 bg-ink-50 px-5 py-3">
                    <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-ink-700">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input type="radio" name="permMode" checked={mode !== 'role_default'} onChange={() => mutate(() => setMode('custom'))} />
                        <span>{mode === 'full_access' ? 'Full Project Access' : 'Custom permissions'}</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input type="radio" name="permMode" checked={mode === 'role_default'} onChange={applyRoleDefaults} />
                        <span>Use {data.employee.roleName} role defaults</span>
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => applyPreset('all')} className="btn-secondary btn-sm">Select all</button>
                      <button type="button" onClick={() => applyPreset('none')} className="btn-secondary btn-sm">Deselect all</button>
                      <button type="button" onClick={() => applyPreset('view')} className="btn-secondary btn-sm">View only, all modules</button>
                      <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-emerald-800">{grantedModuleCount} / {modules.length} modules · {grantedActionCount} grants</span>
                      <input className="input h-8 w-44 py-0 text-xs" placeholder="Filter modules..." value={search} onChange={(e) => setSearch(e.target.value)} />
                    </div>
                  </div>
                  <div className="flex-1 overflow-auto">
                    <table className="w-full border-collapse text-sm">
                      <thead className="sticky top-0 z-10 border-b border-ink-200 bg-ink-50 text-[11px] font-bold uppercase tracking-wider text-ink-600">
                        <tr>
                          <th className="px-5 py-2.5 text-left">Module</th>
                          {ACTIONS.map((a) => (
                            <th key={a.key} className="w-16 px-2 py-2.5 text-center">
                              <div>{a.label}</div>
                              <input type="checkbox" className="mt-1 h-4 w-4 cursor-pointer accent-[#435b59]" aria-label={`Toggle ${a.label} for all modules`}
                                checked={data.catalog.length > 0 && data.catalog.every((c) => permByKey.get(c.key)?.[a.key])}
                                onChange={(e) => toggleCategoryAction(data.catalog, a.key, e.target.checked)} />
                            </th>
                          ))}
                          <th className="w-16 px-2 py-2.5 text-center"><div>ALL</div></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ink-100">
                        {categories.map(([cat, mods]) => {
                          const collapsed = Boolean(collapsedCats[cat]);
                          const grantedInCat = mods.filter((m) => permByKey.get(m.key)?.view).length;
                          return (
                            <Fragment key={cat}>
                              <tr className="bg-ink-50/70">
                                <td className="px-5 py-2 text-xs font-bold uppercase tracking-wider text-ink-700">
                                  <button type="button" className="inline-flex items-center gap-1.5" onClick={() => setCollapsedCats((c) => ({ ...c, [cat]: !c[cat] }))} aria-expanded={!collapsed}>
                                    <span>{collapsed ? '▸' : '▾'}</span><span>{cat}</span>
                                    <span className="ml-1 font-normal text-ink-500">{grantedInCat}/{mods.length} granted</span>
                                  </button>
                                </td>
                                {ACTIONS.map((a) => (
                                  <td key={a.key} className="px-2 py-2 text-center">
                                    <input type="checkbox" className="h-4 w-4 cursor-pointer accent-[#435b59]" aria-label={`${cat} ${a.label}`}
                                      checked={mods.length > 0 && mods.every((m) => permByKey.get(m.key)?.[a.key])}
                                      onChange={(e) => toggleCategoryAction(mods, a.key, e.target.checked)} />
                                  </td>
                                ))}
                                <td className="px-2 py-2 text-center">
                                  <input type="checkbox" className="h-4 w-4 cursor-pointer accent-[#435b59]" aria-label={`${cat} all`}
                                    checked={mods.length > 0 && mods.every((m) => { const p = permByKey.get(m.key); return p && ACTIONS.every((a) => p[a.key]); })}
                                    onChange={(e) => toggleCategoryAction(mods, 'all', e.target.checked)} />
                                </td>
                              </tr>
                              {!collapsed && mods.map((mod) => {
                                const perm = permByKey.get(mod.key) ?? permOf({ moduleKey: mod.key });
                                return (
                                  <tr key={mod.key} className="hover:bg-ink-50/50">
                                    <td className="px-5 py-2.5 pl-9 font-medium text-ink-800">{mod.label}</td>
                                    {ACTIONS.map((a) => (
                                      <td key={a.key} className="px-2 py-2.5 text-center">
                                        <input type="checkbox" className="h-4 w-4 cursor-pointer accent-[#435b59]" aria-label={`${mod.label} ${a.label}`}
                                          checked={perm[a.key]} onChange={(e) => updateModulePerm(mod.key, a.key, e.target.checked)} />
                                      </td>
                                    ))}
                                    <td className="px-2 py-2.5 text-center">
                                      <input type="checkbox" className="h-4 w-4 cursor-pointer accent-[#435b59]" aria-label={`${mod.label} all`}
                                        checked={ACTIONS.every((a) => perm[a.key])} onChange={(e) => updateModulePerm(mod.key, 'all', e.target.checked)} />
                                    </td>
                                  </tr>
                                );
                              })}
                            </Fragment>
                          );
                        })}
                        {categories.length === 0 && <tr><td colSpan={ACTIONS.length + 2} className="px-5 py-8 text-center text-sm text-ink-500">No modules match this filter.</td></tr>}
                      </tbody>
                    </table>
                    <div className="space-y-3 border-t border-ink-200 bg-ink-50/40 p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold text-brand-900">Employee ID Card — granular access</h3>
                          <p className="text-xs text-ink-500">Public QR view never exposes employee information.</p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {([['full', 'Full ID Card Access'], ['view_only', 'View Only ID Card'], ['custom', 'Custom'], ['none', 'No ID Card Access']] as const).map(([preset, label]) => (
                            <button key={preset} type="button" onClick={() => applyIdCardPreset(preset)}
                              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${idCardMode === preset ? 'bg-[#435b59] text-white' : 'border border-ink-300 bg-surface text-ink-700 hover:bg-ink-100'}`}>{label}</button>
                          ))}
                        </div>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {data.idCardCatalog.map((p) => (
                          <label key={p.code} className="flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-surface px-3 py-2 text-xs font-medium text-ink-800">
                            <input type="checkbox" className="h-4 w-4 accent-[#435b59]" checked={Boolean(idCardPerms[p.code])}
                              onChange={(e) => mutate(() => {
                                setIdCardMode('custom');
                                const next = { ...idCardPerms, [p.code]: e.target.checked };
                                setIdCardPerms(next);
                                setModules((prev) => prev.map((m) => m.moduleKey === 'id_card' ? { ...m, view: Object.values(next).some(Boolean) } : m));
                              })} />
                            <span>{p.label}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {tab === 'location' && (
                <div className="flex-1 overflow-auto p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-ink-900">Location, store, floor and section scope</h3>
                      <p className="text-xs text-ink-500">Changes narrow the employee's visible records across modules. Assigned employees are shown for the selected sections.</p>
                    </div>
                    <input className="input h-9 w-64 text-xs" placeholder="Search location, floor or section…" value={locationSearch} onChange={(e) => setLocationSearch(e.target.value)} />
                  </div>
                  <label className="mb-4 flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-sm font-semibold text-ink-800">
                    <input type="checkbox" className="h-4 w-4 accent-[#435b59]" checked={allLocations} onChange={(e) => mutate(() => { setAllLocations(e.target.checked); if (e.target.checked) { setLocationIds(data.storeAccess.availableLocations.map((l) => l.id)); setFloorIds(data.storeAccess.availableFloors.map((f) => f.id)); setSectionIds(data.storeAccess.availableSections.map((s) => s.id)); } })} />
                    All Locations (company-wide access)
                  </label>
                  <div className="mb-3 flex gap-2">
                    <button type="button" className="btn-secondary btn-sm" onClick={() => mutate(() => {
                      setAllLocations(false);
                      setLocationIds(filteredLocations.map((l) => l.id));
                      const locIds = new Set(filteredLocations.map((l) => l.id));
                      const floors = data.storeAccess.availableFloors.filter((f) => f.locationId !== null && locIds.has(f.locationId));
                      setFloorIds(floors.map((f) => f.id));
                      const floorIdsSet = new Set(floors.map((f) => f.id));
                      setSectionIds(data.storeAccess.availableSections.filter((s) => s.floorId !== null && floorIdsSet.has(s.floorId)).map((s) => s.id));
                    })}>Select all in scope</button>
                    <button type="button" className="btn-secondary btn-sm" onClick={() => mutate(() => { setAllLocations(false); setLocationIds([]); setFloorIds([]); setSectionIds([]); })}>Deselect all</button>
                  </div>
                  {allLocations && <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">All Locations is enabled. Floor and section filters still apply when selected below.</p>}
                  <div className="space-y-3">
                    {filteredLocations.map((loc) => {
                      const locFloors = data.storeAccess.availableFloors.filter((f) => f.locationId === loc.id);
                      return (
                        <div key={loc.id} className="rounded-lg border border-ink-200">
                          <label className="flex cursor-pointer items-center gap-2 bg-ink-50 px-3 py-2 text-sm font-semibold text-ink-900">
                            <input type="checkbox" className="h-4 w-4 accent-[#435b59]" checked={allLocations || locationIds.includes(loc.id)} onChange={(e) => toggleLocation(loc.id, e.target.checked)} />
                            <span>{loc.name}</span><span className="text-xs font-normal text-ink-500">({loc.code})</span>
                          </label>
                          <div className="space-y-2 p-3">
                            {locFloors.length === 0 && <p className="text-xs text-ink-400">No floors configured for this location yet.</p>}
                            {locFloors.map((floor) => {
                              const floorSections = data.storeAccess.availableSections.filter((s) => s.floorId === floor.id);
                              return (
                                <div key={floor.id} className="rounded-md border border-ink-100 bg-surface">
                                  <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs font-semibold text-ink-800">
                                    <input type="checkbox" className="h-4 w-4 accent-[#435b59]" checked={allLocations || floorIds.includes(floor.id)} onChange={(e) => toggleFloor(floor.id, e.target.checked)} />
                                    <span>{floor.name}</span><span className="font-normal text-ink-400">({floor.code})</span>
                                  </label>
                                  <div className="flex flex-wrap gap-2 border-t border-ink-100 px-3 py-2">
                                    {floorSections.length === 0 && <span className="text-[11px] text-ink-400">No sections configured on this floor.</span>}
                                    {floorSections.map((section) => (
                                      <label key={section.id} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-ink-200 px-2.5 py-1 text-[11px] font-medium text-ink-700">
                                        <input type="checkbox" className="h-3.5 w-3.5 accent-[#435b59]" checked={allLocations || sectionIds.includes(section.id)} onChange={(e) => toggleId(sectionIds, setSectionIds, section.id, e.target.checked)} />
                                        {section.name}
                                      </label>
                                    ))}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-5">
                    <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-600">Visible employees in selected scope</h4>
                    {(() => {
                      const employees = data.storeAccess.availableEmployees ?? [];
                      const visible = employees.filter((e) => {
                        if (!locationIds.includes(e.locationId ?? -1)) return false;
                        if (floorIds.length > 0 && !floorIds.includes(e.floorId ?? -1)) return false;
                        if (sectionIds.length > 0 && !sectionIds.includes(e.sectionId ?? -1)) return false;
                        return true;
                      });
                      return visible.length === 0 ? <p className="text-xs text-ink-500">No employees match the selected locations, floors and sections.</p> : (
                        <div className="max-h-48 overflow-auto rounded-lg border border-ink-200">
                          <table className="table-base text-xs">
                            <thead><tr><th>Employee</th><th>ID</th><th>Role</th><th>Location</th></tr></thead>
                            <tbody>{visible.map((e) => <tr key={e.id}><td>{e.fullName}</td><td className="font-mono">{e.employeeCode}</td><td>{e.roleName}</td><td>{e.locationCode ?? '—'}</td></tr>)}</tbody>
                          </table>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}

              {tab === 'triggers' && (
                <div className="flex-1 overflow-auto p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-ink-900">Automated trigger rules</h3>
                      <p className="text-xs text-ink-500">Rules run on the backend after real events and record every execution.</p>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" className="btn-secondary btn-sm" onClick={() => void loadTriggers()}>Refresh</button>
                      <button type="button" className="btn-primary btn-sm" onClick={() => openTriggerForm()}>New trigger rule</button>
                    </div>
                  </div>
                  {triggerError && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{triggerError}</p>}
                  {triggerLoading && !triggers ? <Skeleton lines={5} /> : triggers && (
                    <>
                      {triggerForm && (
                        <div className="mb-5 rounded-lg border border-brand-200 bg-brand-50/40 p-4">
                          <h4 className="mb-3 text-sm font-bold text-ink-900">{triggerForm.id ? 'Edit trigger rule' : 'New trigger rule'}</h4>
                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            <label className="text-xs font-semibold text-ink-700">Trigger name
                              <input className="input mt-1" value={triggerForm.name} onChange={(e) => setTriggerForm({ ...triggerForm, name: e.target.value })} placeholder="e.g. Revoke access on transfer" />
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Event
                              <select className="input mt-1" value={triggerForm.eventType} onChange={(e) => setTriggerForm({ ...triggerForm, eventType: e.target.value })}>
                                {triggers.events.map((ev) => <option key={ev} value={ev}>{EVENT_LABELS[ev] ?? ev}</option>)}
                              </select>
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Status
                              <select className="input mt-1" value={triggerForm.isEnabled ? 'enabled' : 'disabled'} onChange={(e) => setTriggerForm({ ...triggerForm, isEnabled: e.target.value === 'enabled' })}>
                                <option value="enabled">Enabled</option><option value="disabled">Disabled</option>
                              </select>
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Applicable employee (optional)
                              <select className="input mt-1" value={triggerForm.userId} onChange={(e) => setTriggerForm({ ...triggerForm, userId: e.target.value })}>
                                <option value="">Any employee</option>
                                {triggers.employees.map((emp) => <option key={emp.id} value={emp.id}>{emp.name} ({emp.code})</option>)}
                              </select>
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Applicable role slug (optional)
                              <input className="input mt-1" value={triggerForm.roleSlug} onChange={(e) => setTriggerForm({ ...triggerForm, roleSlug: e.target.value })} placeholder="e.g. floor_manager" />
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Applicable location
                              <select className="input mt-1" value={triggerForm.locationId} onChange={(e) => setTriggerForm({ ...triggerForm, locationId: e.target.value, floorId: '', sectionId: '' })}>
                                <option value="">Any location</option>
                                {triggers.locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.code})</option>)}
                              </select>
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Applicable floor
                              <select className="input mt-1" value={triggerForm.floorId} onChange={(e) => setTriggerForm({ ...triggerForm, floorId: e.target.value, sectionId: '' })}>
                                <option value="">Any floor</option>
                                {triggers.floors.filter((f) => !triggerForm.locationId || String(f.locationId) === triggerForm.locationId).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                              </select>
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Applicable section
                              <select className="input mt-1" value={triggerForm.sectionId} onChange={(e) => setTriggerForm({ ...triggerForm, sectionId: e.target.value })}>
                                <option value="">Any section</option>
                                {triggers.sections.filter((s) => !triggerForm.floorId || String(s.floorId) === triggerForm.floorId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                              </select>
                            </label>
                            <label className="text-xs font-semibold text-ink-700">Notification recipients
                              <input className="input mt-1" value={triggerForm.recipients} onChange={(e) => setTriggerForm({ ...triggerForm, recipients: e.target.value })} placeholder="role:hr_manager, user:self, 12" />
                              <span className="mt-1 block text-[11px] font-normal text-ink-500">Use role:slug, user:self or employee IDs separated by commas.</span>
                            </label>
                          </div>
                          <div className="mt-3 grid gap-3 lg:grid-cols-2">
                            <div>
                              <span className="text-xs font-semibold text-ink-700">Conditions (JSON object, optional)</span>
                              <textarea className="input mt-1 h-24 font-mono text-xs" value={triggerForm.conditions} onChange={(e) => setTriggerForm({ ...triggerForm, conditions: e.target.value })} placeholder='{"mode":"custom"}' />
                            </div>
                            <div>
                              <span className="text-xs font-semibold text-ink-700">Actions</span>
                              <div className="mt-1 grid gap-1.5 rounded-lg border border-ink-200 bg-surface p-3 sm:grid-cols-2">
                                {triggers.actions.map((action) => (
                                  <label key={action} className="flex cursor-pointer items-center gap-2 text-xs text-ink-800">
                                    <input type="checkbox" className="h-4 w-4 accent-[#435b59]" checked={triggerForm.actions.includes(action)}
                                      onChange={(e) => setTriggerForm({ ...triggerForm, actions: e.target.checked ? [...triggerForm.actions, action] : triggerForm.actions.filter((a) => a !== action) })} />
                                    {ACTION_LABELS[action] ?? action}
                                  </label>
                                ))}
                              </div>
                            </div>
                          </div>
                          <div className="mt-3 flex justify-end gap-2">
                            <button type="button" className="btn-secondary btn-sm" onClick={() => setTriggerForm(null)}>Cancel</button>
                            <button type="button" className="btn-primary btn-sm" disabled={triggerSaving} onClick={() => void saveTrigger()}>{triggerSaving ? 'Saving…' : 'Save trigger rule'}</button>
                          </div>
                        </div>
                      )}

                      <div className="overflow-x-auto rounded-lg border border-ink-200">
                        <table className="table-base text-xs">
                          <thead><tr><th>Rule</th><th>Event</th><th>Scope</th><th>Actions</th><th>Status</th><th>Last run</th><th /></tr></thead>
                          <tbody>
                            {triggers.rules.map((rule) => (
                              <tr key={rule.id}>
                                <td><p className="font-semibold text-ink-900">{rule.name}</p><p className="text-[11px] text-ink-500">{rule.createdByName ?? 'System'}</p></td>
                                <td>{EVENT_LABELS[rule.eventType] ?? rule.eventType}</td>
                                <td className="text-[11px] text-ink-600">
                                  {[rule.roleSlug, rule.userId ? `User #${rule.userId}` : '', rule.locationId ? `Location #${rule.locationId}` : '', rule.floorId ? `Floor #${rule.floorId}` : '', rule.sectionId ? `Section #${rule.sectionId}` : ''].filter(Boolean).join(' · ') || 'All users'}
                                </td>
                                <td className="text-[11px]">{rule.actions.map((a) => ACTION_LABELS[a] ?? a).join(', ')}</td>
                                <td><Badge tone={rule.isEnabled ? 'success' : 'neutral'}>{rule.isEnabled ? 'Enabled' : 'Disabled'}</Badge></td>
                                <td>{rule.lastRunAt ? formatDateTime(rule.lastRunAt) : '—'}</td>
                                <td className="whitespace-nowrap text-right">
                                  <button type="button" className="mr-2 font-semibold text-brand-700 hover:underline" onClick={() => openTriggerForm(rule)}>Edit</button>
                                  <button type="button" className="font-semibold text-red-600 hover:underline" onClick={() => void deleteTrigger(rule)}>Delete</button>
                                </td>
                              </tr>
                            ))}
                            {triggers.rules.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-ink-500">No trigger rules configured.</td></tr>}
                          </tbody>
                        </table>
                      </div>

                      <h4 className="mb-2 mt-5 text-xs font-bold uppercase tracking-wider text-ink-600">Execution history</h4>
                      <div className="max-h-56 overflow-auto rounded-lg border border-ink-200">
                        <table className="table-base text-xs">
                          <thead><tr><th>When</th><th>Rule</th><th>Employee</th><th>Status</th><th>Result</th></tr></thead>
                          <tbody>
                            {triggers.runs.map((run) => (
                              <tr key={run.id}>
                                <td>{formatDateTime(run.createdAt)}</td><td>{run.ruleName}</td><td>{run.targetName ?? '—'}</td>
                                <td><Badge tone={run.status === 'executed' ? 'success' : run.status === 'failed' ? 'danger' : 'neutral'}>{run.status}</Badge></td>
                                <td className="max-w-xs truncate font-mono text-[11px]" title={JSON.stringify(run.result)}>{JSON.stringify(run.result)}</td>
                              </tr>
                            ))}
                            {triggers.runs.length === 0 && <tr><td colSpan={5} className="px-4 py-5 text-center text-ink-500">No trigger executions recorded yet.</td></tr>}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}

              {tab === 'audit' && (
                <div className="flex-1 overflow-auto p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-ink-900">Access history</h3>
                      <p className="text-xs text-ink-500">Audit trail for this employee's access changes.</p>
                    </div>
                    <div className="flex gap-2">
                      <input className="input h-9 w-56 text-xs" placeholder="Search history…" value={auditSearch} onChange={(e) => setAuditSearch(e.target.value)} />
                      <button type="button" className="btn-secondary btn-sm" onClick={exportAudit}>Export CSV</button>
                    </div>
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-ink-200">
                    <table className="table-base text-xs">
                      <thead><tr><th>When</th><th>Performed by</th><th>Module</th><th>Action</th><th>Previous value</th><th>New value</th><th>Location scope</th></tr></thead>
                      <tbody>
                        {filteredAudit.map((log) => (
                          <tr key={log.id}>
                            <td className="whitespace-nowrap">{formatDateTime(log.createdAt)}</td><td>{log.adminName}</td><td>{log.moduleKey}</td><td>{log.actionPerformed}</td>
                            <td className="max-w-xs break-all font-mono text-[11px]">{log.previousValue ?? '—'}</td>
                            <td className="max-w-xs break-all font-mono text-[11px]">{log.newValue ?? '—'}</td>
                            <td>{log.locationScope ?? '—'}</td>
                          </tr>
                        ))}
                        {filteredAudit.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-ink-500">No access changes recorded.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-200 bg-surface px-5 py-3">
          <p className="text-xs text-ink-500">Any action automatically includes View; removing View removes the dependent permissions.</p>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary" onClick={requestClose}>Close</button>
            <button type="button" disabled={saving || loading || !data} onClick={() => void handleSave()} className="rounded-lg bg-[#435b59] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#364b49] disabled:opacity-50">
              {saving ? 'Saving…' : 'Save permissions'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
  return createPortal(modal, document.body);
}
