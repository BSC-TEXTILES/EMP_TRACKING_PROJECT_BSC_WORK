import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog, Field, Modal } from '../../components/ui';
import { announceStructureChange } from './useMasterData';
import type { DepartmentRow, DesignationRow, EditorRequest, FloorRow, LocationRow, MasterData, SectionRow } from './types';

type Values = Record<string, string>;

interface FieldDef {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'select' | 'textarea' | 'checkboxes';
  required?: boolean;
  options?: { value: string; label: string }[];
  /** Label of the empty option for optional selects. */
  emptyOption?: string;
  hint?: string;
  placeholder?: string;
  maxLength?: number;
  uppercase?: boolean;
  disabled?: boolean;
  validate?: (value: string, all: Values) => string | null;
}

const EMPLOYMENT_CATEGORIES = [
  { value: 'staff', label: 'Staff' },
  { value: 'management', label: 'Management' },
  { value: 'leadership', label: 'Leadership' },
  { value: 'professional', label: 'Professional' },
  { value: 'contract', label: 'Contract' },
  { value: 'intern', label: 'Intern' },
];

const lengthRule = (label: string, min: number, max: number) => (v: string) =>
  v.trim().length < min ? `${label} needs at least ${min} characters.` : v.trim().length > max ? `${label} can be at most ${max} characters.` : null;

/** Short code from a name: "Kids Wear" -> "KW", "Sarees" -> "SAR". */
function abbreviate(name: string): string {
  const words = name.trim().toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  if (words.length === 1) return words[0].slice(0, 3);
  return words.map((w) => w[0]).join('').slice(0, 4);
}

function initialValues(request: EditorRequest): Values {
  const preset = request.preset ?? {};
  switch (request.kind) {
    case 'location': {
      const r = request.record as LocationRow | undefined;
      return { name: r?.name ?? '', code: r?.code ?? '', city: r?.city ?? '', state: r?.state ?? '', address: r?.address ?? '' };
    }
    case 'floor': {
      const r = request.record as FloorRow | undefined;
      return {
        locationId: String(r?.locationId ?? preset.locationId ?? ''),
        name: r?.name ?? '',
        code: r?.code ?? '',
        sortOrder: String(r?.sortOrder ?? 1),
      };
    }
    case 'section': {
      const r = request.record as SectionRow | undefined;
      return {
        locationId: String(r?.locationId ?? preset.locationId ?? ''),
        floorId: String(r?.floorId ?? preset.floorId ?? ''),
        departmentId: String(r?.departmentId ?? ''),
        name: r?.name ?? '',
        code: r?.code ?? '',
        isMain: r?.isMain ? 'yes' : '',
      };
    }
    case 'department': {
      const r = request.record as DepartmentRow | undefined;
      return {
        name: r?.name ?? '',
        code: r?.code ?? '',
        locationId: String(r?.locationId ?? preset.locationId ?? ''),
        floorId: String(r?.floorId ?? ''),
        description: r?.description ?? '',
      };
    }
    case 'designation': {
      const r = request.record as DesignationRow | undefined;
      return {
        title: r?.title ?? '',
        code: r?.code ?? '',
        departmentId: String(r?.departmentId ?? ''),
        level: String(r?.level ?? 1),
        employmentCategory: r?.employmentCategory ?? 'staff',
        locationIds: (r?.locationIds ?? []).join(','),
        description: r?.description ?? '',
      };
    }
  }
}

