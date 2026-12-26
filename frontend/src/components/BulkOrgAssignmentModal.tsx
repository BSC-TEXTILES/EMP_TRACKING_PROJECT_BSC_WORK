import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, errorMessage } from '../lib/api';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { Badge, Modal, StatCard } from './ui';
import { Icon } from './icons';

export interface SingleEmployeePreset {
  id: number;
  employeeCode: string;
  fullName: string;
  locationId: number | null;
  locationName?: string | null;
  locationCode?: string | null;
  departmentId?: number | null;
  departmentName?: string | null;
  floorId?: number | null;
  sectionId?: number | null;
  designationId?: number | null;
  designationTitle?: string | null;
  roleId?: number | null;
  managerId?: number | null;
  status?: string;
}

export interface BulkFilterPreset {
  locationId?: number;
  departmentId?: number;
  floorId?: number;
  sectionId?: number;
  designationId?: number;
  roleId?: number;
  status?: string;
}

interface LocationOption {
  id: number;
  name: string;
  code: string;
}

interface ScopedOptions {
  location: { id: number; name: string; code: string };
  departments: { id: number; name: string; code: string; locationId: number | null; floorId: number | null; locationEmployeeCount: number; totalEmployeeCount: number }[];
  floors: { id: number; name: string; code: string }[];
  sections: { id: number; name: string; code: string; floorId: number | null; departmentId: number | null }[];
  designations: { id: number; title: string; departmentId: number | null; level: number }[];
  roles: { id: number; name: string; slug: string; level: number }[];
  managers: { id: number; employeeCode: string; fullName: string; designationTitle: string | null }[];
}

interface PreviewItem {
  id: number;
  employeeCode: string;
  fullName: string;
  valid: boolean;
  error: string | null;
  changedFields: string[];
  before: Record<string, string | null>;
  after: Record<string, string | null>;
}

interface PreviewResponse {
  totalMatched: number;
  validCount: number;
  invalidCount: number;
  unchangedCount: number;
  items: PreviewItem[];
}

/** Target list values: '' leaves the field as it is, CLEAR empties it, anything else is the chosen id. */
const CLEAR = 'clear';
const chosenId = (value: string) => (value && value !== CLEAR ? Number(value) : null);

interface BulkOrgAssignmentModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  initialEmployeeIds?: number[];
  initialSingleEmployee?: SingleEmployeePreset | null;
  initialFilter?: BulkFilterPreset;
  title?: string;
}

