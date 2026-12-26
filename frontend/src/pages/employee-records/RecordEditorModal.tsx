import { useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal } from '../../components/ui';
import { LABEL, type EmployeeRecord, type FieldKey, type Options } from './types';

/**
 * Add Employee, Edit Employee and Complete Details (Unfilled Data) form for the
 * employee fields. Emp ID and Emp Name are required; the fields listed in
 * COMPLETENESS_FIELDS are needed for a Complete record and may be left empty. Missing fields are highlighted.
 */

interface Form {
  employeeCode: string; fullName: string; phone: string; bloodGroup: string; division: string; shift: string;
  joiningDate: string; gender: string; dateOfBirth: string; panNumber: string; uanNumber: string;
  locationId: string; floorId: string; sectionId: string; departmentId: string; designationId: string;
}

const s = (v: number | string | null | undefined) => (v === null || v === undefined ? '' : String(v));

export function RecordEditorModal({
  record,
  options,
  mode,
  onClose,
  onSaved,
}: {
  record: EmployeeRecord | null;
  options: Options;
  mode: 'add' | 'edit' | 'complete';
  onClose: () => void;
  onSaved: (record: EmployeeRecord) => void;
}) {
  const toast = useToast();
  const initial: Form = {
    employeeCode: record?.employeeCode ?? '', fullName: record?.fullName ?? '', phone: record?.phone ?? '',
    bloodGroup: record?.bloodGroup ?? '', division: record?.division ?? '', shift: record?.shift ?? '',
    joiningDate: record?.joiningDate ?? '', gender: record?.gender ?? '', dateOfBirth: record?.dateOfBirth ?? '',
    panNumber: record?.panNumber ?? '', uanNumber: record?.uanNumber ?? '',
    locationId: s(record?.locationId ?? (options.locations.length === 1 ? options.locations[0].id : '')),
    floorId: s(record?.floorId), sectionId: s(record?.sectionId), departmentId: s(record?.departmentId), designationId: s(record?.designationId),
  };
  const [form, setForm] = useState<Form>(initial);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<keyof Form | 'form', string>>>({});

  const loc = form.locationId ? Number(form.locationId) : null;
  const floors = useMemo(() => options.floors.filter((f) => f.locationId === null || f.locationId === loc), [options.floors, loc]);
  const sections = useMemo(
    () => options.sections.filter((x) => (x.locationId === null || x.locationId === loc) && (!form.floorId || x.floorId === null || x.floorId === Number(form.floorId))),
    [options.sections, loc, form.floorId],
  );
  const departments = useMemo(() => options.departments.filter((d) => d.locationId === null || d.locationId === loc), [options.departments, loc]);
  const missing = new Set<FieldKey>(record?.missingFields ?? []);
  const hints = record?.importHints ?? {};

  const set = (patch: Partial<Form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  const onLocation = (value: string) => {
    const id = value ? Number(value) : null;
    const keep = <T extends { locationId: number | null; id: number }>(list: T[], v: string) => (v && list.some((x) => String(x.id) === v && (x.locationId === null || x.locationId === id)) ? v : '');
    set({ locationId: value, floorId: keep(options.floors, form.floorId), sectionId: keep(options.sections, form.sectionId), departmentId: keep(options.departments, form.departmentId) });
  };
  const onSection = (value: string) => {
    const sec = options.sections.find((x) => String(x.id) === value);
    set({ sectionId: value, floorId: !form.floorId && sec?.floorId ? String(sec.floorId) : form.floorId });
  };

  const validate = () => {
    const e: typeof errors = {};
    if (!form.employeeCode.trim()) e.employeeCode = 'Emp ID is required.';
    else if (!/^[A-Za-z0-9][A-Za-z0-9_\-/]{0,23}$/.test(form.employeeCode.trim())) e.employeeCode = 'Letters, numbers, "-", "_" and "/" only (max 24).';
    if (form.fullName.trim().length < 2) e.fullName = 'Emp Name is required.';
    const digits = form.phone.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    if (form.phone.trim() && !/^\d{10}$/.test(digits)) e.phone = 'Enter a 10-digit mobile number.';
    if (form.panNumber.trim() && !/^[A-Z]{5}\d{4}[A-Z]$/i.test(form.panNumber.trim())) e.panNumber = '5 letters, 4 digits and 1 letter, e.g. ABCDE1234F.';
    if (form.uanNumber.trim() && !/^\d{12}$/.test(form.uanNumber.replace(/\s/g, ''))) e.uanNumber = 'UAN No is 12 digits.';
    if (form.dateOfBirth && form.joiningDate && form.dateOfBirth >= form.joiningDate) e.dateOfBirth = 'DOB must be before DOJ.';
    if (mode === 'add' && email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) e.form = 'Enter a valid e-mail address, or leave it empty.';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const save = async () => {
    if (busy || !validate()) return;
    setBusy(true);
    const body: Record<string, unknown> = {
      employeeCode: form.employeeCode.trim(), fullName: form.fullName.trim(),
      phone: form.phone.trim() || null, bloodGroup: form.bloodGroup || null, division: form.division.trim() || null, shift: form.shift.trim() || null,
      joiningDate: form.joiningDate || null, gender: form.gender || null, dateOfBirth: form.dateOfBirth || null,
      panNumber: form.panNumber.trim().toUpperCase() || null, uanNumber: form.uanNumber.replace(/\s/g, '') || null,
      locationId: form.locationId || null, floorId: form.floorId || null, sectionId: form.sectionId || null,
      departmentId: form.departmentId || null, designationId: form.designationId || null,
    };
    try {
      let saved: EmployeeRecord;
      if (mode === 'add') {
        saved = await api.post<EmployeeRecord>('/employee-master/records', { ...body, email: email.trim() || null });
        toast.success(`Employee ${saved.employeeCode} added${saved.complete ? '.' : ' – some details are still missing (see Unfilled Data).'}`);
      } else {
        // Send only what changed, so nothing else is touched.
        const changed: Record<string, unknown> = {};
        const before: Record<string, unknown> = {
          employeeCode: initial.employeeCode, fullName: initial.fullName, phone: initial.phone || null, bloodGroup: initial.bloodGroup || null,
          division: initial.division || null, shift: initial.shift || null,
          joiningDate: initial.joiningDate || null, gender: initial.gender || null, dateOfBirth: initial.dateOfBirth || null,
          panNumber: initial.panNumber || null, uanNumber: initial.uanNumber || null, locationId: initial.locationId || null, floorId: initial.floorId || null,
          sectionId: initial.sectionId || null, departmentId: initial.departmentId || null, designationId: initial.designationId || null,
        };
        for (const [k, v] of Object.entries(body)) if (v !== before[k]) changed[k] = v;
        if (Object.keys(changed).length === 0) { toast.info('No changes to save.'); setBusy(false); return; }
        saved = await api.patch<EmployeeRecord>(`/employee-master/records/${record!.id}`, changed);
        toast.success(saved.complete ? `${saved.employeeCode} is now complete.` : `${saved.employeeCode} saved. Still missing: ${saved.missingFields.map((k) => LABEL[k]).join(', ')}.`);
      }
      onSaved(saved);
    } catch (err) {
      const msg = errorMessage(err);
      setErrors({ form: msg });
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  const ring = (k: FieldKey) => (missing.has(k) && mode !== 'add' ? 'ring-2 ring-amber-300' : '');
  const hint = (k: FieldKey) => (hints[k] ? `The import file said "${hints[k]}", which did not match.` : missing.has(k) && mode !== 'add' ? 'Missing – fill this in to complete the record.' : undefined);
  const title = mode === 'add' ? 'Add Employee' : mode === 'complete' ? `Complete Details · ${record?.employeeCode}` : `Edit Employee · ${record?.employeeCode}`;

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title={title}
      description={mode === 'complete' && record ? `Missing: ${record.missingFields.map((k) => LABEL[k]).join(', ')}` : 'Fields marked * are required. DOJ, Gender, DOB, PAN No and UAN No are optional; the others are needed for a complete record.'}
      size="lg"
      footer={
        <>
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : mode === 'add' ? 'Add Employee' : 'Save Changes'}</button>
        </>
      }
    >
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Emp ID" required error={errors.employeeCode}>
          <input className="input uppercase" value={form.employeeCode} maxLength={24} onChange={(e) => set({ employeeCode: e.target.value })} placeholder="e.g. BSC001" />
        </Field>
        <Field label="Emp Name" required error={errors.fullName}>
          <input className="input" value={form.fullName} maxLength={160} onChange={(e) => set({ fullName: e.target.value })} />
        </Field>
        <Field label="DOJ" hint={hint('joiningDate')}>
          <input className="input" type="date" value={form.joiningDate} onChange={(e) => set({ joiningDate: e.target.value })} />
        </Field>
        <Field label="Gender" hint={hint('gender')}>
          <select className="input" value={form.gender} onChange={(e) => set({ gender: e.target.value })}>
            <option value="">Not provided</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
            <option value="other">Other</option>
          </select>
        </Field>
        <Field label="DOB" error={errors.dateOfBirth} hint={hint('dateOfBirth')}>
          <input className="input" type="date" value={form.dateOfBirth} onChange={(e) => set({ dateOfBirth: e.target.value })} />
        </Field>
        <Field label="PAN No" error={errors.panNumber} hint={hint('panNumber')}>
          <input className="input uppercase" value={form.panNumber} maxLength={10} onChange={(e) => set({ panNumber: e.target.value })} placeholder="ABCDE1234F" />
        </Field>
        <Field label="UAN No" error={errors.uanNumber} hint={hint('uanNumber')}>
          <input className="input" inputMode="numeric" value={form.uanNumber} maxLength={15} onChange={(e) => set({ uanNumber: e.target.value })} placeholder="12 digits" />
        </Field>
        <Field label="Phone No" error={errors.phone} hint={hint('phone')}>
          <input className={`input ${ring('phone')}`} inputMode="tel" value={form.phone} maxLength={16} onChange={(e) => set({ phone: e.target.value })} placeholder="10-digit mobile" />
        </Field>
        <Field label="Blood Group" hint={hint('bloodGroup')}>
          <select className={`input ${ring('bloodGroup')}`} value={form.bloodGroup} onChange={(e) => set({ bloodGroup: e.target.value })}>
            <option value="">Not provided</option>
            {options.bloodGroups.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </Field>
        <Field label="Location" hint={hint('location')}>
          <select className={`input ${ring('location')}`} value={form.locationId} onChange={(e) => onLocation(e.target.value)}>
            <option value="">Not provided</option>
            {options.locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
          </select>
        </Field>
        <Field label="Floor" hint={hint('floor') ?? (!loc ? 'Choose a location first.' : undefined)}>
          <select className={`input ${ring('floor')}`} value={form.floorId} disabled={!loc} onChange={(e) => set({ floorId: e.target.value, sectionId: '' })}>
            <option value="">Not provided</option>
            {floors.map((f) => <option key={f.id} value={f.id}>{f.name}{f.locationId === null ? ' (shared)' : ''}</option>)}
          </select>
        </Field>
        <Field label="Section" hint={hint('section')}>
          <select className={`input ${ring('section')}`} value={form.sectionId} disabled={!loc} onChange={(e) => onSection(e.target.value)}>
            <option value="">Not provided</option>
            {sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <Field label="Department" hint={hint('department')}>
          <select className={`input ${ring('department')}`} value={form.departmentId} disabled={!loc} onChange={(e) => set({ departmentId: e.target.value })}>
            <option value="">Not provided</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </Field>
        <Field label="Designation" hint={hint('designation')}>
          <select className={`input ${ring('designation')}`} value={form.designationId} onChange={(e) => set({ designationId: e.target.value })}>
            <option value="">Not provided</option>
            {options.designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
          </select>
        </Field>
        <Field label="Division" hint={hint('division')}>
          <input className={`input ${ring('division')}`} list="em-divisions" value={form.division} maxLength={80} onChange={(e) => set({ division: e.target.value })} placeholder="e.g. Retail" />
          <datalist id="em-divisions">{options.divisions.map((d) => <option key={d} value={d} />)}</datalist>
        </Field>
        <Field label="Shift" hint={hint('shift')}>
          <input className={`input uppercase ${ring('shift')}`} list="em-shifts" value={form.shift} maxLength={24} onChange={(e) => set({ shift: e.target.value })} placeholder="e.g. MEN2" />
          <datalist id="em-shifts">{options.shifts.map((d) => <option key={d} value={d} />)}</datalist>
        </Field>
        {mode === 'add' && (
          <Field label="Login e-mail (optional)" hint="Leave empty to use <Emp ID>@bsctextiles.in. The employee signs in with the Emp ID and changes the default password.">
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        )}
        {errors.form && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 sm:col-span-2">{errors.form}</p>}
        <button type="submit" className="hidden" aria-hidden />
      </form>
    </Modal>
  );
}
