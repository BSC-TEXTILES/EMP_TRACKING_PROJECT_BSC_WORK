import { todayDateString } from '../lib/format';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { useToast } from '../contexts/ToastContext';
import { Field, Modal, Skeleton } from './ui';

interface ScopedOptions {
  departments: { id: number; name: string; code: string }[];
  floors: { id: number; name: string; code: string }[];
  sections: { id: number; name: string; code: string; floorId: number | null }[];
  designations: { id: number; title: string }[];
  roles: { id: number; name: string }[];
  managers: { id: number; employeeCode: string; fullName: string }[];
}

export default function AddEmployeeModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [locations, setLocations] = useState<{ id: number; name: string; code: string }[]>([]);
  const [options, setOptions] = useState<ScopedOptions | null>(null);

  const [form, setForm] = useState({
    fullName: '',
    employeeCode: '',
    mobile: '',
    email: '',
    gender: '',
    shiftCode: '',
    dateOfBirth: '',
    emergencyContact: '',
    address: '',
    locationId: '',
    departmentId: '',
    floorId: '',
    sectionId: '',
    designationId: '',
    roleId: '',
    managerId: '',
    joiningDate: todayDateString(),
    employmentType: 'full_time',
    password: '',
    giveAccess: false,
  });

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    api
      .get<{ locations: { id: number; name: string; code: string }[] }>('/store-org/locations')
      .then((res) => {
        setLocations(res.locations);
        if (res.locations.length > 0 && !form.locationId) {
          setForm((prev) => ({ ...prev, locationId: String(res.locations[0].id) }));
        }
      })
      .catch((err) => toast.error(errorMessage(err)))
      .finally(() => setLoading(false));
  }, [open, toast]);

  useEffect(() => {
    if (!open || !form.locationId) return;
    api
      .get<ScopedOptions>(`/store-org/locations/${form.locationId}/options`)
      .then((opts) => {
        setOptions(opts);
        setForm((prev) => ({
          ...prev,
          departmentId: prev.departmentId || (opts.departments[0] ? String(opts.departments[0].id) : ''),
          roleId: prev.roleId || (opts.roles.find((r) => r.name.toLowerCase() === 'employee')?.id
            ? String(opts.roles.find((r) => r.name.toLowerCase() === 'employee')!.id)
            : opts.roles[0]
              ? String(opts.roles[0].id)
              : ''),
        }));
      })
      .catch(() => setOptions(null));
  }, [open, form.locationId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.fullName.trim()) {
      toast.error('Full name is required.');
      return;
    }
    if (!/^\d{10}$/.test(form.mobile.trim())) {
      toast.error('Mobile number must be exactly 10 digits.');
      return;
    }
    if (!form.email.trim()) {
      toast.error('Email address is required.');
      return;
    }
    if (!form.locationId || !form.departmentId || !form.roleId) {
      toast.error('Store location, department, and system role are required.');
      return;
    }
    if (form.password.length < 10) {
      toast.error('Initial password must be at least 10 characters (include upper, lower, number, and symbol).');
      return;
    }

    setSaving(true);
    try {
      const res = await api.post<{ employeeCode?: string }>('/employees', {
        fullName: form.fullName.trim(),
        employeeCode: form.employeeCode.trim() || undefined,
        mobile: form.mobile.trim(),
        email: form.email.trim(),
        gender: form.gender ? (form.gender as 'male' | 'female' | 'other') : null,
        shiftCode: form.shiftCode.trim() || null,
        dateOfBirth: form.dateOfBirth || null,
        emergencyContact: form.emergencyContact.trim() || null,
        address: form.address.trim() || null,
        locationId: Number(form.locationId),
        departmentId: Number(form.departmentId),
        floorId: form.floorId ? Number(form.floorId) : null,
        sectionId: form.sectionId ? Number(form.sectionId) : null,
        designationId: form.designationId ? Number(form.designationId) : null,
        roleId: Number(form.roleId),
        managerId: form.managerId ? Number(form.managerId) : null,
        joiningDate: form.joiningDate || undefined,
        employmentType: form.employmentType || 'full_time',
        password: form.password,
        giveAccess: form.giveAccess,
      });
      toast.success(`Employee created${res.employeeCode ? ` (${res.employeeCode})` : ''}.`);
      setForm({
        fullName: '',
        employeeCode: '',
        mobile: '',
        email: '',
        gender: '',
        shiftCode: '',
        dateOfBirth: '',
        emergencyContact: '',
        address: '',
        locationId: locations[0] ? String(locations[0].id) : '',
        departmentId: '',
        floorId: '',
        sectionId: '',
        designationId: '',
        roleId: '',
        managerId: '',
        joiningDate: todayDateString(),
        employmentType: 'full_time',
        password: '',
        giveAccess: false,
      });
      window.dispatchEvent(new CustomEvent('org:synced'));
      onCreated();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const filteredSections = (options?.sections ?? []).filter(
    (s) => !form.floorId || !s.floorId || String(s.floorId) === form.floorId,
  );

  return (
    <Modal open={open} onClose={() => !saving && onClose()} title="Add New Employee — Full Details" size="xl">
      {loading ? (
        <Skeleton lines={8} />
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="rounded-lg border border-ink-200 p-4 space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-500">
              Personal, Contact &amp; Login Details
            </h4>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Full Name *">
                <input
                  className="input"
                  value={form.fullName}
                  onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
                  placeholder="e.g. Rajesh Kumar"
                  required
                />
              </Field>
              <Field label="Employee ID (Optional)">
                <input
                  className="input font-mono"
                  value={form.employeeCode}
                  onChange={(e) => setForm((f) => ({ ...f, employeeCode: e.target.value }))}
                  placeholder="Auto-generated if blank"
                />
              </Field>
              <Field label="Mobile (10 digits) *">
                <input
                  className="input"
                  value={form.mobile}
                  onChange={(e) => setForm((f) => ({ ...f, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) }))}
                  placeholder="9876543210"
                  required
                />
              </Field>
              <Field label="Email *">
                <input
                  type="email"
                  className="input"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="name@bsctextiles.in"
                  required
                />
              </Field>
              <Field label="Gender">
                <select
                  className="input"
                  value={form.gender}
                  onChange={(e) => setForm((f) => ({ ...f, gender: e.target.value }))}
                >
                  <option value="">Not Set</option>
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                  <option value="other">Other</option>
                </select>
              </Field>
              <Field label="Shift Code">
                <input
                  className="input"
                  value={form.shiftCode}
                  onChange={(e) => setForm((f) => ({ ...f, shiftCode: e.target.value }))}
                  placeholder="e.g. FEM2 / MEN2"
                />
              </Field>
              <Field label="Date of Birth">
                <input
                  type="date"
                  className="input"
                  value={form.dateOfBirth}
                  onChange={(e) => setForm((f) => ({ ...f, dateOfBirth: e.target.value }))}
                />
              </Field>
              <Field label="Emergency Contact">
                <input
                  className="input"
                  value={form.emergencyContact}
                  onChange={(e) => setForm((f) => ({ ...f, emergencyContact: e.target.value }))}
                  placeholder="Phone or name"
                />
              </Field>
              <Field label="Initial Password *">
                <div className="flex gap-1.5">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    className="input flex-1"
                    value={form.password}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                    placeholder="Min 10 chars (Aa1@...)"
                    required
                  />
                  <button
                    type="button"
                    className="btn-secondary btn-sm shrink-0"
                    onClick={() => setShowPassword((s) => !s)}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </Field>
              <div className="sm:col-span-3">
                <Field label="Address">
                  <input
                    className="input"
                    value={form.address}
                    onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
                    placeholder="Residential address"
                  />
                </Field>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-ink-200 p-4 space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-500">
              Store, Department &amp; Role Mapping
            </h4>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Store Location *">
                <select
                  className="input"
                  value={form.locationId}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      locationId: e.target.value,
                      departmentId: '',
                      floorId: '',
                      sectionId: '',
                      designationId: '',
                      managerId: '',
                    }))
                  }
                  required
                >
                  <option value="">Select Location…</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} – {l.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Department *">
                <select
                  className="input"
                  value={form.departmentId}
                  onChange={(e) => setForm((f) => ({ ...f, departmentId: e.target.value }))}
                  required
                >
                  <option value="">Select Department…</option>
                  {(options?.departments ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.code})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Floor">
                <select
                  className="input"
                  value={form.floorId}
                  onChange={(e) => setForm((f) => ({ ...f, floorId: e.target.value, sectionId: '' }))}
                >
                  <option value="">Unassigned</option>
                  {(options?.floors ?? []).map((fl) => (
                    <option key={fl.id} value={fl.id}>
                      {fl.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Section">
                <select
                  className="input"
                  value={form.sectionId}
                  onChange={(e) => setForm((f) => ({ ...f, sectionId: e.target.value }))}
                >
                  <option value="">Unassigned</option>
                  {filteredSections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Designation">
                <select
                  className="input"
                  value={form.designationId}
                  onChange={(e) => setForm((f) => ({ ...f, designationId: e.target.value }))}
                >
                  <option value="">Unassigned</option>
                  {(options?.designations ?? []).map((dg) => (
                    <option key={dg.id} value={dg.id}>
                      {dg.title}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="System Role *">
                <select
                  className="input"
                  value={form.roleId}
                  onChange={(e) => setForm((f) => ({ ...f, roleId: e.target.value }))}
                  required
                >
                  <option value="">Select Role…</option>
                  {(options?.roles ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Reporting Manager">
                <select
                  className="input"
                  value={form.managerId}
                  onChange={(e) => setForm((f) => ({ ...f, managerId: e.target.value }))}
                >
                  <option value="">No Manager</option>
                  {(options?.managers ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.fullName} ({m.employeeCode})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Joining Date">
                <input
                  type="date"
                  className="input"
                  value={form.joiningDate}
                  onChange={(e) => setForm((f) => ({ ...f, joiningDate: e.target.value }))}
                />
              </Field>
              <Field label="Employment Type">
                <select
                  className="input"
                  value={form.employmentType}
                  onChange={(e) => setForm((f) => ({ ...f, employmentType: e.target.value }))}
                >
                  <option value="full_time">Full Time</option>
                  <option value="part_time">Part Time</option>
                  <option value="contract">Contract</option>
                  <option value="intern">Intern</option>
                </select>
              </Field>
            </div>
          </div>

          <label className="flex min-h-11 items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" checked={form.giveAccess} onChange={(e) => setForm((f) => ({ ...f, giveAccess: e.target.checked }))} />
            Give access to the app now (or later under User Access)
          </label>

          <div className="flex justify-end gap-2 pt-2 border-t border-ink-100">
            <button type="button" className="btn-secondary btn-sm" disabled={saving} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary btn-sm" disabled={saving}>
              {saving ? 'Creating…' : 'Create Employee'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