export default function BulkOrgAssignmentModal({
  open,
  onClose,
  onSuccess,
  initialEmployeeIds,
  initialSingleEmployee,
  initialFilter,
  title,
}: BulkOrgAssignmentModalProps) {
  const toast = useToast();
  const { user, has } = useAuth();
  const canCrossLocation =
    user?.roleSlug === 'super_admin' ||
    (user?.roleLevel ?? 0) >= 90 ||
    has('locations.view.all');

  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [scopedOptions, setScopedOptions] = useState<ScopedOptions | null>(null);
  const [allManagers, setAllManagers] = useState<{ id: number; employeeCode: string; fullName: string; locationId?: number | null; locationCode?: string | null }[]>([]);
  const [optionsError, setOptionsError] = useState('');
  const [optionsTry, setOptionsTry] = useState(0);

  // Selection mode
  const [singleScopeMode, setSingleScopeMode] = useState<'single' | 'matching'>('single');
  const [filterLocId, setFilterLocId] = useState<string>('');
  const [filterDeptId, setFilterDeptId] = useState<string>('');
  const [filterFloorId, setFilterFloorId] = useState<string>('');
  const [filterSectionId, setFilterSectionId] = useState<string>('');
  const [filterDesigId, setFilterDesigId] = useState<string>('');
  const [filterRoleId, setFilterRoleId] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('active');
  const [filterSearch, setFilterSearch] = useState<string>('');
  const [matchedList, setMatchedList] = useState<{ id: number; employeeCode: string; fullName: string; locationCode: string | null; departmentName: string | null; designationTitle: string | null }[]>([]);
  const [pickedEmpIds, setPickedEmpIds] = useState<number[]>([]);
  const [loadingMatched, setLoadingMatched] = useState(false);

  // Target values
  const [targetLocId, setTargetLocId] = useState<string>('');
  const [targetDeptId, setTargetDeptId] = useState<string>('');
  const [targetFloorId, setTargetFloorId] = useState<string>('');
  const [targetSectionId, setTargetSectionId] = useState<string>('');
  const [targetDesigId, setTargetDesigId] = useState<string>('');
  const [targetRoleId, setTargetRoleId] = useState<string>('');
  const [targetManagerId, setTargetManagerId] = useState<string>('');
  const [targetDeptHeadId, setTargetDeptHeadId] = useState<string>('');
  const [targetStatus, setTargetStatus] = useState<'' | 'active' | 'inactive'>('');
  const [reason, setReason] = useState('');

  // Step state
  const [step, setStep] = useState<'configure' | 'preview' | 'done'>('configure');
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeResult, setExecuteResult] = useState<{ bulkBatchId: string | null; updatedCount: number; skippedCount: number } | null>(null);

  // Reset on open
  useEffect(() => {
    if (!open) return;
    setStep('configure');
    setPreview(null);
    setExecuteResult(null);
    setSingleScopeMode('single');
    setReason('');

    const initLoc = initialSingleEmployee?.locationId ?? initialFilter?.locationId ?? '';
    setFilterLocId(initLoc ? String(initLoc) : '');
    setFilterDeptId(initialFilter?.departmentId ? String(initialFilter.departmentId) : '');
    setFilterFloorId(initialFilter?.floorId ? String(initialFilter.floorId) : '');
    setFilterSectionId(initialFilter?.sectionId ? String(initialFilter.sectionId) : '');
    setFilterDesigId(initialFilter?.designationId ? String(initialFilter.designationId) : '');
    setFilterRoleId(initialFilter?.roleId ? String(initialFilter.roleId) : '');
    setFilterStatus(initialFilter?.status ?? 'active');
    setFilterSearch('');
    setPickedEmpIds([]);

    for (const reset of [setTargetLocId, setTargetDeptId, setTargetFloorId, setTargetSectionId, setTargetDesigId, setTargetRoleId, setTargetManagerId, setTargetDeptHeadId]) reset('');
    setTargetStatus('');

    api
      .get<{ locations: LocationOption[] }>('/store-org/locations')
      .then((res) => {
        setLocations(res.locations);
        if (!initLoc && res.locations.length === 1) {
          setFilterLocId(String(res.locations[0].id));
        }
      })
      .catch(() => {});
    api
      .get<{ employees: { id: number; employeeCode: string; fullName: string; locationId?: number | null; locationCode?: string | null }[] }>('/store-org/employees?status=active')
      .then((res) => setAllManagers(res.employees))
      .catch(() => {});
    // Only on opening: the page behind reloads by itself and must not undo half-made choices.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /** The stores of the ticked employees, so the lists show that store and not the first one. */
  const pickedStores = useMemo(() => {
    const ids = new Set(initialEmployeeIds?.length ? initialEmployeeIds : pickedEmpIds);
    return [...new Set(allManagers.filter((m) => ids.has(m.id) && m.locationId).map((m) => m.locationId!))];
  }, [initialEmployeeIds, pickedEmpIds, allManagers]);

  const targetLocation = chosenId(targetLocId);
  const effectiveLocationId =
    targetLocation ?? (filterLocId ? Number(filterLocId) : null) ?? initialSingleEmployee?.locationId ?? pickedStores[0] ?? locations[0]?.id ?? null;

  useEffect(() => {
    if (!open || !effectiveLocationId) return undefined;
    let live = true;
    setScopedOptions(null);
    setOptionsError('');
    api
      .get<ScopedOptions>(`/store-org/locations/${effectiveLocationId}/options`)
      .then((res) => { if (live) setScopedOptions(res); })
      .catch((err) => { if (live) setOptionsError(errorMessage(err)); });
    return () => { live = false; };
  }, [open, effectiveLocationId, optionsTry]);

  useEffect(() => {
    if (!open || initialSingleEmployee || (initialEmployeeIds && initialEmployeeIds.length > 0)) return;
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams();
      if (filterLocId) qs.set('locationId', filterLocId);
      if (filterDeptId) qs.set('departmentId', filterDeptId);
      if (filterFloorId) qs.set('floorId', filterFloorId);
      if (filterSectionId) qs.set('sectionId', filterSectionId);
      if (filterStatus && filterStatus !== 'all') qs.set('status', filterStatus);
      if (filterSearch.trim()) qs.set('search', filterSearch.trim());
      setLoadingMatched(true);
      api
        .get<{ employees: { id: number; employeeCode: string; fullName: string; locationCode: string | null; departmentName: string | null; designationTitle: string | null }[] }>(`/store-org/employees?${qs.toString()}`)
        .then((res) => setMatchedList(res.employees.slice(0, 100)))
        .catch(() => setMatchedList([]))
        .finally(() => setLoadingMatched(false));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [open, initialSingleEmployee, initialEmployeeIds, filterLocId, filterDeptId, filterFloorId, filterSectionId, filterStatus, filterSearch]);

  // A head is set for the chosen department, or for the one the list is filtered by.
  const headDepartment = chosenId(targetDeptId) ?? (filterDeptId ? Number(filterDeptId) : null);
  const headChange = Boolean(headDepartment && targetDeptHeadId);
  const hasChange = Boolean(targetLocation || targetDeptId || targetFloorId || targetSectionId || targetDesigId || chosenId(targetRoleId) || targetManagerId || headChange || targetStatus);

  const buildPayload = () => {
    const match: Record<string, unknown> = {};
    if (initialSingleEmployee) {
      if (singleScopeMode === 'single') {
        match.employeeIds = [initialSingleEmployee.id];
      } else {
        if (initialSingleEmployee.locationId) match.locationId = initialSingleEmployee.locationId;
        if (initialSingleEmployee.designationId) match.designationId = initialSingleEmployee.designationId;
        else if (initialSingleEmployee.roleId) match.roleId = initialSingleEmployee.roleId;
        else if (initialSingleEmployee.departmentId) match.departmentId = initialSingleEmployee.departmentId;
        match.status = 'active';
      }
    } else if (initialEmployeeIds && initialEmployeeIds.length > 0) {
      match.employeeIds = initialEmployeeIds;
      if (filterLocId) match.locationId = Number(filterLocId);
    } else if (pickedEmpIds.length > 0) {
      match.employeeIds = pickedEmpIds;
      if (filterLocId) match.locationId = Number(filterLocId);
    } else {
      if (filterLocId) match.locationId = Number(filterLocId);
      if (filterDeptId) match.departmentId = Number(filterDeptId);
      if (filterFloorId) match.floorId = Number(filterFloorId);
      if (filterSectionId) match.sectionId = Number(filterSectionId);
      if (filterDesigId) match.designationId = Number(filterDesigId);
      if (filterRoleId) match.roleId = Number(filterRoleId);
      if (filterStatus && filterStatus !== 'all') match.status = filterStatus;
      if (filterSearch.trim()) match.search = filterSearch.trim();
    }

    const target: Record<string, unknown> = {};
    const put = (field: string, value: string) => { if (value) target[field] = chosenId(value); };
    if (targetLocation) target.locationId = targetLocation;
    put('departmentId', targetDeptId);
    put('floorId', targetFloorId);
    put('sectionId', targetSectionId);
    put('designationId', targetDesigId);
    if (chosenId(targetRoleId)) target.roleId = chosenId(targetRoleId);
    put('managerId', targetManagerId);
    if (headDepartment) put('departmentHeadId', targetDeptHeadId);
    if (targetStatus) target.status = targetStatus;

    const operationType =
      initialSingleEmployee && singleScopeMode === 'single' ? 'single' : 'bulk';

    return {
      match,
      target,
      operationType,
      reason: reason.trim() || undefined,
    };
  };

  const handlePreview = async () => {
    setPreviewLoading(true);
    try {
      const res = await api.post<PreviewResponse>('/store-org/assignments/preview', buildPayload());
      setPreview(res);
      setStep('preview');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleConfirm = async () => {
    setExecuting(true);
    try {
      const res = await api.post<{ bulkBatchId: string | null; updatedCount: number; skippedCount: number }>(
        '/store-org/assignments/execute',
        buildPayload(),
      );
      setExecuteResult(res);
      setStep('done');
      window.dispatchEvent(new CustomEvent('org:synced'));
      toast.success(
        `Updated ${res.updatedCount} employee(s)${res.skippedCount ? ` (${res.skippedCount} unchanged)` : ''}.`,
      );
      onSuccess();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExecuting(false);
    }
  };

  const opts = scopedOptions;
  const emp = initialSingleEmployee && singleScopeMode === 'single' ? initialSingleEmployee : null;
  const currentSection = emp?.sectionId ? opts?.sections.find((x) => x.id === emp.sectionId) : undefined;
  /** A person cannot stay in a section of another floor or department. */
  const leaveSectionIf = (wrong: boolean) => { if (wrong && !targetSectionId) setTargetSectionId(CLEAR); };

  const chooseStore = (value: string) => {
    const moving = Boolean(value) && Number(value) !== initialSingleEmployee?.locationId;
    setTargetLocId(moving ? value : '');
    // Floors, sections and departments belong to one store.
    for (const set of [setTargetDeptId, setTargetFloorId, setTargetSectionId]) set(moving ? CLEAR : '');
    setTargetDeptHeadId('');
  };
  const chooseFloor = (value: string) => {
    setTargetFloorId(value);
    const floor = chosenId(value);
    const picked = opts?.sections.find((x) => String(x.id) === targetSectionId);
    if (picked?.floorId && floor && picked.floorId !== floor) setTargetSectionId(emp || targetLocation ? CLEAR : '');
    leaveSectionIf(Boolean(floor && currentSection?.floorId && currentSection.floorId !== floor));
  };
  const chooseDepartment = (value: string) => {
    setTargetDeptId(value);
    const dept = chosenId(value);
    const picked = opts?.sections.find((x) => String(x.id) === targetSectionId);
    if (picked?.departmentId && dept && picked.departmentId !== dept) setTargetSectionId(emp || targetLocation ? CLEAR : '');
    leaveSectionIf(Boolean(dept && currentSection?.departmentId && currentSection.departmentId !== dept));
  };
  /** A section brings its own floor and department with it. */
  const chooseSection = (value: string) => {
    setTargetSectionId(value);
    const picked = opts?.sections.find((x) => String(x.id) === value);
    if (picked?.floorId) setTargetFloorId(String(picked.floorId));
    if (picked?.departmentId) setTargetDeptId(String(picked.departmentId));
  };

  const sectionGroups = useMemo(() => {
    if (!opts) return [];
    const floorId = chosenId(targetFloorId);
    const groups = opts.floors.map((f) => ({ id: f.id, name: f.name, sections: opts.sections.filter((x) => x.floorId === f.id) }));
    const known = new Set(opts.floors.map((f) => f.id));
    groups.push({ id: 0, name: 'No floor', sections: opts.sections.filter((x) => !x.floorId || !known.has(x.floorId)) });
    // The chosen floor first; the others stay in the list.
    return groups.filter((g) => g.sections.length > 0).sort((a, b) => Number(b.id === floorId) - Number(a.id === floorId));
  }, [opts, targetFloorId]);

  /** One list: "No change" first, then "Remove", then every choice of the store. */
  const pick = (label: string, value: string, onChange: (v: string) => void, choices: ReactNode, count: number | null,
    { now, clear, hint, disabled }: { now?: string | null; clear?: string; hint?: string; disabled?: boolean } = {}) => (
    <label className={`block rounded-lg border p-2.5 ${value ? 'border-brand-500 bg-brand-50/50' : 'border-ink-200'}`}>
      <span className="mb-1.5 flex items-center justify-between gap-2 text-xs font-semibold text-ink-800">
        {label}
        {value ? <span className="font-medium text-brand-700">Will change</span> : count !== null && <span className="font-normal text-ink-500">{count} to choose from</span>}
      </span>
      <select className="input w-full max-sm:min-h-11" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{emp && now !== undefined ? `No change (now: ${now || 'none'})` : 'No change'}</option>
        {clear && <option value={CLEAR}>{clear}</option>}
        {choices}
      </select>
      {hint && <span className="mt-1 block text-xs text-ink-600">{hint}</span>}
    </label>
  );
  const nameOf = (list: { id: number; name: string }[] | undefined, id?: number | null) => list?.find((x) => x.id === id)?.name ?? null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        title ??
        (initialSingleEmployee
          ? `Assign Employee — ${initialSingleEmployee.fullName} (${initialSingleEmployee.employeeCode})`
          : initialEmployeeIds?.length
            ? `Bulk Assign ${initialEmployeeIds.length} Selected Employee(s)`
            : 'Bulk Employee Assignment')
      }
      size="xl"
    >
      {step === 'configure' ? (
        <div className="space-y-4">
          {/* Scope Banner */}
          {initialSingleEmployee ? (
            <div className="rounded-xl border border-brand-200 bg-brand-50/60 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-ink-900">
                    {initialSingleEmployee.fullName} ({initialSingleEmployee.employeeCode})
                  </p>
                  <p className="text-xs text-ink-600">
                    Stored Location:{' '}
                    <strong>
                      {initialSingleEmployee.locationCode
                        ? `${initialSingleEmployee.locationCode} – ${initialSingleEmployee.locationName}`
                        : initialSingleEmployee.locationName ?? 'Unassigned'}
                    </strong>
                    {' · '}Current Dept: <strong>{initialSingleEmployee.departmentName ?? 'Unassigned'}</strong>
                    {' · '}Designation: <strong>{initialSingleEmployee.designationTitle ?? 'Unassigned'}</strong>
                  </p>
                </div>
                {scopedOptions && (
                  <Badge tone="brand">
                    Scoped to {scopedOptions.location.code} – {scopedOptions.location.name}
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <label
                  className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    singleScopeMode === 'single'
                      ? 'border-brand-600 bg-white text-brand-700 shadow-2xs'
                      : 'border-ink-200 bg-white/70 text-ink-600'
                  }`}
                >
                  <input
                    type="radio"
                    name="singleScopeMode"
                    checked={singleScopeMode === 'single'}
                    onChange={() => setSingleScopeMode('single')}
                  />
                  <span>Update Only This Employee</span>
                </label>
                <label
                  className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    singleScopeMode === 'matching'
                      ? 'border-brand-600 bg-white text-brand-700 shadow-2xs'
                      : 'border-ink-200 bg-white/70 text-ink-600'
                  }`}
                >
                  <input
                    type="radio"
                    name="singleScopeMode"
                    checked={singleScopeMode === 'matching'}
                    onChange={() => setSingleScopeMode('matching')}
                  />
                  <span>
                    Apply to All Matching Employees ({initialSingleEmployee.designationTitle ?? initialSingleEmployee.departmentName ?? 'Same Role'} in{' '}
                    {initialSingleEmployee.locationCode ?? 'Store'})
                  </span>
                </label>
              </div>
            </div>
          ) : initialEmployeeIds && initialEmployeeIds.length > 0 ? (
            <div className="rounded-xl border border-brand-200 bg-brand-50/60 p-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-ink-700">
                <strong>{initialEmployeeIds.length}</strong> employee(s) selected for bulk assignment.
                {scopedOptions && (
                  <>
                    {' '}Showing organisational options for{' '}
                    <strong>
                      {scopedOptions.location.code} – {scopedOptions.location.name}
                    </strong>.
                  </>
                )}
              </p>
              <div className="flex items-center gap-2">
                <span className="text-xs text-ink-500">Store Scope:</span>
                <select
                  className="input py-1 text-xs"
                  value={filterLocId}
                  onChange={(e) => setFilterLocId(e.target.value)}
                >
                  <option value="">Auto / All Permitted</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} – {l.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : (
            /* Filter-based selection */
            <div className="rounded-xl border border-ink-200 bg-ink-50/60 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-600">
                  1. Match Employees by Filter or Employee Full Name
                </p>
                {pickedEmpIds.length > 0 && (
                  <button type="button" className="text-[11px] font-semibold text-brand-700 hover:underline" onClick={() => setPickedEmpIds([])}>
                    Clear {pickedEmpIds.length} picked
                  </button>
                )}
              </div>
              <div>
                <label className="block text-[11px] font-medium text-ink-600 mb-1">Employee Full Name or Employee ID</label>
                <input
                  type="search"
                  className="input py-1.5 text-xs w-full"
                  placeholder="Type employee full name or ID (e.g. A H Basamma or S1-0253)…"
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                />
              </div>
              <div className="grid gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="block text-[11px] font-medium text-ink-600 mb-1">Store Location</label>
                  <select
                    className="input py-1.5 text-xs w-full"
                    value={filterLocId}
                    onChange={(e) => {
                      setFilterLocId(e.target.value);
                      setFilterDeptId('');
                      setFilterFloorId('');
                      setFilterSectionId('');
                    }}
                  >
                    <option value="">Select Store…</option>
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.code} – {l.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-ink-600 mb-1">Current Department</label>
                  <select
                    className="input py-1.5 text-xs w-full"
                    value={filterDeptId}
                    onChange={(e) => setFilterDeptId(e.target.value)}
                  >
                    <option value="">All Departments</option>
                    {(scopedOptions?.departments ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-ink-600 mb-1">Role / Designation</label>
                  <select
                    className="input py-1.5 text-xs w-full"
                    value={filterDesigId}
                    onChange={(e) => setFilterDesigId(e.target.value)}
                  >
                    <option value="">All Designations</option>
                    {(scopedOptions?.designations ?? []).map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-ink-600 mb-1">Floor</label>
                  <select
                    className="input py-1.5 text-xs w-full"
                    value={filterFloorId}
                    onChange={(e) => setFilterFloorId(e.target.value)}
                  >
                    <option value="">All Floors</option>
                    {(scopedOptions?.floors ?? []).map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-ink-600 mb-1">Section</label>
                  <select
                    className="input py-1.5 text-xs w-full"
                    value={filterSectionId}
                    onChange={(e) => setFilterSectionId(e.target.value)}
                  >
                    <option value="">All Sections</option>
                    {(scopedOptions?.sections ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-ink-600 mb-1">Status</label>
                  <select
                    className="input py-1.5 text-xs w-full"
                    value={filterStatus}
                    onChange={(e) => setFilterStatus(e.target.value)}
                  >
                    <option value="active">Active Only</option>
                    <option value="inactive">Inactive Only</option>
                    <option value="all">All Statuses</option>
                  </select>
                </div>
              </div>

              {/* Pick Specific Employees by Full Name */}
              <div className="rounded-lg border border-ink-200 bg-white p-2">
                <div className="flex items-center justify-between text-[11px] text-ink-500 mb-1.5">
                  <span>
                    {loadingMatched
                      ? 'Loading matching employees…'
                      : `Matching Employees (${matchedList.length}${matchedList.length === 100 ? '+' : ''}) — check specific names or leave unchecked to update all matched`}
                  </span>
                  {matchedList.length > 0 && (
                    <button
                      type="button"
                      className="font-semibold text-brand-700 hover:underline"
                      onClick={() => {
                        const allPicked = matchedList.every((m) => pickedEmpIds.includes(m.id));
                        setPickedEmpIds(allPicked ? [] : matchedList.map((m) => m.id));
                      }}
                    >
                      {matchedList.every((m) => pickedEmpIds.includes(m.id)) ? 'Uncheck All' : 'Select All Shown'}
                    </button>
                  )}
                </div>
                <div className="max-h-32 overflow-y-auto divide-y divide-ink-100 text-xs">
                  {matchedList.map((emp) => (
                    <label key={emp.id} className="flex items-center justify-between gap-2 py-1 px-1 hover:bg-ink-50 cursor-pointer">
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={pickedEmpIds.includes(emp.id)}
                          onChange={() =>
                            setPickedEmpIds((prev) =>
                              prev.includes(emp.id) ? prev.filter((x) => x !== emp.id) : [...prev, emp.id],
                            )
                          }
                        />
                        <span className="font-medium text-ink-900 truncate">{emp.fullName}</span>
                        <span className="font-mono text-[11px] text-ink-500">{emp.employeeCode}</span>
                      </span>
                      <span className="text-[11px] text-ink-500 shrink-0">
                        {emp.locationCode ?? '—'} · {emp.departmentName ?? 'Unassigned'}
                      </span>
                    </label>
                  ))}
                  {!loadingMatched && matchedList.length === 0 && (
                    <p className="py-2 text-center text-[11px] text-ink-400">No employees match the current filter.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Target Fields */}
          <div className="space-y-2.5">
            <p className="text-sm text-ink-700">
              Choose the new place in any list below. Lists left on <strong>No change</strong> stay as they are.
              {opts && <> Showing {opts.location.code} – {opts.location.name}.</>}
            </p>
            {optionsError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                The lists could not be loaded. {optionsError}
                <button type="button" className="btn-secondary btn-sm" onClick={() => setOptionsTry((n) => n + 1)}>Try again</button>
              </div>
            )}
            {pickedStores.length > 1 && !targetLocation && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">The chosen employees are in different stores. Select employees of one store to give them a floor, section or department.</p>
            )}
            {!opts && !optionsError && <p className="text-sm text-ink-500">Loading the lists…</p>}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {pick('Floor', targetFloorId, chooseFloor, opts?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>), opts ? opts.floors.length : null,
                { now: nameOf(opts?.floors, emp?.floorId), clear: 'Remove from floor', hint: opts?.floors.length === 0 ? 'This store has no floors yet. Add them in the Floors tab.' : undefined })}
              {pick('Section', targetSectionId, chooseSection, sectionGroups.map((g) => (
                <optgroup key={g.id} label={g.name}>{g.sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
              )), opts ? opts.sections.length : null,
                { now: currentSection?.name ?? null, clear: 'Remove from section', hint: opts?.sections.length === 0 ? 'This store has no sections yet. Add them in the Sections tab.' : chosenId(targetSectionId) ? 'Its floor and department are filled in for you.' : undefined })}
              {pick('Department', targetDeptId, chooseDepartment, opts?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}{d.locationId ? '' : ' (all stores)'}</option>), opts ? opts.departments.length : null,
                { now: emp?.departmentName ?? null, clear: 'Remove from department' })}
              {pick('Designation', targetDesigId, setTargetDesigId, opts?.designations.map((g) => <option key={g.id} value={g.id}>{g.title}</option>), opts ? opts.designations.length : null,
                { now: emp?.designationTitle ?? null, clear: 'Remove designation' })}
              {pick('Reports to', targetManagerId, setTargetManagerId, opts?.managers.filter((m) => m.id !== emp?.id).map((m) => <option key={m.id} value={m.id}>{m.fullName} ({m.employeeCode})</option>), null,
                { now: allManagers.find((m) => m.id === emp?.managerId)?.fullName ?? null, clear: 'No manager' })}
              {pick('Role in the app', targetRoleId, setTargetRoleId, opts?.roles.filter((x) => x.level < 100).map((x) => <option key={x.id} value={x.id}>{x.name}</option>), null,
                { now: nameOf(opts?.roles, emp?.roleId) })}
              {pick('Store', targetLocId, chooseStore, locations.filter((l) => l.id !== emp?.locationId).map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>), null,
                { now: emp?.locationName ?? null, disabled: !canCrossLocation, hint: canCrossLocation ? undefined : 'Only an administrator can move people to another store.' })}
              {pick('Status', targetStatus, (v) => setTargetStatus(v as typeof targetStatus), <><option value="active">Active</option><option value="inactive">Inactive</option></>, null,
                { now: emp?.status ? emp.status[0].toUpperCase() + emp.status.slice(1) : null })}
              {headDepartment && pick(`Head of ${nameOf(opts?.departments, headDepartment) ?? 'the department'}`, targetDeptHeadId, setTargetDeptHeadId, opts?.managers.map((m) => <option key={m.id} value={m.id}>{m.fullName} ({m.employeeCode})</option>), null,
                { clear: 'No head' })}
            </div>

            <div>
              <label className="block text-[11px] font-medium text-ink-600 mb-1">Note (optional)</label>
              <input
                type="text"
                className="input py-1.5 text-xs w-full"
                placeholder="e.g. Shift Biller team in SHI to 1F – SAREES"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-ink-100">
            <button type="button" className="btn-secondary btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary btn-sm inline-flex items-center gap-1.5"
              disabled={previewLoading || !hasChange}
              onClick={() => void handlePreview()}
            >
              <Icon name="search" size={14} />
              <span>{previewLoading ? 'Loading Preview…' : 'Preview Changes'}</span>
            </button>
          </div>
        </div>
      ) : step === 'preview' && preview ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <StatCard label="Matched Employees" value={preview.totalMatched} />
            <StatCard label="Ready to Update" value={preview.validCount - preview.unchangedCount} tone="success" />
            <StatCard label="Unchanged (Skipped)" value={preview.unchangedCount} />
            <StatCard label="Validation Errors" value={preview.invalidCount} tone="danger" />
          </div>

          <div className="max-h-80 overflow-y-auto rounded-xl border border-ink-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-ink-50 text-ink-600 sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-semibold">Employee</th>
                  <th className="px-3 py-2 font-semibold">Location</th>
                  <th className="px-3 py-2 font-semibold">Department (Before → After)</th>
                  <th className="px-3 py-2 font-semibold">Designation, floor and section</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {preview.items.map((item) => (
                  <tr key={item.id} className={item.valid ? '' : 'bg-rose-50/70'}>
                    <td className="px-3 py-2">
                      <p className="font-semibold text-ink-900">{item.fullName}</p>
                      <p className="text-[11px] text-ink-500">{item.employeeCode}</p>
                    </td>
                    <td className="px-3 py-2">
                      <span>{item.before.locationCode ?? item.before.locationName ?? '—'}</span>
                      {item.changedFields.includes('location') && (
                        <span className="text-brand-700 font-semibold"> → {item.after.locationCode ?? item.after.locationName}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className="text-ink-500">{item.before.departmentName ?? 'Unassigned'}</span>
                      {item.changedFields.includes('department') && (
                        <span className="text-brand-700 font-semibold"> → {item.after.departmentName ?? 'Unassigned'}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div>
                        <span>{item.before.designationTitle ?? '—'}</span>
                        {item.changedFields.includes('designation') && (
                          <span className="text-brand-700 font-semibold"> → {item.after.designationTitle ?? '—'}</span>
                        )}
                      </div>
                      {(item.changedFields.includes('floor') || item.changedFields.includes('section')) && (
                        <div className="text-[11px] text-brand-700">
                          {item.after.floorName ?? '—'} / {item.after.sectionName ?? '—'}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {!item.valid ? (
                        <span className="text-rose-700 font-medium">{item.error}</span>
                      ) : item.changedFields.length === 0 ? (
                        <Badge tone="neutral">No change</Badge>
                      ) : (
                        <Badge tone="success">{item.changedFields.join(', ')}</Badge>
                      )}
                    </td>
                  </tr>
                ))}
                {preview.items.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-ink-500">
                      No employees matched your selection.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {executing && (
            <div className="rounded-lg border border-brand-200 bg-brand-50 p-3 text-xs text-brand-800 flex items-center gap-2">
              <span className="inline-block h-3 w-3 rounded-full bg-brand-600 animate-pulse" />
              <span>Saving…</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-ink-100">
            <button type="button" className="btn-secondary btn-sm" disabled={executing} onClick={() => setStep('configure')}>
              Back to Edit
            </button>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={executing} onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={
                  executing ||
                  preview.invalidCount > 0 ||
                  (!headChange && (preview.totalMatched === 0 || preview.validCount - preview.unchangedCount === 0))
                }
                onClick={() => void handleConfirm()}
              >
                {executing
                  ? 'Applying Changes…'
                  : initialSingleEmployee && singleScopeMode === 'single' ? 'Save changes' : `Save for ${preview.validCount - preview.unchangedCount} employees`}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4 py-2">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-1">
            <p className="text-sm font-bold text-emerald-900">Assignment Completed Successfully</p>
            <p className="text-xs text-emerald-800">
              Updated <strong>{executeResult?.updatedCount ?? 0}</strong> employee record(s)
              {executeResult?.skippedCount ? `, skipped ${executeResult.skippedCount} unchanged` : ''}.
              {executeResult?.bulkBatchId ? ` Reference ID: ${executeResult.bulkBatchId}` : ''}
            </p>
          </div>
          <div className="flex justify-end">
            <button type="button" className="btn-primary btn-sm" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
