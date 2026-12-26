import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { todayDateString } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { Field, Modal } from '../../components/ui';
import MultiSelect from '../../components/MultiSelect';
import type { OrgOption } from './types';

type Target = 'employee' | 'departments' | 'designation' | 'section_supervisors' | 'floor_supervisors' | 'operational_managers';
interface Recipients { total: number; tasks: number; people: { id: number; name: string; code: string; designation: string | null; department: string | null }[] }

/** The manual "Assign task" form. The people who will receive the task are always shown before it can be saved. */
export function AssignTaskModal({ locations, departments, sections, employees, designations, onClose, onDone }: {
  locations: OrgOption[]; departments: OrgOption[]; sections: OrgOption[]; employees: { id: number; fullName: string; employeeCode: string }[]; designations: string[];
  onClose: () => void; onDone: () => void;
}) {
  const { toast } = useToast();
  const [target, setTarget] = useState<Target>('departments');
  const [audience, setAudience] = useState<'heads' | 'staff'>('heads');
  const [locationId, setLocationId] = useState(String(locations[0]?.id ?? ''));
  const [departmentIds, setDepartmentIds] = useState<number[]>([]);
  const [designation, setDesignation] = useState('');
  const [employeeIds, setEmployeeIds] = useState<number[]>([]);
  const [sectionId, setSectionId] = useState('');
  const [recipients, setRecipients] = useState<Recipients | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const storeDepartments = useMemo(() => departments.filter((d) => !d.locationId || String(d.locationId) === locationId), [departments, locationId]);
  const storeSections = useMemo(() => sections.filter((s) => !s.locationId || String(s.locationId) === locationId), [sections, locationId]);

  const who = useMemo(() => {
    if (!locationId) return null;
    const base = { locationId: Number(locationId) };
    if (target === 'employee') return employeeIds.length ? { ...base, targetType: 'employee', assigneeIds: employeeIds } : null;
    if (target === 'departments') return departmentIds.length ? { ...base, targetType: audience === 'heads' ? 'department_heads' : 'department', departmentIds } : null;
    if (target === 'designation') return designation ? { ...base, targetType: 'designation', designation, departmentIds } : null;
    if (target === 'section_supervisors') return { ...base, targetType: target, sectionId: sectionId ? Number(sectionId) : null };
    return { ...base, targetType: target };
  }, [target, audience, locationId, departmentIds, designation, employeeIds, sectionId]);

  useEffect(() => {
    setRecipients(null);
    setProblem('');
    if (!who) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      api.post<Recipients>('/store-tasks/recipients', who)
        .then((res) => { if (live) setRecipients(res); })
        .catch((err) => { if (live) setProblem(errorMessage(err)); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [who]);

  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!who || !recipients) return;
    const fd = new FormData(e.currentTarget);
    const text = (name: string) => String(fd.get(name) || '').trim() || null;
    setBusy(true);
    try {
      await api.post('/store-tasks/assign', {
        ...who, title: text('title'), description: text('description'), priority: text('priority') ?? 'medium', startDate: text('startDate') ?? todayDateString(),
        dueDate: text('dueDate'), dueTime: text('dueTime'), remarks: text('remarks'), photoEvidenceUrl: text('photoEvidenceUrl'),
      });
      toast(`Task sent to ${recipients.total} ${recipients.total === 1 ? 'person' : 'people'}.`, 'success');
      onDone();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const departmentPicker = (label: string, placeholder: string) => (
    <MultiSelect label={label} placeholder={placeholder} options={storeDepartments.map((d) => ({ id: d.id, label: d.name }))} value={departmentIds} onChange={setDepartmentIds} />
  );

  return (
    <Modal open onClose={onClose} title="Assign a task" size="lg">
      <form onSubmit={save} className="touch space-y-4">
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <Field label="Store" required>
            <select className="input" value={locationId} required onChange={(e) => { setLocationId(e.target.value); setDepartmentIds([]); setSectionId(''); }}>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <Field label="Give it to" required>
            <select className="input" value={target} onChange={(e) => { setTarget(e.target.value as Target); setDepartmentIds([]); }}>
              <option value="departments">Departments</option>
              <option value="designation">Designation</option>
              <option value="employee">Chosen people</option>
              <option value="section_supervisors">Section supervisors</option>
              <option value="floor_supervisors">Floor supervisors</option>
              <option value="operational_managers">Store and floor managers</option>
            </select>
          </Field>
          {target === 'departments' && (
            <>
              {departmentPicker('Departments', 'Choose one or more')}
              <Field label="Who in these departments" required>
                <select className="input" value={audience} onChange={(e) => setAudience(e.target.value as typeof audience)}>
                  <option value="heads">Their heads</option>
                  <option value="staff">All staff</option>
                </select>
              </Field>
            </>
          )}
          {target === 'designation' && (
            <>
              <Field label="Designation" required>
                <select className="input" value={designation} onChange={(e) => setDesignation(e.target.value)}>
                  <option value="">Choose a designation</option>
                  {designations.map((title) => <option key={title} value={title}>{title}</option>)}
                </select>
              </Field>
              {departmentPicker('Only in these departments', 'Whole store')}
            </>
          )}
          {target === 'employee' && (
            <MultiSelect label="People" placeholder="Choose one or more" options={employees.map((e) => ({ id: e.id, label: e.fullName, hint: e.employeeCode }))} value={employeeIds} onChange={setEmployeeIds} />
          )}
          {target === 'section_supervisors' && (
            <Field label="Section">
              <select className="input" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                <option value="">All sections</option>
                {storeSections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
          )}
        </div>

        <div className="rounded-md border border-ink-200 bg-ink-50 px-3 py-2.5 text-sm" aria-live="polite">
          {problem ? <p className="text-red-700">{problem}</p> : !who ? <p className="text-ink-600">Choose above who should get this task.</p> : !recipients ? <p className="text-ink-600">Checking who will receive it…</p> : (
            <>
              <p className="font-medium text-ink-900">{recipients.total} {recipients.total === 1 ? 'person' : 'people'} will receive this</p>
              <ul className="mt-1 max-h-36 space-y-0.5 overflow-y-auto text-ink-700">
                {recipients.people.map((p) => <li key={p.id} className="break-words">{p.name}<span className="text-ink-600"> · {[p.designation, p.department].filter(Boolean).join(', ') || p.code}</span></li>)}
              </ul>
              {recipients.total > recipients.tasks && (
                <p className="mt-1.5 text-xs text-ink-600">{recipients.tasks > 1 ? 'People in the same department share one task' : 'They share one task'}: when one person finishes it, it is finished for all of them.</p>
              )}
            </>
          )}
        </div>

        <Field label="Task" required><input name="title" className="input" required minLength={2} maxLength={200} placeholder="For example: set up the festival saree display" /></Field>
        <Field label="Details"><textarea name="description" className="input min-h-16" maxLength={2000} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <Field label="Priority" required>
            <select name="priority" className="input" defaultValue="medium">
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option>
            </select>
          </Field>
          <Field label="Start" required><input name="startDate" type="date" className="input" defaultValue={todayDateString()} required /></Field>
          <Field label="Finish by" required><input name="dueDate" type="date" className="input" defaultValue={todayDateString()} required /></Field>
          <Field label="Time"><input name="dueTime" type="time" className="input" /></Field>
        </div>
        <Field label="Link to a photo or file"><input name="photoEvidenceUrl" className="input" maxLength={500} placeholder="https://..." /></Field>
        <Field label="Remarks"><input name="remarks" className="input" maxLength={500} /></Field>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || !recipients}>{busy ? 'Sending…' : 'Assign task'}</button>
        </div>
      </form>
    </Modal>
  );
}
