import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { useToast } from '../contexts/ToastContext';
import { Field, Modal, Skeleton } from './ui';

interface EmployeeDetailResponse {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string;
  mobile: string;
  status: 'active' | 'inactive';
  employmentType: string;
  joiningDate: string | null;
  dateOfBirth: string | null;
  address: string | null;
  emergencyContact: string | null;
  gender: 'male' | 'female' | 'other' | null;
  shiftCode: string | null;
  locationId: number | null;
  floorId: number | null;
  sectionId: number | null;
  departmentId: number | null;
  designationId: number | null;
  roleId: number;
  managerId: number | null;
}

interface ScopedOptions {
  departments: { id: number; name: string; code: string }[];
  floors: { id: number; name: string; code: string }[];
  sections: { id: number; name: string; code: string; floorId: number | null }[];
  designations: { id: number; title: string }[];
  roles: { id: number; name: string }[];
  managers: { id: number; employeeCode: string; fullName: string }[];
}

export default function EditEmployeeModal({
  employeeId,
  onClose,
  onSaved,
}: {
  employeeId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locations, setLocations] = useState<{ id: number; name: string; code: string }[]>([]);
  const [options, setOptions] = useState<ScopedOptions | null>(null);

  const [form, setForm] = useState({
    fullName: '',
    employeeCode: '',
    email: '',
    mobile: '',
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
    employmentType: 'full_time',
    joiningDate: '',
    status: 'active' as 'active' | 'inactive',
  });

  useEffect(() => {
    if (!employeeId) return;
    setLoading(true);
    Promise.all([
      api.get<EmployeeDetailResponse>(`/employees/${employeeId}`),
      api.get<{ locations: { id: number; name: string; code: string }[] }>('/store-org/locations'),
    ])
      .then(([emp, locRes]) => {
        setLocations(locRes.locations);
        setForm({
          fullName: emp.fullName ?? '',
          employeeCode: emp.employeeCode ?? '',
          email: emp.email ?? '',
          mobile: emp.mobile ?? '',
          gender: emp.gender ?? '',
          shiftCode: emp.shiftCode ?? '',
          dateOfBirth: emp.dateOfBirth ? String(emp.dateOfBirth).slice(0, 10) : '',
          emergencyContact: emp.emergencyContact ?? '',
          address: emp.address ?? '',
          locationId: emp.locationId ? String(emp.locationId) : '',
          departmentId: emp.departmentId ? String(emp.departmentId) : '',
          floorId: emp.floorId ? String(emp.floorId) : '',
          sectionId: emp.sectionId ? String(emp.sectionId) : '',
          designationId: emp.designationId ? String(emp.designationId) : '',
          roleId: emp.roleId ? String(emp.roleId) : '',
          managerId: emp.managerId ? String(emp.managerId) : '',
          employmentType: emp.employmentType ?? 'full_time',
          joiningDate: emp.joiningDate ? String(emp.joiningDate).slice(0, 10) : '',
          status: emp.status === 'inactive' ? 'inactive' : 'active',
        });
      })
      .catch((err) => {
        toast.error(errorMessage(err));
        onClose();
      })
      .finally(() => setLoading(false));
  }, [employeeId, onClose, toast]);

  useEffect(() => {
    if (!employeeId || !form.locationId) return;
    api
      .get<ScopedOptions>(`/store-org/locations/${form.locationId}/options`)
      .then(setOptions)
      .catch(() => setOptions(null));
  }, [employeeId, form.locationId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employeeId) return;
    if (!form.fullName.trim()) {
      toast.error('Full name is required.');
      return;
    }
    if (form.mobile && !/^\d{10}$/.test(form.mobile.trim())) {
      toast.error('Mobile number must be exactly 10 digits.');
      return;
    }
    setSaving(true);
    try {
      await api.patch(`/employees/${employeeId}`, {
        fullName: form.fullName.trim(),
        mobile: form.mobile.trim() || undefined,
        address: form.address.trim(),
        emergencyContact: form.emergencyContact.trim(),
        dateOfBirth: form.dateOfBirth || undefined,
        gender: form.gender ? (form.gender as 'male' | 'female' | 'other') : null,
        shiftCode: form.shiftCode.trim() || null,
      });

      if (form.locationId) {
        await api.put(`/store-org/employees/${employeeId}/mapping`, {
          locationId: Number(form.locationId),
          departmentId: form.departmentId ? Number(form.departmentId) : null,
          floorId: form.floorId ? Number(form.floorId) : null,
          sectionId: form.sectionId ? Number(form.sectionId) : null,
          designationId: form.designationId ? Number(form.designationId) : null,
          roleId: form.roleId ? Number(form.roleId) : undefined,
          managerId: form.managerId ? Number(form.managerId) : null,
          status: form.status,
        });
      }

      await api.patch(`/employees/${employeeId}/org-assignment`, {
        employmentType: form.employmentType,
        joiningDate: form.joiningDate || null,
      });

      window.dispatchEvent(new CustomEvent('org:synced'));
      toast.success(`Updated details for ${form.fullName.trim()}.`);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const filteredSections = (options?.sections ?? []).filter(
    (s) => !form.floorId || String(s.floorId ?? '') === form.floorId,
  );

  return (
    <Modal
      open={Boolean(employeeId)}
      onClose={onClose}
      title={form.employeeCode ? `Edit Employee — ${form.fullName} (${form.employeeCode})` : 'Edit Employee Details'}
      size="xl"
    >
      {loading ? (
        <Skeleton lines={8} />
      ) : (
        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="rounded-xl border border-brand-200 bg-brand-50/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <span className="font-semibold text-ink-900">{form.fullName}</span>
              <span className="ml-2 font-mono text-brand-700">{form.employeeCode}</span>
            </div>
            <div className="text-ink-700">
              Location:{' '}
              <strong>
                {(() => {
                  const loc = locations.find((l) => String(l.id) === form.locationId);
                  return loc ? `${loc.code} – ${loc.name}` : 'Unassigned';
                })()}
              </strong>
            </div>
          </div>

          <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-3 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-600">Personal & Contact Details</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Full Name" required>
                <input
                  type="text"
                  className="input text-sm"
                  value={form.fullName}
                  onChange={(e) => setForm((p) => ({ ...p, fullName: e.target.value }))}
                />
              </Field>
              <Field label="Employee ID">
                <input type="text" className="input text-sm bg-ink-100" disabled value={form.employeeCode} />
              </Field>
              <Field label="Mobile (10 digits)">
                <input
                  type="text"
                  className="input text-sm"
                  value={form.mobile}
                  onChange={(e) => setForm((p) => ({ ...p, mobile: e.target.value }))}
                />
              </Field>
              <Field label="Email">
                <input type="email" className="input text-sm bg-ink-100" disabled value={form.email} />
              </Field>
              <Field label="Gender">
                <select
                  className="input text-sm"
                  value={form.gender}
                  onChange={(e) => setForm((p) => ({ ...p, gender: e.target.value }))}
                >
                  <option value="">Not Set</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                </select>
              </Field>
              <Field label="Shift Code">
                <input
                  type="text"
                  className="input text-sm uppercase"
                  placeholder="FEM2 / MEN2"
                  value={form.shiftCode}
                  onChange={(e) => setForm((p) => ({ ...p, shiftCode: e.target.value.toUpperCase() }))}
                />
              </Field>
              <Field label="Date of Birth">
                <input
                  type="date"
                  className="input text-sm"
                  value={form.dateOfBirth}
                  onChange={(e) => setForm((p) => ({ ...p, dateOfBirth: e.target.value }))}
                />
              </Field>
              <Field label="Emergency Contact">
                <input
                  type="text"
                  className="input text-sm"
                  value={form.emergencyContact}
                  onChange={(e) => setForm((p) => ({ ...p, emergencyContact: e.target.value }))}
                />
              </Field>
              <Field label="Address">
                <input
                  type="text"
                  className="input text-sm"
                  value={form.address}
                  onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
                />
              </Field>
            </div>
          </div>

          <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-3 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-600">Store, Department & Role Mapping</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Store Location">
                <select
                  className="input text-sm"
                  value={form.locationId}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, locationId: e.target.value, floorId: '', sectionId: '', departmentId: '' }))
                  }
                >
                  <option value="">Select Store…</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} – {l.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Department">
                <select
                  className="input text-sm"
                  value={form.departmentId}
                  onChange={(e) => setForm((p) => ({ ...p, departmentId: e.target.value }))}
                >
                  <option value="">Unassigned</option>
                  {(options?.departments ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.code})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Floor">
                <select
                  className="input text-sm"
                  value={form.floorId}
                  onChange={(e) => setForm((p) => ({ ...p, floorId: e.target.value, sectionId: '' }))}
                >
                  <option value="">Unassigned</option>
                  {(options?.floors ?? []).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Section">
                <select
                  className="input text-sm"
                  value={form.sectionId}
                  onChange={(e) => setForm((p) => ({ ...p, sectionId: e.target.value }))}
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
                  className="input text-sm"
                  value={form.designationId}
                  onChange={(e) => setForm((p) => ({ ...p, designationId: e.target.value }))}
                >
                  <option value="">Unassigned</option>
                  {(options?.designations ?? []).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="System Role">
                <select
                  className="input text-sm"
                  value={form.roleId}
                  onChange={(e) => setForm((p) => ({ ...p, roleId: e.target.value }))}
                >
                  {(options?.roles ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Reporting Manager">
                <select
                  className="input text-sm"
                  value={form.managerId}
                  onChange={(e) => setForm((p) => ({ ...p, managerId: e.target.value }))}
                >
                  <option value="">No Manager</option>
                  {(options?.managers ?? [])
                    .filter((m) => m.id !== employeeId)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.fullName} ({m.employeeCode})
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Joining Date">
                <input
                  type="date"
                  className="input text-sm"
                  value={form.joiningDate}
                  onChange={(e) => setForm((p) => ({ ...p, joiningDate: e.target.value }))}
                />
              </Field>
              <Field label="Status">
                <select
                  className="input text-sm"
                  value={form.status}
                  onChange={(e) => setForm((p) => ({ ...p, status: e.target.value as 'active' | 'inactive' }))}
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </Field>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-ink-100">
            <button type="button" className="btn-secondary btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary btn-sm" disabled={saving}>
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
