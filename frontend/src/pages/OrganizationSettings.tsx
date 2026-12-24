import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { Card, Field, Modal, PageHeader } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';

type Kind = 'departments' | 'designations' | 'locations' | 'leave-types';
interface Item {
  id: number;
  name?: string;
  title?: string;
  code?: string;
  city?: string | null;
  description?: string | null;
  level?: number;
  departmentId?: number | null;
  annual_quota?: number;
}

export default function OrganizationSettings() {
  const { has } = useAuth();
  const toast = useToast();
  const [kind, setKind] = useState<Kind>('departments');
  const [items, setItems] = useState<Record<Kind, Item[]>>({ departments: [], designations: [], locations: [], 'leave-types': [] });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState<Item | null>(null);
  const [editForm, setEditForm] = useState({ name: '', code: '', city: '', description: '', level: '1', departmentId: '' });
  const [deleteTarget, setDeleteTarget] = useState<Item | null>(null);

  const load = async () => {
    try {
      const [structure, leave] = await Promise.all([
        api.get<{ departments: Item[]; designations: Item[]; locations: Item[] }>('/employees/structure'),
        api.get<{ types: Item[] }>('/leave/types'),
      ]);
      setItems({ ...structure, 'leave-types': leave.types });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  if (!has('org.manage')) return <p>You do not have permission to manage organization data.</p>;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Organization data"
        description="Enter your actual departments, designations, locations and leave policies. Employee forms use these saved records."
      />
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
      <div className="flex flex-wrap gap-2">
        {(['departments', 'designations', 'locations', 'leave-types'] as Kind[])
          .filter((value) => value !== 'locations' || has('locations.manage'))
          .map((value) => (
            <button
              type="button"
              key={value}
              className={kind === value ? 'btn-primary' : 'btn-secondary'}
              onClick={() => { setKind(value); setError(''); setMessage(''); }}
            >
              {value.replace('-', ' ')}
            </button>
          ))}
      </div>
      <Card className="card-pad">
        <form
          key={kind}
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const text = (key: string) => String(data.get(key) || '');
            setBusy(true);
            setError('');
            setMessage('');
            try {
              const body = kind === 'designations'
                ? { title: text('name'), departmentId: Number(text('departmentId')), level: Number(text('level')) }
                : kind === 'locations'
                  ? { name: text('name'), code: text('code'), city: text('city'), timezone: 'Asia/Kolkata' }
                  : kind === 'leave-types'
                    ? { name: text('name'), code: text('code'), annualQuota: Number(text('quota')), isPaid: data.get('paid') === 'on', requiresDocument: data.get('document') === 'on' }
                    : { name: text('name'), code: text('code'), description: text('description') };
              await api.post(kind === 'leave-types' ? '/admin/leave-types' : `/employees/${kind}`, body);
              form.reset();
              await load();
              setMessage('Saved. The new record is available in employee workflows.');
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset disabled={busy} className="grid items-end gap-3 sm:grid-cols-2">
            <Field label={kind === 'designations' ? 'Designation title' : 'Name'} required>
              <input className="input" name="name" minLength={2} maxLength={120} required />
            </Field>
            {kind !== 'designations' && (
              <Field label="Code" required>
                <input className="input" name="code" minLength={2} maxLength={24} required />
              </Field>
            )}
            {kind === 'departments' && (
              <Field label="Description">
                <input className="input" name="description" maxLength={255} />
              </Field>
            )}
            {kind === 'locations' && (
              <Field label="City">
                <input className="input" name="city" maxLength={80} />
              </Field>
            )}
            {kind === 'designations' && (
              <>
                <Field label="Department" required>
                  <select className="input" name="departmentId" required defaultValue="">
                    <option value="" disabled>Select a department</option>
                    {items.departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </Field>
                <Field label="Hierarchy level (1–20)">
                  <input name="level" type="number" className="input" min={1} max={20} defaultValue={1} required />
                </Field>
              </>
            )}
            {kind === 'leave-types' && (
              <>
                <Field label="Annual allowance (days)">
                  <input className="input" name="quota" type="number" min={0} max={366} step={0.5} required />
                </Field>
                <label className="text-sm"><input name="paid" type="checkbox" /> Paid leave</label>
                <label className="text-sm"><input name="document" type="checkbox" /> Supporting document required</label>
              </>
            )}
            <button className="btn-primary" type="submit">{busy ? 'Saving…' : 'Add record'}</button>
          </fieldset>
        </form>
      </Card>
      <Card>
        <table className="table-base">
          <thead>
            <tr>
              <th>Name</th>
              <th>{kind === 'leave-types' ? 'Code / annual allowance' : 'Code'}</th>
              {kind !== 'leave-types' && <th className="text-right">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {items[kind].map((item) => (
              <tr key={item.id}>
                <td>{item.name || item.title}</td>
                <td>{item.code || '—'}{kind === 'leave-types' ? ` / ${item.annual_quota} days` : ''}</td>
                {kind !== 'leave-types' && (
                  <td className="text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => {
                          setEditing(item);
                          setEditForm({
                            name: item.name || item.title || '',
                            code: item.code || '',
                            city: item.city || '',
                            description: item.description || '',
                            level: String(item.level ?? 1),
                            departmentId: item.departmentId ? String(item.departmentId) : '',
                          });
                        }}
                      >
                        Edit
                      </button>
                      {(kind === 'departments' || kind === 'locations') && (
                        <button
                          type="button"
                          className="btn-danger btn-sm"
                          onClick={() => setDeleteTarget(item)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!items[kind].length && (
          <p className="p-5 text-sm text-ink-500">{loading ? 'Loading records…' : 'No records yet. Add your organization data above.'}</p>
        )}
      </Card>

      <Modal open={Boolean(editing)} onClose={() => !busy && setEditing(null)} title={`Edit ${kind.slice(0, -1)}`}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editing) return;
            setBusy(true);
            try {
              if (kind === 'departments') {
                await api.patch(`/store-org/departments/${editing.id}`, {
                  name: editForm.name.trim(),
                  code: editForm.code.trim(),
                  description: editForm.description.trim() || null,
                });
              } else if (kind === 'designations') {
                await api.patch(`/employees/designations/${editing.id}`, {
                  title: editForm.name.trim(),
                  departmentId: editForm.departmentId ? Number(editForm.departmentId) : null,
                  level: Number(editForm.level || 1),
                });
              } else if (kind === 'locations') {
                await api.patch(`/employees/locations/${editing.id}`, {
                  name: editForm.name.trim(),
                  code: editForm.code.trim(),
                  city: editForm.city.trim() || null,
                });
              }
              toast.success('Updated successfully.');
              setEditing(null);
              await load();
            } catch (err) {
              toast.error(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label={kind === 'designations' ? 'Designation title' : 'Name'} required>
            <input className="input" value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} required minLength={2} />
          </Field>
          {kind !== 'designations' && (
            <Field label="Code" required>
              <input className="input" value={editForm.code} onChange={(e) => setEditForm((f) => ({ ...f, code: e.target.value }))} required minLength={2} maxLength={24} />
            </Field>
          )}
          {kind === 'departments' && (
            <Field label="Description">
              <input className="input" value={editForm.description} onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))} maxLength={255} />
            </Field>
          )}
          {kind === 'locations' && (
            <Field label="City">
              <input className="input" value={editForm.city} onChange={(e) => setEditForm((f) => ({ ...f, city: e.target.value }))} maxLength={80} />
            </Field>
          )}
          {kind === 'designations' && (
            <>
              <Field label="Department">
                <select className="input" value={editForm.departmentId} onChange={(e) => setEditForm((f) => ({ ...f, departmentId: e.target.value }))}>
                  <option value="">None</option>
                  {items.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </Field>
              <Field label="Hierarchy level (1–20)">
                <input type="number" className="input" value={editForm.level} onChange={(e) => setEditForm((f) => ({ ...f, level: e.target.value }))} min={1} max={20} />
              </Field>
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !busy && setDeleteTarget(null)}
        title={`Delete ${deleteTarget?.name ?? ''}`}
        footer={
          <>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={async () => {
                if (!deleteTarget) return;
                setBusy(true);
                try {
                  if (kind === 'departments') {
                    await api.del(`/store-org/departments/${deleteTarget.id}?force=true`);
                  } else if (kind === 'locations') {
                    await api.del(`/employees/locations/${deleteTarget.id}`);
                  }
                  toast.success(`${deleteTarget.name} deleted.`);
                  setDeleteTarget(null);
                  await load();
                } catch (err) {
                  toast.error(errorMessage(err));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? 'Deleting…' : 'Confirm Delete'}
            </button>
          </>
        }
      >
        <p className="text-sm text-ink-700">
          Are you sure you want to delete <strong>{deleteTarget?.name}</strong>?
        </p>
      </Modal>
    </div>
  );
}
