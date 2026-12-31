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
  const [resettingPw, setResettingPw] = useState(false);
  const [generatedPw, setGeneratedPw] = useState<string | null>(null);
  const [locations, setLocations] = useState<{ id: number; name: string; code: string }[]>([]);
  const [options, setOptions] = useState<ScopedOptions | null>(null);
  const [canManageLocationAccess, setCanManageLocationAccess] = useState(false);
  const [allLocations, setAllLocations] = useState(false);
  const [accessLocationIds, setAccessLocationIds] = useState<number[]>([]);
  const [availableAccessLocations, setAvailableAccessLocations] = useState<{ id: number; name: string; code: string }[]>([]);

  const [form, setForm] = useState({
    fullName: '',
    employeeCode: '',
    email: '',
    newPassword: '',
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
    setGeneratedPw(null);
    setCanManageLocationAccess(false);
    Promise.all([
      api.get<EmployeeDetailResponse>(`/employees/${employeeId}`),
      api.get<{ locations: { id: number; name: string; code: string }[] }>('/store-org/locations'),
      api
        .get<{
          allLocations?: boolean;
          storeAccess?: {
            allLocations: boolean;
            locationIds: number[];
            availableLocations: { id: number; code: string; name: string }[];
          };
        }>(`/user-access/employees/${employeeId}`)
        .catch(() => null),
    ])
      .then(([emp, locRes, accessRes]) => {
        setLocations(locRes.locations);
        if (accessRes?.storeAccess) {
          setCanManageLocationAccess(true);
          setAllLocations(Boolean(accessRes.storeAccess.allLocations ?? accessRes.allLocations));
          setAccessLocationIds(accessRes.storeAccess.locationIds ?? (emp.locationId ? [emp.locationId] : []));
          setAvailableAccessLocations(
            accessRes.storeAccess.availableLocations?.length
              ? accessRes.storeAccess.availableLocations
              : locRes.locations,
          );
        } else {
          setAllLocations(false);
          setAccessLocationIds(emp.locationId ? [emp.locationId] : []);
          setAvailableAccessLocations(locRes.locations);
        }
        setForm({
          fullName: emp.fullName ?? '',
          employeeCode: emp.employeeCode ?? '',
          email: emp.email ?? '',
          newPassword: '',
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
        employeeCode: form.employeeCode.trim().toUpperCase() || undefined,
        email: form.email.trim().toLowerCase() || undefined,
        newPassword: form.newPassword.trim() || undefined,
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

      if (canManageLocationAccess) {
        const primaryLocId = form.locationId ? Number(form.locationId) : null;
        const nextLocationIds = allLocations
          ? []
          : Array.from(new Set([...accessLocationIds, ...(primaryLocId ? [primaryLocId] : [])]));
        await api.patch(`/user-access/employees/${employeeId}/locations`, {
          allLocations,
          locationIds: nextLocationIds,
        });
      }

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
                <input
                  type="text"
                  className="input text-sm uppercase font-mono"
                  value={form.employeeCode}
                  onChange={(e) => setForm((p) => ({ ...p, employeeCode: e.target.value.toUpperCase() }))}
                />
              </Field>
              <Field label="Mobile (10 digits)">
                <input
                  type="text"
                  className="input text-sm"
                  value={form.mobile}
                  onChange={(e) => setForm((p) => ({ ...p, mobile: e.target.value }))}
                />
              </Field>
              <Field label="Email (Login ID)">
                <input
                  type="email"
                  className="input text-sm"
                  value={form.email}
                  onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                />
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
              <Field label="Employment Type">
                <select
                  className="input text-sm"
                  value={form.employmentType}
                  onChange={(e) => setForm((p) => ({ ...p, employmentType: e.target.value }))}
                >
                  <option value="full_time">Full Time</option>
                  <option value="part_time">Part Time</option>
                  <option value="contract">Contract</option>
                  <option value="intern">Intern</option>
                </select>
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

          {canManageLocationAccess && (
            <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-600">
                    Location Access (Multi-Store Permissions)
                  </p>
                  <p className="text-xs text-ink-500">
                    Grant this user access to specific store locations or full all-location access across the project.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    onClick={() => {
                      setAllLocations(false);
                      setAccessLocationIds(availableAccessLocations.map((l) => l.id));
                    }}
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    onClick={() => {
                      setAllLocations(false);
                      setAccessLocationIds(form.locationId ? [Number(form.locationId)] : []);
                    }}
                  >
                    Primary Store Only
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 rounded-lg border border-brand-200 bg-brand-50/60 px-3 py-2 text-sm font-medium text-ink-900 cursor-pointer">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-ink-300 text-brand-700"
                  checked={allLocations}
                  onChange={(e) => setAllLocations(e.target.checked)}
                />
                <span>Full All-Location Access (All Stores &amp; Future Locations)</span>
              </label>

              {!allLocations && (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {availableAccessLocations.map((loc) => {
                    const isPrimary = String(loc.id) === form.locationId;
                    const checked = isPrimary || accessLocationIds.includes(loc.id);
                    return (
                      <label
                        key={loc.id}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs cursor-pointer ${
                          checked
                            ? 'border-brand-300 bg-white text-ink-900 font-medium'
                            : 'border-ink-200 bg-white/60 text-ink-600'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-ink-300 text-brand-700"
                          checked={checked}
                          disabled={isPrimary}
                          onChange={(e) => {
                            setAccessLocationIds((prev) =>
                              e.target.checked
                                ? Array.from(new Set([...prev, loc.id]))
                                : prev.filter((id) => id !== loc.id),
                            );
                          }}
                        />
                        <span className="truncate">
                          {loc.code} – {loc.name}
                          {isPrimary ? ' (Primary)' : ''}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-3 space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-600">User Credentials & Password</p>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto] items-end">
              <Field label="Set New Password (leave blank to keep current password, min 6 chars)">
                <input
                  type="password"
                  className="input text-sm"
                  placeholder="Enter new password for this user…"
                  value={form.newPassword}
                  onChange={(e) => setForm((p) => ({ ...p, newPassword: e.target.value }))}
                />
              </Field>
              <button
                type="button"
                className="btn-secondary btn-sm h-9"
                disabled={resettingPw}
                onClick={() => {
                  if (!employeeId) return;
                  setResettingPw(true);
                  api
                    .post<{ temporaryPassword: string }>(`/employees/${employeeId}/reset-password`, {})
                    .then((res) => {
                      setGeneratedPw(res.temporaryPassword);
                      toast.success('Temporary password generated.');
                    })
                    .catch((err) => toast.error(errorMessage(err)))
                    .finally(() => setResettingPw(false));
                }}
              >
                {resettingPw ? 'Generating…' : 'Generate Temp Password'}
              </button>
            </div>
            {generatedPw && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center justify-between gap-2">
                <span>
                  New Temporary Password: <strong className="font-mono select-all">{generatedPw}</strong>
                </span>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={() => {
                    void navigator.clipboard?.writeText(generatedPw);
                    toast.success('Copied password');
                  }}
                >
                  Copy
                </button>
              </div>
            )}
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
