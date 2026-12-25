import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Field, Modal, Skeleton } from '../ui';

interface GroomingPolicyItem {
  id: number;
  locationId: number | null;
  locationName: string | null;
  locationCode: string | null;
  departmentId: number | null;
  departmentName: string | null;
  sectionId: number | null;
  sectionName: string | null;
  gender: 'male' | 'female' | 'other' | null;
  itemKey: string;
  itemLabel: string;
  sortOrder: number;
  isMandatory: boolean;
  effectiveDate: string | null;
  isActive: boolean;
  usageCount: number;
}

export function GroomingPolicyModal({
  open,
  onClose,
  onChanged,
  locations,
  departments,
  sections,
}: {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  locations: { id: number; code: string; name: string }[];
  departments: { id: number; name: string; locationId: number | null }[];
  sections: { id: number; name: string; floorId: number | null; locationId: number | null }[];
}) {
  const toast = useToast();
  const [policies, setPolicies] = useState<GroomingPolicyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState({
    itemLabel: '',
    gender: '' as '' | 'female' | 'male',
    isMandatory: true,
    effectiveDate: '',
    locationId: '',
    departmentId: '',
    sectionId: '',
    sortOrder: '10',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{ policies: GroomingPolicyItem[] }>('/mall/grooming-policies');
      setPolicies(res.policies);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const resetForm = () => {
    setEditingId(null);
    setForm({
      itemLabel: '',
      gender: '',
      isMandatory: true,
      effectiveDate: '',
      locationId: '',
      departmentId: '',
      sectionId: '',
      sortOrder: '10',
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.itemLabel.trim().length < 2) {
      toast.error('Checklist item name must be at least 2 characters.');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        itemLabel: form.itemLabel.trim(),
        gender: form.gender || null,
        isMandatory: form.isMandatory,
        effectiveDate: form.effectiveDate || null,
        locationId: form.locationId ? Number(form.locationId) : null,
        departmentId: form.departmentId ? Number(form.departmentId) : null,
        sectionId: form.sectionId ? Number(form.sectionId) : null,
        sortOrder: Number(form.sortOrder || 10),
      };
      if (editingId) {
        await api.patch(`/mall/grooming-policies/${editingId}`, payload);
        toast.success('Checklist item updated.');
      } else {
        await api.post('/mall/grooming-policies', payload);
        toast.success('Checklist item added.');
      }
      resetForm();
      await load();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (p: GroomingPolicyItem) => {
    setBusy(true);
    try {
      await api.patch(`/mall/grooming-policies/${p.id}`, { isActive: !p.isActive });
      toast.success(`${p.itemLabel} ${p.isActive ? 'deactivated' : 'activated'}.`);
      await load();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const deletePolicy = async (p: GroomingPolicyItem) => {
    setBusy(true);
    try {
      await api.del(`/mall/grooming-policies/${p.id}`);
      toast.success(`${p.itemLabel} deleted.`);
      await load();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="Manage Dynamic Grooming Checklist" size="xl">
      <div className="space-y-4">
        <form onSubmit={handleSubmit} className="rounded-lg border border-ink-200 bg-ink-50/40 p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-600">
              {editingId ? 'Edit Checklist Item' : 'Add New Checklist Item'}
            </h4>
            {editingId && (
              <button type="button" className="text-xs text-brand-700 hover:underline" onClick={resetForm}>
                Cancel edit
              </button>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Item Name *" required>
              <input
                className="input"
                value={form.itemLabel}
                onChange={(e) => setForm((f) => ({ ...f, itemLabel: e.target.value }))}
                placeholder="e.g. Hairline, Uniform, ID Card"
                required
              />
            </Field>
            <Field label="Applies To Gender">
              <select
                className="input"
                value={form.gender}
                onChange={(e) => setForm((f) => ({ ...f, gender: e.target.value as '' | 'female' | 'male' }))}
              >
                <option value="">All Employees</option>
                <option value="female">Female Employees Only</option>
                <option value="male">Male Employees Only</option>
              </select>
            </Field>
            <Field label="Store Location">
              <select
                className="input"
                value={form.locationId}
                onChange={(e) => setForm((f) => ({ ...f, locationId: e.target.value, departmentId: '', sectionId: '' }))}
              >
                <option value="">All Locations</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.code} – {l.name}</option>)}
              </select>
            </Field>
            <Field label="Effective Date">
              <input
                type="date"
                className="input"
                value={form.effectiveDate}
                onChange={(e) => setForm((f) => ({ ...f, effectiveDate: e.target.value }))}
              />
            </Field>
            <Field label="Department (Optional)">
              <select
                className="input"
                value={form.departmentId}
                onChange={(e) => setForm((f) => ({ ...f, departmentId: e.target.value }))}
              >
                <option value="">All Departments</option>
                {departments
                  .filter((d) => !form.locationId || d.locationId === null || String(d.locationId) === form.locationId)
                  .map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </Field>
            <Field label="Section (Optional)">
              <select
                className="input"
                value={form.sectionId}
                onChange={(e) => setForm((f) => ({ ...f, sectionId: e.target.value }))}
              >
                <option value="">All Sections</option>
                {sections
                  .filter((s) => !form.locationId || s.locationId === null || String(s.locationId) === form.locationId)
                  .map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Requirement">
              <select
                className="input"
                value={form.isMandatory ? '1' : '0'}
                onChange={(e) => setForm((f) => ({ ...f, isMandatory: e.target.value === '1' }))}
              >
                <option value="1">Mandatory</option>
                <option value="0">Optional</option>
              </select>
            </Field>
            <div className="flex items-end">
              <button type="submit" className="btn-primary w-full" disabled={busy}>
                {busy ? 'Saving…' : editingId ? 'Update Item' : 'Add Item'}
              </button>
            </div>
          </div>
        </form>

        {loading ? (
          <Skeleton lines={5} />
        ) : (
          <div className="max-h-[45vh] overflow-auto rounded-lg border border-ink-200">
            <table className="table-base">
              <thead className="sticky top-0">
                <tr>
                  <th>Item</th>
                  <th>Gender</th>
                  <th>Scope</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {policies.map((p) => (
                  <tr key={p.id}>
                    <td className="font-medium text-ink-900">
                      {p.itemLabel}
                      {p.effectiveDate && <span className="ml-2 text-xs text-ink-500">from {p.effectiveDate}</span>}
                    </td>
                    <td className="text-xs capitalize">{p.gender ?? 'All'}</td>
                    <td className="text-xs text-ink-600">
                      {[p.locationCode, p.departmentName, p.sectionName].filter(Boolean).join(' · ') || 'All Stores'}
                    </td>
                    <td>
                      <Badge tone={p.isMandatory ? 'warning' : 'neutral'}>
                        {p.isMandatory ? 'Mandatory' : 'Optional'}
                      </Badge>
                    </td>
                    <td>
                      <Badge tone={p.isActive ? 'success' : 'neutral'}>
                        {p.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                    <td className="text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => {
                            setEditingId(p.id);
                            setForm({
                              itemLabel: p.itemLabel,
                              gender: p.gender === 'female' || p.gender === 'male' ? p.gender : '',
                              isMandatory: p.isMandatory,
                              effectiveDate: p.effectiveDate ?? '',
                              locationId: p.locationId ? String(p.locationId) : '',
                              departmentId: p.departmentId ? String(p.departmentId) : '',
                              sectionId: p.sectionId ? String(p.sectionId) : '',
                              sortOrder: String(p.sortOrder),
                            });
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => void toggleActive(p)}
                        >
                          {p.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                        {p.usageCount === 0 && (
                          <button
                            type="button"
                            className="btn-danger btn-sm"
                            disabled={busy}
                            onClick={() => void deletePolicy(p)}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}
