import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal, Skeleton } from '../../components/ui';

const TEXTS = ['fullName', 'phone', 'emergencyContact', 'gender', 'dateOfBirth', 'joiningDate', 'bloodGroup', 'address', 'panNumber', 'uanNumber'] as const;
type TextKey = (typeof TEXTS)[number];
interface Employee extends Record<TextKey, string | null> {
  id: number; employeeCode: string; designationId: number | null; sectionId: number | null; shiftCode: string | null; locationName: string | null; departmentName: string | null; phoneLocked: boolean;
}
interface Data { employee: Employee; sections: { id: number; name: string }[]; designations: { id: number; title: string }[] }
type Form = Record<TextKey | 'designationId' | 'sectionId', string>;
const formOf = (e: Employee): Form => ({ ...(Object.fromEntries(TEXTS.map((k) => [k, e[k] ?? ''])) as Record<TextKey, string>), designationId: String(e.designationId ?? ''), sectionId: String(e.sectionId ?? '') });

/** The head completes the information of one of their people. Only what was changed is sent. */
export function EditEmployee({ employeeId, name, onClose, onSaved }: { employeeId: number; name: string; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get<Data>(`/my-unit/employees/${employeeId}`).then((d) => { setData(d); setForm(formOf(d.employee)); }).catch((err) => setError(errorMessage(err)));
  }, [employeeId]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!data || !form) return;
    const before = formOf(data.employee);
    const change = Object.fromEntries((Object.keys(form) as (keyof Form)[]).filter((k) => form[k].trim() !== before[k].trim())
      .map((k) => [k, k === 'designationId' || k === 'sectionId' ? Number(form[k]) || null : form[k].trim() || null]));
    if (Object.keys(change).length === 0) { onClose(); return; }
    setBusy(true);
    try {
      await api.patch(`/my-unit/employees/${employeeId}`, change);
      toast('Saved.', 'success');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  const input = (k: keyof Form, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => <input className="input" value={form![k]} onChange={(e) => setForm({ ...form!, [k]: e.target.value })} {...props} />;
  const today = todayDateString();
  const e = data?.employee;
  return (
    <Modal open size="md" onClose={onClose} title={name} description={e ? [e.employeeCode, e.departmentName, e.locationName].filter(Boolean).join(' · ') : undefined}>
      {!form || !e || !data ? (error ? <p role="alert" className="text-sm text-red-700">{error}</p> : <Skeleton lines={8} />) : (
        <form className="touch space-y-4" onSubmit={(ev) => void save(ev)}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name" required>{input('fullName', { required: true, minLength: 2, maxLength: 160 })}</Field>
            <Field label="Phone number" hint={e.phoneLocked ? 'Used to sign in. An administrator changes it.' : undefined}>{input('phone', { type: 'tel', inputMode: 'tel', maxLength: 15, disabled: e.phoneLocked })}</Field>
            <Field label="Emergency contact">{input('emergencyContact', { maxLength: 64 })}</Field>
            <Field label="Gender">
              <select className="input" value={form.gender.toLowerCase()} onChange={(ev) => setForm({ ...form, gender: ev.target.value })}><option value="">Not set</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></select>
            </Field>
            <Field label="Date of birth">{input('dateOfBirth', { type: 'date', max: today })}</Field>
            <Field label="Joining date">{input('joiningDate', { type: 'date' })}</Field>
            <Field label="Blood group">
              <select className="input" value={form.bloodGroup} onChange={(ev) => setForm({ ...form, bloodGroup: ev.target.value })}><option value="">Not set</option>{['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => <option key={b}>{b}</option>)}</select>
            </Field>
            <Field label="Designation">
              <select className="input" value={form.designationId} onChange={(ev) => setForm({ ...form, designationId: ev.target.value })}><option value="">Not set</option>{data.designations.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select>
            </Field>
            {data.sections.length > 0 && (
              <Field label="Section">
                <select className="input" value={form.sectionId} onChange={(ev) => setForm({ ...form, sectionId: ev.target.value })}><option value="" disabled>Choose</option>{data.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              </Field>
            )}
            <Field label="PAN number">{input('panNumber', { maxLength: 10, autoCapitalize: 'characters' })}</Field>
            <Field label="UAN number">{input('uanNumber', { inputMode: 'numeric', maxLength: 14 })}</Field>
          </div>
          <Field label="Address"><textarea className="input min-h-20" maxLength={255} value={form.address} onChange={(ev) => setForm({ ...form, address: ev.target.value })} /></Field>
          <p className="text-sm text-ink-600">Emp ID, store and department are changed by an administrator. The shift is changed under Attendance.</p>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