function buildFields(request: EditorRequest, values: Values, data: MasterData): FieldDef[] {
  const editing = Boolean(request.record);
  const activeLocations = data.locations.filter((l) => l.isActive || String(l.id) === values.locationId);
  const locationOptions = activeLocations.map((l) => ({ value: String(l.id), label: `${l.code} – ${l.name}` }));
  const floorsFor = (locationId: string) =>
    data.floors
      .filter((f) => (f.locationId === null || String(f.locationId) === locationId) && (f.isActive || String(f.id) === values.floorId))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((f) => ({ value: String(f.id), label: `${f.name} (${f.code})` }));

  switch (request.kind) {
    case 'location':
      return [
        { name: 'name', label: 'Location name', required: true, placeholder: 'e.g. Belagavi', maxLength: 120, validate: lengthRule('Location name', 2, 120) },
        {
          name: 'code',
          label: 'Location code',
          required: true,
          uppercase: true,
          maxLength: 12,
          placeholder: 'e.g. BEL',
          hint: '2–12 letters or digits. Shown beside the name everywhere, e.g. BEL – Belagavi.',
          validate: (v) => (/^[A-Z0-9]{2,12}$/.test(v.trim().toUpperCase()) ? null : 'Use 2–12 letters or digits with no spaces, e.g. BEL.'),
        },
        { name: 'city', label: 'City', placeholder: 'e.g. Belagavi', maxLength: 80 },
        { name: 'state', label: 'State', placeholder: 'e.g. Karnataka', maxLength: 80 },
        { name: 'address', label: 'Address', type: 'textarea', maxLength: 255, placeholder: 'Street, area and PIN code' },
      ];
    case 'floor':
      return [
        {
          name: 'locationId',
          label: 'Location',
          type: 'select',
          required: true,
          options: locationOptions,
          emptyOption: 'Select a location',
          hint: editing ? ((request.record as { locationId?: number | null } | undefined)?.locationId ? 'It can move to another store when no people, sections or departments of this store are left on it.' : 'This floor is shared by all stores now. Choose the store it belongs to. Other stores that use it keep an own floor with the same name.') : undefined,
          validate: (v) => (v ? null : 'Choose the location this floor belongs to.'),
        },
        { name: 'name', label: 'Floor name', required: true, placeholder: 'e.g. Ground Floor', maxLength: 120, validate: lengthRule('Floor name', 2, 120) },
        {
          name: 'code',
          label: 'Floor code',
          required: true,
          uppercase: true,
          maxLength: 24,
          placeholder: 'e.g. GF',
          hint: 'Unique within this location.',
          validate: lengthRule('Floor code', 1, 24),
        },
        {
          name: 'sortOrder',
          label: 'Display order',
          type: 'number',
          hint: 'Lower numbers are listed first (Ground Floor = 0 or 1).',
          validate: (v) => (v === '' || (/^\d+$/.test(v) && Number(v) <= 999) ? null : 'Enter a whole number from 0 to 999.'),
        },
      ];
    case 'section': {
      const departments = data.departments
        .filter((d) => (d.isActive || String(d.id) === values.departmentId) && (d.locationId === null || String(d.locationId) === values.locationId))
        .map((d) => ({ value: String(d.id), label: `${d.name} (${d.code})` }));
      return [
        {
          name: 'locationId',
          label: 'Location',
          type: 'select',
          required: true,
          options: locationOptions,
          emptyOption: 'Select a location',
          disabled: editing,
          validate: (v) => (v ? null : 'Choose the location first.'),
        },
        {
          name: 'floorId',
          label: 'Floor',
          type: 'select',
          required: true,
          options: values.locationId ? floorsFor(values.locationId) : [],
          emptyOption: values.locationId ? 'Select a floor' : 'Choose a location first',
          disabled: !values.locationId,
          hint: values.locationId && floorsFor(values.locationId).length === 0 ? 'This location has no active floors yet. Add a floor first.' : undefined,
          validate: (v) => (v ? null : 'Choose the floor this section is on.'),
        },
        { name: 'name', label: 'Section name', required: true, placeholder: 'e.g. Sarees', maxLength: 120, validate: lengthRule('Section name', 2, 120) },
        {
          name: 'code',
          label: 'Section code',
          required: true,
          uppercase: true,
          maxLength: 24,
          placeholder: 'e.g. BEL-SAR',
          hint: 'Unique across all stores, so it starts with the location code.',
          validate: lengthRule('Section code', 1, 24),
        },
        { name: 'departmentId', label: 'Department', type: 'select', options: departments, emptyOption: 'No department' },
        { name: 'isMain', label: 'Main section', type: 'select', options: [{ value: 'yes', label: 'Yes' }], emptyOption: 'No', hint: 'Department heads find main sections in their list. While none is chosen on a floor, they see all of them.' },
      ];
    }
    case 'department':
      return [
        { name: 'name', label: 'Department name', required: true, placeholder: 'e.g. Sarees', maxLength: 120, validate: lengthRule('Department name', 2, 120) },
        {
          name: 'code',
          label: 'Department code',
          required: true,
          uppercase: true,
          maxLength: 24,
          placeholder: 'e.g. BEL-SAREES',
          hint: 'Unique across the organisation.',
          validate: lengthRule('Department code', 2, 24),
        },
        { name: 'locationId', label: 'Location', type: 'select', options: locationOptions, emptyOption: 'All locations (shared)' },
        {
          name: 'floorId',
          label: 'Floor',
          type: 'select',
          options: values.locationId ? floorsFor(values.locationId) : [],
          emptyOption: values.locationId ? 'Any floor' : 'Choose a location to pick a floor',
          disabled: !values.locationId,
        },
        { name: 'description', label: 'Description', type: 'textarea', maxLength: 255 },
      ];
    case 'designation': {
      const departments = data.departments
        .filter((d) => d.isActive || String(d.id) === values.departmentId)
        .map((d) => ({ value: String(d.id), label: d.locationCode ? `${d.name} (${d.locationCode})` : d.name }));
      return [
        { name: 'title', label: 'Designation title', required: true, placeholder: 'e.g. Floor Supervisor', maxLength: 120, validate: lengthRule('Title', 2, 120) },
        {
          name: 'code',
          label: 'Designation code',
          uppercase: true,
          maxLength: 32,
          placeholder: 'e.g. SAR-FLOOR-SUP',
          hint: editing ? undefined : 'Leave blank to generate one from the department and title.',
          validate: (v) => (!v || /^[A-Z0-9][A-Z0-9-]{1,31}$/.test(v.trim().toUpperCase()) ? null : 'Use 2–32 letters, digits or hyphens, e.g. SAR-FLOOR-SUP.'),
        },
        { name: 'departmentId', label: 'Department', type: 'select', options: departments, emptyOption: 'Any department' },
        {
          name: 'level',
          label: 'Level',
          type: 'number',
          required: true,
          hint: '1 is entry level; higher numbers are more senior (up to 20).',
          validate: (v) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 20 ? null : 'Enter a whole number from 1 to 20.'),
        },
        { name: 'employmentCategory', label: 'Category', type: 'select', required: true, options: EMPLOYMENT_CATEGORIES },
        {
          name: 'locationIds',
          label: 'Used in locations',
          type: 'checkboxes',
          options: data.locations.filter((l) => l.isActive).map((l) => ({ value: String(l.id), label: `${l.code} – ${l.name}` })),
          hint: 'Leave all unticked to use it in every location.',
        },
        { name: 'description', label: 'Description', type: 'textarea', maxLength: 255 },
      ];
    }
  }
}

