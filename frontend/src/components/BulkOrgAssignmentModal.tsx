import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, errorMessage } from '../lib/api';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import AssignPeoplePicker, { EMPTY_FILTER, matching, tickedFor, titleKey, type AssignPerson, type PeopleFilter } from './AssignPeoplePicker';
import { ConfirmDialog, Modal } from './ui';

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
  /** The page already counted these people ("Assign all 12"), so all of them start ticked. */
  everyone?: boolean;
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

const FIELDS: { field: string; label: string; key: string }[] = [
  { field: 'location', label: 'Store', key: 'locationName' },
  { field: 'department', label: 'Department', key: 'departmentName' },
  { field: 'floor', label: 'Floor', key: 'floorName' },
  { field: 'section', label: 'Section', key: 'sectionName' },
  { field: 'designation', label: 'Designation', key: 'designationTitle' },
  { field: 'manager', label: 'Reports to', key: 'managerName' },
  { field: 'role', label: 'Role in the app', key: 'roleName' },
  { field: 'status', label: 'Status', key: 'status' },
];
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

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
  const [staff, setStaff] = useState<AssignPerson[] | null>(null);
  const [staffError, setStaffError] = useState('');
  const [staffTry, setStaffTry] = useState(0);
  const [optionsError, setOptionsError] = useState('');
  const [optionsTry, setOptionsTry] = useState(0);

  // Selection mode
  const [singleScopeMode, setSingleScopeMode] = useState<'single' | 'matching'>('single');
  const [filter, setFilter] = useState<PeopleFilter>(EMPTY_FILTER);
  const [picked, setPicked] = useState<number[]>([]);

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
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [executeResult, setExecuteResult] = useState<{ bulkBatchId: string | null; updatedCount: number; skippedCount: number; undone?: boolean } | null>(null);

  // Reset on open
  useEffect(() => {
    if (!open) return;
    setStep('configure');
    setPreview(null);
    setExecuteResult(null);
    setSingleScopeMode('single');
    setReason('');

    setStaff(null);
    setPicked(initialEmployeeIds?.length ? initialEmployeeIds : []);
    setFilter(EMPTY_FILTER);

    clearTargets();

    api
      .get<{ locations: LocationOption[] }>('/store-org/locations')
      .then((res) => setLocations(res.locations))
      .catch(() => {});
    // Only on opening: the page behind reloads by itself and must not undo half-made choices.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Everyone the user may assign, loaded once. The filters, the counts and the save all use this one list.
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setStaffError('');
    api
      .get<{ employees: AssignPerson[] }>('/store-org/employees')
      .then(({ employees }) => {
        if (!live) return;
        setStaff(employees);
        if (initialSingleEmployee || initialEmployeeIds?.length) return;
        const text = (id?: number) => (id ? String(id) : '');
        const stores = new Set(employees.map((e) => e.locationId));
        const start: PeopleFilter = {
          ...EMPTY_FILTER,
          locationId: text(initialFilter?.locationId) || (stores.size === 1 ? text(employees[0]?.locationId ?? undefined) : ''),
          departmentId: text(initialFilter?.departmentId),
          floorId: text(initialFilter?.floorId),
          sectionId: text(initialFilter?.sectionId),
          roleId: text(initialFilter?.roleId),
          designations: initialFilter?.designationId
            ? [titleKey(employees.find((e) => e.designationId === initialFilter.designationId)?.designationTitle ?? 'Chosen designation')]
            : [],
          status: initialFilter?.status ?? (initialFilter?.everyone ? 'all' : 'active'),
        };
        setFilter(start);
        setPicked(initialFilter?.everyone ? matching(employees, start).map((e) => e.id) : tickedFor(employees, start));
      })
      .catch((err) => { if (live) setStaffError(errorMessage(err)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, staffTry]);

  /** People with the same designation (or role, or department) in the same store as the one opened. */
  const alike = useMemo(() => {
    const one = initialSingleEmployee;
    if (!one || !staff) return [];
    const like = one.designationId ? (p: AssignPerson) => titleKey(p.designationTitle) === titleKey(one.designationTitle ?? null)
      : one.roleId ? (p: AssignPerson) => p.roleId === one.roleId
        : one.departmentId ? (p: AssignPerson) => p.departmentId === one.departmentId : () => false;
    return staff.filter((p) => p.id === one.id || (p.status === 'active' && p.locationId === one.locationId && like(p)));
  }, [initialSingleEmployee, staff]);

  const single = Boolean(initialSingleEmployee) && singleScopeMode === 'single';
  const chosen = initialSingleEmployee && single ? [initialSingleEmployee.id] : picked;
  const fixedList = useMemo(() => {
    if (initialSingleEmployee) return singleScopeMode === 'matching' ? alike : null;
    if (!initialEmployeeIds?.length) return null;
    const ids = new Set(initialEmployeeIds);
    return (staff ?? []).filter((p) => ids.has(p.id));
  }, [initialSingleEmployee, singleScopeMode, alike, initialEmployeeIds, staff]);

  /** The stores of the chosen people, so the lists show that store and not the first one. */
  const pickedStores = useMemo(() => {
    const ids = new Set(picked);
    return [...new Set((staff ?? []).filter((p) => ids.has(p.id) && p.locationId).map((p) => p.locationId!))];
  }, [picked, staff]);

  const targetLocation = chosenId(targetLocId);
  const effectiveLocationId =
    targetLocation ?? initialSingleEmployee?.locationId ?? (Number(filter.locationId) || null) ?? pickedStores[0] ?? locations[0]?.id ?? null;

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

  // A head is set for the chosen department, or for the one the list is filtered by.
  const headDepartment = chosenId(targetDeptId) ?? (Number(filter.departmentId) || null);
  const headChange = Boolean(headDepartment && targetDeptHeadId);
  const hasChange = Boolean(targetLocation || targetDeptId || targetFloorId || targetSectionId || targetDesigId || chosenId(targetRoleId) || targetManagerId || headChange || targetStatus);

  const headOnly = headChange && !(targetLocation || targetDeptId || targetFloorId || targetSectionId || targetDesigId || chosenId(targetRoleId) || targetManagerId || targetStatus);

  const buildPayload = (chosen: number[]) => {
    // Exactly the people on screen, by id. A head alone can also be set for a department without people.
    const match: Record<string, unknown> = chosen.length > 0 ? { employeeIds: chosen } : {};
    if (headChange && !chosenId(targetDeptId)) match.departmentId = headDepartment;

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

    const operationType = single ? 'single' : 'bulk';

    return {
      match,
      target,
      operationType,
      reason: reason.trim() || undefined,
    };
  };

  const handlePreview = async (ids = chosen) => {
    setPreviewLoading(true);
    try {
      const res = await api.post<PreviewResponse>('/store-org/assignments/preview', buildPayload(ids));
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
        buildPayload(chosen),
      );
      setExecuteResult(res);
      setStep('done');
      window.dispatchEvent(new CustomEvent('org:synced'));
      toast.success(
        single || headOnly ? 'Saved.' : `Saved for ${people(res.updatedCount)}.`,
      );
      onSuccess();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExecuting(false);
    }
  };

  /** Continues without the people who cannot be changed. */
  const leaveOut = () => {
    const bad = new Set(preview?.items.filter((i) => !i.valid).map((i) => i.id));
    const rest = picked.filter((id) => !bad.has(id));
    setPicked(rest);
    void handlePreview(rest);
  };

  const undo = async () => {
    setExecuting(true);
    try {
      await api.post('/store-org/assignments/rollback', { bulkBatchId: executeResult?.bulkBatchId, reason: 'Undone from the assignment window' });
      setExecuteResult((r) => r && { ...r, undone: true });
      window.dispatchEvent(new CustomEvent('org:synced'));
      onSuccess();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExecuting(false);
      setConfirmUndo(false);
    }
  };

  const clearTargets = () => {
    for (const reset of [setTargetLocId, setTargetDeptId, setTargetFloorId, setTargetSectionId, setTargetDesigId, setTargetRoleId, setTargetManagerId, setTargetDeptHeadId]) reset('');
    setTargetStatus('');
  };
  /** Another group: the people are loaded again, because the last save changed them. */
  const assignMore = () => {
    clearTargets();
    setStaff(null);
    setPreview(null);
    setExecuteResult(null);
    setStep('configure');
    setStaffTry((n) => n + 1);
  };
  const changeFilter = (next: PeopleFilter) => {
    // Departments, floors and sections of one store do not exist in another.
    if (next.locationId !== filter.locationId && !targetLocation) for (const set of [setTargetDeptId, setTargetFloorId, setTargetSectionId, setTargetManagerId]) set('');
    if (next.departmentId !== filter.departmentId) setTargetDeptHeadId('');
    setFilter(next);
  };

  const opts = scopedOptions;
  const emp = single ? initialSingleEmployee ?? null : null;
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
      <select className="input w-full" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{emp && now !== undefined ? `No change (now: ${now || 'none'})` : 'No change'}</option>
        {clear && <option value={CLEAR}>{clear}</option>}
        {choices}
      </select>
      {hint && <span className="mt-1 block text-xs text-ink-600">{hint}</span>}
    </label>
  );
  const toChange = preview ? preview.validCount - preview.unchangedCount : 0;
  const ready = hasChange && (chosen.length > 0 || headOnly);
  const missing = chosen.length === 0 && !headOnly ? 'Tick at least one person.' : !hasChange ? 'Choose what to change.' : '';
  const footer = step === 'configure' ? (
    <>
      <p className="mr-auto text-sm text-ink-700" aria-live="polite">{missing || (single ? '' : `${people(chosen.length)} chosen`)}</p>
      <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
      <button type="button" className="btn-primary" disabled={previewLoading || !ready} onClick={() => void handlePreview()}>
        {previewLoading ? 'Checking…' : 'Check changes'}
      </button>
    </>
  ) : step === 'preview' && preview ? (
    <>
      <button type="button" className="btn-secondary mr-auto" disabled={executing} onClick={() => setStep('configure')}>Back</button>
      {preview.invalidCount > 0 && !single && preview.validCount > 0 && (
        <button type="button" className="btn-secondary" disabled={previewLoading} onClick={leaveOut}>Leave out {people(preview.invalidCount)}</button>
      )}
      <button
        type="button"
        className="btn-primary"
        disabled={executing || previewLoading || preview.invalidCount > 0 || (!headChange && toChange === 0)}
        onClick={() => void handleConfirm()}
      >
        {executing ? 'Saving…' : single || toChange === 0 ? 'Save changes' : `Save for ${people(toChange)}`}
      </button>
    </>
  ) : (
    <>
      {executeResult?.bulkBatchId && executeResult.updatedCount > 0 && !executeResult.undone && !headChange && (
        <button type="button" className="btn-secondary mr-auto" disabled={executing} onClick={() => setConfirmUndo(true)}>Undo</button>
      )}
      {!initialSingleEmployee && !initialEmployeeIds?.length && <button type="button" className="btn-secondary" onClick={assignMore}>Assign more people</button>}
      <button type="button" className="btn-primary" onClick={onClose}>Done</button>
    </>
  );
  const nameOf = (list: { id: number; name: string }[] | undefined, id?: number | null) => list?.find((x) => x.id === id)?.name ?? null;

  return (
    <>
    <Modal
      open={open}
      onClose={onClose}
      title={
        title ??
        (initialSingleEmployee
          ? `Assign ${initialSingleEmployee.fullName}`
          : initialEmployeeIds?.length
            ? `Assign ${people(initialEmployeeIds.length)}`
            : 'Assign many employees')
      }
      className="touch"
      footer={footer}
      size="xl"
    >
      {step === 'configure' ? (
        <div className="space-y-5">
          <section className="space-y-3">
            {!single && <h3 className="text-sm font-semibold text-ink-900">1. Who</h3>}
            {initialSingleEmployee && (
              <>
                <p className="text-sm text-ink-700">
                  {initialSingleEmployee.employeeCode} · {initialSingleEmployee.designationTitle ?? 'No designation'} · {initialSingleEmployee.departmentName ?? 'No department'} · {initialSingleEmployee.locationName ?? 'No store'}
                </p>
                {alike.length > 1 && (
                  <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Who to change">
                    {([['single', 'Only this person'], ['matching', `All ${alike.length} with ${initialSingleEmployee.designationId ? `designation ${initialSingleEmployee.designationTitle}` : initialSingleEmployee.roleId ? 'the same role' : 'the same department'}`]] as const).map(([mode, text]) => (
                      <label key={mode} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm ${singleScopeMode === mode ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-ink-200 text-ink-700'}`}>
                        <input type="radio" name="singleScopeMode" checked={singleScopeMode === mode} onChange={() => { setSingleScopeMode(mode); setPicked(mode === 'matching' ? alike.map((p) => p.id) : []); }} />
                        {text}
                      </label>
                    ))}
                  </div>
                )}
              </>
            )}
            {!initialSingleEmployee && !initialEmployeeIds?.length && (
              <p className="text-sm text-ink-700">Choose a designation or any other filter. Everyone who matches is ticked. Untick anyone you want to leave out.</p>
            )}
            {!single && (staffError ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                The people could not be loaded. {staffError}
                <button type="button" className="btn-secondary btn-sm" onClick={() => setStaffTry((n) => n + 1)}>Try again</button>
              </div>
            ) : !staff ? <p className="text-sm text-ink-600">Loading people…</p> : (
              <AssignPeoplePicker people={fixedList ?? staff} fixed={fixedList !== null} filter={filter} onFilter={changeFilter} picked={picked} onPicked={setPicked} />
            ))}
          </section>

          {/* Target Fields */}
          <div className="space-y-2.5">
            {!single && <h3 className="text-sm font-semibold text-ink-900">2. What to change</h3>}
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
              {pick('Department', targetDeptId, chooseDepartment, opts?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}{d.locationId ? '' : ' (all stores)'}</option>), opts ? opts.departments.length : null,
                { now: emp?.departmentName ?? null, clear: 'Remove from department' })}
              {pick('Floor', targetFloorId, chooseFloor, opts?.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>), opts ? opts.floors.length : null,
                { now: nameOf(opts?.floors, emp?.floorId), clear: 'Remove from floor', hint: opts?.floors.length === 0 ? 'This store has no floors yet. Add them in the Floors tab.' : undefined })}
              {pick('Section', targetSectionId, chooseSection, sectionGroups.map((g) => (
                <optgroup key={g.id} label={g.name}>{g.sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
              )), opts ? opts.sections.length : null,
                { now: currentSection?.name ?? null, clear: 'Remove from section', hint: opts?.sections.length === 0 ? 'This store has no sections yet. Add them in the Sections tab.' : chosenId(targetSectionId) ? 'Its floor and department are filled in for you.' : undefined })}
              {pick('Designation', targetDesigId, setTargetDesigId, opts?.designations.map((g) => <option key={g.id} value={g.id}>{g.title}</option>), opts ? opts.designations.length : null,
                { now: emp?.designationTitle ?? null, clear: 'Remove designation' })}
              {pick('Reports to', targetManagerId, setTargetManagerId, opts?.managers.filter((m) => m.id !== emp?.id).map((m) => <option key={m.id} value={m.id}>{m.fullName} ({m.employeeCode})</option>), null,
                { now: staff?.find((m) => m.id === emp?.managerId)?.fullName ?? null, clear: 'No manager' })}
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
              <label className="label" htmlFor="assign-note">Note (optional)</label>
              <input
                id="assign-note"
                type="text"
                maxLength={255}
                className="input w-full"
                placeholder="Why this change is made"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          </div>

        </div>
      ) : step === 'preview' && preview ? (
        <div className="space-y-3">
          <p className="text-sm text-ink-800">
            {toChange > 0 && <><strong>{people(toChange)}</strong> will change. </>}
            {preview.unchangedCount > 0 && <>{people(preview.unchangedCount)} already {preview.unchangedCount === 1 ? 'has' : 'have'} these values. </>}
            {headChange && <>The head of {nameOf(opts?.departments, headDepartment) ?? 'the department'} will change. </>}
            Nothing is saved yet.
          </p>
          {preview.invalidCount > 0 && (
            <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {people(preview.invalidCount)} cannot be changed. The reason is next to each name. {single || preview.validCount === 0 ? 'Go back and choose something else.' : 'Go back, or leave them out.'}
            </p>
          )}
          <ul className="max-h-[50vh] divide-y divide-ink-100 overflow-y-auto rounded-lg border border-ink-200">
            {[...preview.items].sort((a, b) => Number(a.valid) - Number(b.valid)).map((item) => (
              <li key={item.id} className={`px-3 py-2 text-sm sm:grid sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-3 ${item.valid ? '' : 'bg-red-50'}`}>
                <p className="font-medium text-ink-900">{item.fullName} <span className="font-mono text-xs font-normal text-ink-500">{item.employeeCode}</span></p>
                <div className="text-ink-700">
                  {!item.valid ? <p className="text-red-700">{item.error}</p>
                    : item.changedFields.length === 0 ? <p className="text-ink-500">No change</p>
                      : FIELDS.filter((f) => item.changedFields.includes(f.field)).map((f) => (
                        <p key={f.field}>{f.label}: {item.before[f.key] ?? 'None'} → <strong className="text-ink-900">{item.after[f.key] ?? 'None'}</strong></p>
                      ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          {executeResult?.undone ? 'Undone. Everyone is back where they were.'
            : single || headOnly ? 'Saved.' : `Saved for ${people(executeResult?.updatedCount ?? 0)}.`}
        </p>
      )}
    </Modal>
    <ConfirmDialog
      open={confirmUndo}
      title="Undo this assignment?"
      description={`${people(executeResult?.updatedCount ?? 0)} will go back to the values they had before.`}
      confirmLabel="Undo"
      busy={executing}
      onClose={() => setConfirmUndo(false)}
      onConfirm={() => void undo()}
    />
    </>
  );
}