const nullable = (v: string) => (v.trim() === '' ? null : v.trim());
const idOrNull = (v: string) => (v ? Number(v) : null);

async function save(request: EditorRequest, values: Values, initial: Values): Promise<void> {
  const id = request.record?.id;
  switch (request.kind) {
    case 'location': {
      const base = { name: values.name.trim(), code: values.code.trim().toUpperCase() };
      if (id) {
        await api.patch(`/employees/locations/${id}`, { ...base, city: nullable(values.city), state: nullable(values.state), address: nullable(values.address) });
      } else {
        await api.post('/employees/locations', {
          ...base,
          ...(values.city.trim() ? { city: values.city.trim() } : {}),
          ...(values.state.trim() ? { state: values.state.trim() } : {}),
          ...(values.address.trim() ? { address: values.address.trim() } : {}),
        });
      }
      return;
    }
    case 'floor': {
      const body = { name: values.name.trim(), code: values.code.trim().toUpperCase(), sortOrder: Number(values.sortOrder || 1) };
      if (id) await api.patch(`/store-org/floors/${id}`, { ...body, ...(values.locationId !== initial.locationId ? { locationId: Number(values.locationId) } : {}) });
      else await api.post('/store-org/floors', { ...body, locationId: Number(values.locationId) });
      return;
    }
    case 'section': {
      const body = {
        floorId: Number(values.floorId),
        departmentId: idOrNull(values.departmentId),
        name: values.name.trim(),
        code: values.code.trim().toUpperCase(),
        isMain: values.isMain === 'yes',
      };
      if (id) await api.patch(`/store-org/sections/${id}`, body);
      else await api.post('/store-org/sections', { ...body, locationId: Number(values.locationId) });
      return;
    }
    case 'department': {
      const body = {
        name: values.name.trim(),
        code: values.code.trim().toUpperCase(),
        locationId: idOrNull(values.locationId),
        floorId: idOrNull(values.floorId),
        description: nullable(values.description),
      };
      if (id) await api.patch(`/store-org/departments/${id}`, body);
      else await api.post('/store-org/departments', body);
      return;
    }
    case 'designation': {
      const full: Record<string, unknown> = {
        title: values.title.trim(),
        departmentId: idOrNull(values.departmentId),
        level: Number(values.level),
        employmentCategory: values.employmentCategory,
        description: nullable(values.description),
        locationIds: values.locationIds ? values.locationIds.split(',').map(Number) : [],
      };
      if (values.code.trim()) full.code = values.code.trim().toUpperCase();
      if (id) {
        // Only changed fields are sent, so older records outside today's rules still save.
        const fieldOf: Record<string, string> = { title: 'title', departmentId: 'departmentId', level: 'level', employmentCategory: 'employmentCategory', description: 'description', locationIds: 'locationIds', code: 'code' };
        const body = Object.fromEntries(Object.entries(full).filter(([key]) => values[fieldOf[key]] !== initial[fieldOf[key]]));
        if (Object.keys(body).length > 0) await api.patch(`/employees/designations/${id}`, body);
      } else {
        await api.post('/employees/designations', full);
      }
    }
  }
}

const TITLES: Record<EditorRequest['kind'], [string, string]> = {
  location: ['Add location', 'Edit location'],
  floor: ['Add floor', 'Edit floor'],
  section: ['Add section', 'Edit section'],
  department: ['Add department', 'Edit department'],
  designation: ['Add designation', 'Edit designation'],
};

export function RecordEditor({ request, data, onClose, onSaved }: { request: EditorRequest; data: MasterData; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const initial = useMemo(() => initialValues(request), [request]);
  const [values, setValues] = useState<Values>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState('');
  const [busy, setBusy] = useState(false);
  const [codeTouched, setCodeTouched] = useState(Boolean(request.record));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const editing = Boolean(request.record);

  const fields = buildFields(request, values, data);
  const dirty = Object.keys(values).some((k) => values[k] !== initial[k]);

  // A parent change can invalidate a dependent choice (e.g. floor after location).
  useEffect(() => {
    const stale = fields.filter((f) => f.type === 'select' && values[f.name] && f.options && !f.options.some((o) => o.value === values[f.name]));
    if (stale.length) setValues((prev) => ({ ...prev, ...Object.fromEntries(stale.map((f) => [f.name, ''])) }));
  }, [fields, values]);

  // New sections get a code suggestion (BEL-SAR) until the user types their own.
  useEffect(() => {
    if (request.kind !== 'section' || codeTouched) return;
    const loc = data.locations.find((l) => String(l.id) === values.locationId);
    const abbr = abbreviate(values.name);
    const suggestion = loc && abbr ? `${loc.code}-${abbr}` : '';
    if (suggestion !== values.code) setValues((prev) => ({ ...prev, code: suggestion }));
  }, [request.kind, codeTouched, data.locations, values.locationId, values.name, values.code]);

  const validateField = (field: FieldDef, all: Values): string | null => {
    const value = all[field.name] ?? '';
    if (field.required && !value.trim()) return `${field.label} is required.`;
    if (!value.trim() && !field.required) return null;
    return field.validate ? field.validate(value, all) : null;
  };

  const setValue = (name: string, value: string) => {
    if (name === 'code') setCodeTouched(true);
    setValues((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: '' }));
  };

  const requestClose = () => {
    if (busy) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    for (const field of fields) {
      const message = validateField(field, values);
      if (message) nextErrors[field.name] = message;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      const first = fields.find((f) => nextErrors[f.name]);
      if (first) document.getElementById(`fs-field-${first.name}`)?.focus();
      return;
    }
    setBusy(true);
    setServerError('');
    try {
      await save(request, values, initial);
      const label = request.kind.charAt(0).toUpperCase() + request.kind.slice(1);
      const name = values.name || values.title;
      toast.success(`${label} "${name}" ${editing ? 'updated' : 'created'}.`);
      announceStructureChange();
      onSaved();
    } catch (err) {
      // The form keeps what was typed so the user can correct it.
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const [createTitle, editTitle] = TITLES[request.kind];
  const formId = `fs-form-${request.kind}`;

  return (
    <>
      <Modal
        open
        onClose={requestClose}
        title={editing ? editTitle : createTitle}
        description={editing ? 'Changes apply immediately to every employee record that uses it.' : undefined}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={requestClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" form={formId} className="btn-primary" disabled={busy} aria-busy={busy || undefined}>
              {busy && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden />}
              {busy ? 'Saving…' : editing ? 'Save changes' : createTitle}
            </button>
          </>
        }
      >
        <form id={formId} noValidate onSubmit={submit} className="space-y-4">
          {serverError && (
            <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {serverError}
            </div>
          )}
          {fields.map((field, index) => {
            const id = `fs-field-${field.name}`;
            const value = values[field.name] ?? '';
            const error = errors[field.name];
            const common = {
              id,
              name: field.name,
              disabled: field.disabled || busy,
              'aria-invalid': error ? true : undefined,
              onBlur: () => {
                const message = validateField(field, values);
                setErrors((prev) => ({ ...prev, [field.name]: message ?? '' }));
              },
            };
            if (field.type === 'checkboxes') {
              const selected = new Set(value ? value.split(',') : []);
              return (
                <fieldset key={field.name}>
                  <legend className="label">{field.label}</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(field.options ?? []).map((opt) => (
                      <label key={opt.value} className="flex min-h-[44px] items-center gap-2 rounded-md border border-ink-200 px-3 text-sm sm:min-h-0 sm:py-2">
                        <input
                          type="checkbox"
                          checked={selected.has(opt.value)}
                          disabled={busy}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.target.checked) next.add(opt.value);
                            else next.delete(opt.value);
                            setValue(field.name, [...next].join(','));
                          }}
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                  {field.hint && <p className="mt-1 text-xs text-ink-500">{field.hint}</p>}
                </fieldset>
              );
            }
            return (
              <Field key={field.name} label={field.label} required={field.required} hint={field.hint} error={error || undefined}>
                {field.type === 'select' ? (
                  <select {...common} className="input" value={value} onChange={(e) => setValue(field.name, e.target.value)}>
                    {(!field.required || !value) && <option value="">{field.emptyOption ?? 'Select'}</option>}
                    {(field.options ?? []).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'textarea' ? (
                  <textarea
                    {...common}
                    className="input min-h-[72px]"
                    value={value}
                    maxLength={field.maxLength}
                    placeholder={field.placeholder}
                    onChange={(e) => setValue(field.name, e.target.value)}
                  />
                ) : (
                  <input
                    {...common}
                    className={`input ${field.uppercase ? 'uppercase placeholder:normal-case' : ''}`}
                    type={field.type === 'number' ? 'number' : 'text'}
                    inputMode={field.type === 'number' ? 'numeric' : undefined}
                    min={field.type === 'number' ? 0 : undefined}
                    value={value}
                    maxLength={field.maxLength}
                    placeholder={field.placeholder}
                    autoComplete="off"
                    autoFocus={index === 0 && !field.disabled}
                    onChange={(e) => setValue(field.name, field.uppercase ? e.target.value.toUpperCase() : e.target.value)}
                  />
                )}
              </Field>
            );
          })}
        </form>
      </Modal>
      <ConfirmDialog
        open={confirmDiscard}
        title="Discard your changes?"
        description="What you typed in this form will be lost."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
        onClose={() => setConfirmDiscard(false)}
      />
    </>
  );
}
