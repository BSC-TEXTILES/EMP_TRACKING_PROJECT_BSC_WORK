import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { formatDate } from '../lib/format';
import { mediaUrl, openExternal } from '../lib/native';
import { useToast } from '../contexts/ToastContext';
import { Avatar, Badge, ConfirmDialog, EmptyState, Field, Modal, Pagination, Skeleton, StatCard } from './ui';
import { Icon } from './icons';
import { TakePhoto } from './TakePhoto';
import { photoUnderLimit } from '../lib/photo';

type State = 'missing' | 'waiting' | 'checked' | 'rejected';
type Required = 'id_photo' | 'aadhaar' | 'bank_proof';
interface PersonRow {
  id: number; employeeCode: string; fullName: string; photoUrl: string | null; designation: string | null; department: string | null; store: string | null;
  documents: Record<Required, State>; missing: Required[]; waiting: boolean;
}
interface Overview { summary: { total: number; complete: number; missing: number; waiting: number }; total: number; employees: PersonRow[]; canCheck: boolean }
interface Doc {
  id: number; documentType: string; title: string; url: string | null; fileType: string; status: 'pending' | 'verified' | 'rejected'; note: string | null;
  createdAt: string; uploadedBy: string | null; checkedBy: string | null; canRemove: boolean;
}
interface Bank { bankName: string | null; accountNumber: string | null; ifsc: string | null }
interface Detail { bank: Bank; employee: { id: number; employeeCode: string; fullName: string; photoUrl: string | null }; documents: Doc[]; canAdd: boolean; canCheck: boolean }

const REQUIRED: { key: Required; label: string; hint: string }[] = [
  { key: 'id_photo', label: 'Photo for the ID card', hint: 'Face to the camera, plain background.' },
  { key: 'aadhaar', label: 'Aadhaar card', hint: 'Front and back, two photos.' },
  { key: 'bank_proof', label: 'Bank passbook copy', hint: 'The first page with name, account number and IFSC.' },
];
const OTHERS = [
  { key: 'pan', label: 'PAN card' }, { key: 'resume', label: 'Resume' }, { key: 'offer_letter', label: 'Offer letter' },
  { key: 'experience', label: 'Experience certificate' }, { key: 'education', label: 'Education certificate' }, { key: 'other', label: 'Other document' },
];
const STATE: Record<State, { text: string; tone: string }> = {
  missing: { text: 'Missing', tone: 'danger' }, rejected: { text: 'Add again', tone: 'danger' }, waiting: { text: 'To be checked', tone: 'warning' }, checked: { text: 'Checked', tone: 'success' },
};
const SHORT: Record<Required, string> = { id_photo: 'Photo', aadhaar: 'Aadhaar', bank_proof: 'Passbook' };

/** Employees and what each has handed in. `unit` limits it to one section or department of a head. */
export function EmployeeDocumentList({ unit }: { unit?: { id: number; locationId: number; departmentId: number | null; sectionId: number | null } }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [show, setShow] = useState('');
  const [missing, setMissing] = useState('');
  const [sortBy, setSortBy] = useState('name_asc');
  const [storeId, setStoreId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [sections, setSections] = useState<{ id: number; name: string; people: number }[]>([]);
  const [stores, setStores] = useState<{ id: number; name: string }[]>([]);
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<number | null>(null);
  const pageSize = 50;
  const isTeam = Boolean(unit);
  const place = unit ? `&locationId=${unit.locationId}${unit.sectionId ? `&sectionId=${unit.sectionId}` : unit.departmentId ? `&departmentId=${unit.departmentId}` : ''}${sectionId ? `&sectionId=${sectionId}` : ''}` : storeId ? `&locationId=${storeId}` : '';

  const latest = useRef(0);
  const load = useCallback(async () => {
    const turn = ++latest.current;
    const q = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (search.trim()) q.set('search', search.trim());
    if (show) q.set('show', show);
    if (missing) q.set('missing', missing);
    if (sortBy && sortBy !== 'name_asc') q.set('sortBy', sortBy);
    try {
      const res = await api.get<Overview>(`/employee-documents?${q}${place}`);
      if (turn === latest.current) { setData(res); setError(''); }
    } catch (err) {
      if (turn === latest.current) setError(errorMessage(err));
    }
  }, [page, search, show, missing, sortBy, place]);
  useEffect(() => {
    const t = window.setTimeout(() => void load(), search ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [load, search]);
  useEffect(() => {
    if (!isTeam) api.get<{ locations: { id: number; name: string }[] }>('/employees/allowed-locations').then((r) => setStores(r.locations ?? [])).catch(() => undefined);
  }, [isTeam]);
  const wholeDepartment = unit && !unit.sectionId ? unit.id : null;
  useEffect(() => {
    if (wholeDepartment) api.get<{ sections: { id: number; name: string; people: number }[] }>(`/my-unit/${wholeDepartment}/sections`).then((r) => setSections(r.sections.filter((x) => x.people > 0))).catch(() => undefined);
  }, [wholeDepartment]);

  const choose = (set: (v: string) => void, value: string) => { set(value); setPage(1); };
  const s = data?.summary;
  const card = (label: string, value: number, key: string, tone?: 'success' | 'warning' | 'danger') => (
    <StatCard label={label} value={value} tone={tone} active={show === key} onClick={() => choose(setShow, show === key ? '' : key)} />
  );

  return (
    <div className="touch space-y-4">
      {s && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard label="Employees" value={s.total} active={show === ''} onClick={() => choose(setShow, '')} />
          {card('Something missing', s.missing, 'missing', 'danger')}
          {card('To be checked', s.waiting, 'waiting', 'warning')}
          {card('All handed in', s.complete, 'complete', 'success')}
        </div>
      )}
      <div className={`card grid grid-cols-1 gap-3 p-3 ${isTeam ? 'sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-4'}`}>
        <Field label="Find"><input type="search" className="input" placeholder="Name or employee ID" value={search} onChange={(e) => choose(setSearch, e.target.value)} /></Field>
        <Field label="Missing document">
          <select className="input" value={missing} onChange={(e) => choose(setMissing, e.target.value)}>
            <option value="">Any</option>
            {REQUIRED.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </Field>
        {sections.length > 1 && (
          <Field label="Section">
            <select className="input" value={sectionId} onChange={(e) => choose(setSectionId, e.target.value)}>
              <option value="">All sections</option>
              {sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Sort by">
          <select className="input" value={sortBy} onChange={(e) => choose(setSortBy, e.target.value)}>
            <option value="name_asc">Name A–Z</option>
            <option value="name_desc">Name Z–A</option>
            <option value="code">Employee ID</option>
            <option value="missing_first">Most missing first</option>
          </select>
        </Field>
        {!isTeam && (
          <Field label="Store">
            <select className="input" value={storeId} onChange={(e) => choose(setStoreId, e.target.value)}>
              <option value="">All stores</option>
              {stores.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
        )}
      </div>

      {error && <p role="alert" className="card p-4 text-sm text-red-700">{error}</p>}
      {!data ? !error && <div className="card p-4"><Skeleton lines={6} /></div> : (
        <div className="card">
          {data.employees.length === 0 ? <EmptyState title="Nobody found" description="Change the filters or the search." /> : (
            <ul className="divide-y divide-ink-100">
              {data.employees.map((p) => (
                <li key={p.id} className={`flex flex-col gap-3 px-4 py-3.5 ${isTeam ? 'sm:grid sm:grid-cols-[1fr_auto] sm:items-center' : 'lg:flex-row lg:items-center'}`}>
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Avatar name={p.fullName} src={p.photoUrl} size={42} />
                    <div className="min-w-0">
                      <p className="break-words text-base font-semibold text-ink-900">{p.fullName}</p>
                      <p className="break-words text-sm text-ink-700">{[p.employeeCode, p.designation, ...(isTeam ? [] : [p.department, p.store])].filter(Boolean).join(' · ')}</p>
                    </div>
                  </div>
                  <dl className={`grid grid-cols-3 gap-2 ${isTeam ? 'sm:order-3 sm:col-span-2' : 'lg:w-96'}`}>
                    {REQUIRED.map((r) => (
                      <div key={r.key} className="min-w-0">
                        <dt className="text-xs text-ink-600">{SHORT[r.key]}</dt>
                        <dd className="mt-0.5"><Badge tone={STATE[p.documents[r.key]].tone}>{STATE[p.documents[r.key]].text}</Badge></dd>
                      </div>
                    ))}
                  </dl>
                  <button type="button" className={`${p.missing.length ? 'btn-primary' : 'btn-secondary'} shrink-0 ${isTeam ? 'sm:w-36' : 'lg:w-36'}`} aria-label={`Documents of ${p.fullName}`} onClick={() => setOpenId(p.id)}>
                    {p.missing.length ? 'Add documents' : 'Open'}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {data.total > pageSize && <div className="border-t border-ink-100"><Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} /></div>}
        </div>
      )}
      {openId !== null && <PersonDocuments key={openId} employeeId={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} />}
    </div>
  );
}

function PersonDocuments({ employeeId, onClose, onChanged }: { employeeId: number; onClose: () => void; onChanged: () => void }) {
  const { toast } = useToast();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [other, setOther] = useState('');
  const [rejecting, setRejecting] = useState<Doc | null>(null);
  const [reason, setReason] = useState('');
  const [removing, setRemoving] = useState<Doc | null>(null);

  const load = useCallback(async () => {
    try { setData(await api.get<Detail>(`/employee-documents/${employeeId}`)); setError(''); } catch (err) { setError(errorMessage(err)); }
  }, [employeeId]);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await work();
      toast(done, 'success');
      setRejecting(null);
      setRemoving(null);
      await load();
      onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy('');
    }
  };
  const add = (type: string, files: File[]) => run(type, async () => {
    for (const file of files) {
      const form = new FormData();
      form.append('documentType', type);
      form.append('file', await photoUnderLimit(file));
      await api.postForm(`/employee-documents/${employeeId}`, form);
    }
  }, files.length > 1 ? `${files.length} files added.` : 'Added.');
  const check = (doc: Doc, status: 'verified' | 'rejected', note?: string) =>
    run(`c${doc.id}`, () => api.patch(`/employee-documents/files/${doc.id}`, { status, note }), status === 'verified' ? 'Marked as checked.' : 'Sent back.');

  const group = (key: string, label: string, hint?: string) => {
    const docs = data!.documents.filter((d) => d.documentType === key);
    return (
      <section key={key} className="rounded-lg border border-ink-200 p-3">
        <h3 className="font-semibold text-ink-900">{label}</h3>
        {docs.length === 0 && hint && <p className="text-sm text-ink-600">{hint}</p>}
        {docs.length > 0 && (
          <ul className="mt-2 space-y-3">
            {docs.map((d) => (
              <li key={d.id} className="flex flex-wrap items-start gap-3">
                <Preview doc={d} />
                <div className="min-w-0 flex-1 basis-40 text-sm">
                  <Badge tone={d.status === 'verified' ? 'success' : d.status === 'rejected' ? 'danger' : 'warning'}>{d.status === 'verified' ? 'Checked' : d.status === 'rejected' ? 'Add again' : 'To be checked'}</Badge>
                  <p className="mt-1 text-ink-600">Added {formatDate(d.createdAt)}{d.uploadedBy ? ` by ${d.uploadedBy}` : ''}</p>
                  {d.note && <p className="text-ink-800">{d.note}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {data!.canCheck && d.status !== 'verified' && <button type="button" className="btn-primary btn-sm" disabled={Boolean(busy)} onClick={() => void check(d, 'verified')}>Mark checked</button>}
                    {data!.canCheck && d.status !== 'rejected' && <button type="button" className="btn-secondary btn-sm" disabled={Boolean(busy)} onClick={() => { setReason(''); setRejecting(d); }}>Not right</button>}
                    {d.canRemove && <button type="button" className="btn-ghost btn-sm" disabled={Boolean(busy)} onClick={() => setRemoving(d)}>Remove</button>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {data!.canAdd && <AddFile label={docs.length ? 'Add another' : 'Choose file'} name={label} photoOnly={key === 'id_photo'} busy={busy === key} disabled={Boolean(busy)} onFiles={(files) => void add(key, files)} />}
        {key === 'bank_proof' && <BankDetails employeeId={employeeId} bank={data!.bank} canEdit={data!.canAdd} onSaved={load} />}
      </section>
    );
  };

  const kept = data ? OTHERS.filter((o) => data.documents.some((d) => d.documentType === o.key) || other === o.key) : [];
  return (
    <Modal open onClose={onClose} size="lg" className="touch" title={data ? `Documents of ${data.employee.fullName}` : 'Documents'}
      footer={<button type="button" className="btn-secondary" onClick={onClose}>Close</button>}>
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      {!data ? !error && <Skeleton lines={6} /> : (
        <div className="space-y-3">
          <p className="text-sm text-ink-700">{data.employee.employeeCode}. Only the head of the department, HR, the Data Analyst and the Super Admin can open these. Never ask for a bank password or PIN.</p>
          {REQUIRED.map((r) => group(r.key, r.label, r.hint))}
          {kept.map((o) => group(o.key, o.label))}
          {data.canAdd && kept.length < OTHERS.length && (
            <Field label="Add something else">
              <select className="input" value="" onChange={(e) => setOther(e.target.value)}>
                <option value="">Choose</option>
                {OTHERS.filter((o) => !kept.includes(o)).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </Field>
          )}
        </div>
      )}
      <Modal open={rejecting !== null} onClose={() => setRejecting(null)} size="sm" className="touch" title="What is wrong?"
        footer={<><button type="button" className="btn-secondary" onClick={() => setRejecting(null)}>Cancel</button><button type="button" className="btn-primary" disabled={!reason.trim() || Boolean(busy)} onClick={() => void check(rejecting!, 'rejected', reason.trim())}>Send back</button></>}>
        <Field label="Reason" hint="The department head sees this."><input className="input" maxLength={300} placeholder="Photo is not clear" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
      <ConfirmDialog open={removing !== null} title="Remove this file?" description="It is taken off the list. You can add another one." confirmLabel="Remove" busy={Boolean(busy)}
        onClose={() => setRemoving(null)} onConfirm={() => void run(`r${removing!.id}`, () => api.del(`/employee-documents/files/${removing!.id}`), 'Removed.')} />
    </Modal>
  );
}

/** Bank name, account number and IFSC typed in, for payroll. Nothing here is required. */
function BankDetails({ employeeId, bank, canEdit, onSaved }: { employeeId: number; bank: Bank; canEdit: boolean; onSaved: () => Promise<void> }) {
  const { toast } = useToast();
  const [form, setForm] = useState({ bankName: bank.bankName ?? '', accountNumber: bank.accountNumber ?? '', ifsc: bank.ifsc ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const same = form.bankName.trim() === (bank.bankName ?? '') && form.accountNumber.trim() === (bank.accountNumber ?? '') && form.ifsc.trim() === (bank.ifsc ?? '');
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [key]: key === 'ifsc' ? e.target.value.toUpperCase() : e.target.value }));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.put(`/employee-documents/${employeeId}/bank`, form);
      await onSaved();
      toast('Bank details saved.', 'success');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="mt-3 space-y-3 border-t border-ink-100 pt-3" onSubmit={(e) => void save(e)}>
      <p className="text-sm font-medium text-ink-900">Bank details <span className="font-normal text-ink-600">(optional)</span></p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Bank name"><input className="input" maxLength={120} autoComplete="off" readOnly={!canEdit} value={form.bankName} onChange={set('bankName')} /></Field>
        <Field label="Account number"><input className="input" inputMode="numeric" maxLength={24} autoComplete="off" readOnly={!canEdit} value={form.accountNumber} onChange={set('accountNumber')} /></Field>
        <Field label="IFSC code"><input className="input uppercase" maxLength={11} autoComplete="off" readOnly={!canEdit} value={form.ifsc} onChange={set('ifsc')} /></Field>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {canEdit && !same && <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save bank details'}</button>}
    </form>
  );
}

function Preview({ doc }: { doc: Doc }) {
  const [failed, setFailed] = useState(false);
  if (!doc.url) return <span className="flex h-24 w-32 items-center justify-center rounded-lg bg-ink-50 text-sm text-ink-600">No file</span>;
  const image = doc.fileType.startsWith('image/') && !failed;
  return (
    <button type="button" className="flex h-24 w-32 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-ink-200 bg-ink-50 text-sm font-medium text-brand-700" aria-label={`Open ${doc.title}`} onClick={() => void openExternal(doc.url!, true)}>
      {image ? <img src={mediaUrl(doc.url)} alt="" loading="lazy" className="h-full w-full object-contain" onError={() => setFailed(true)} /> : <span className="flex items-center gap-1.5"><Icon name="file" size={18} /> Open file</span>}
    </button>
  );
}

/** Takes a photo with the phone or the webcam, or chooses a file. */
export function AddFile({ label, name, photoOnly, multiple = !photoOnly, busy, disabled, onFiles }: { label: string; name: string; photoOnly: boolean; multiple?: boolean; busy: boolean; disabled: boolean; onFiles: (files: File[]) => void }) {
  const camera = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const [webcam, setWebcam] = useState(false);
  // A phone or tablet opens its own camera; a computer uses the webcam in a window here.
  const openCamera = () => (window.matchMedia('(pointer: coarse)').matches || !navigator.mediaDevices?.getUserMedia ? camera.current?.click() : setWebcam(true));
  const take = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (files.length) onFiles(files);
  };
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className="btn-primary flex-1 sm:flex-none" disabled={disabled} aria-label={`Take a photo: ${name}`} onClick={openCamera}><Icon name="camera" size={18} /> {busy ? 'Sending…' : 'Take photo'}</button>
      <button type="button" className="btn-secondary flex-1 sm:flex-none" disabled={disabled} aria-label={`Choose a file: ${name}`} onClick={() => chooser.current?.click()}><Icon name="upload" size={18} /> {busy ? 'Sending…' : label}</button>
      {webcam && <TakePhoto title={name} onClose={() => setWebcam(false)} onPhoto={(file) => { setWebcam(false); onFiles([file]); }} />}
      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" tabIndex={-1} onChange={take} />
      <input ref={chooser} type="file" multiple={multiple} accept={photoOnly ? 'image/jpeg,image/png,image/webp' : 'image/jpeg,image/png,image/webp,application/pdf'} className="hidden" tabIndex={-1} onChange={take} />
    </div>
  );
}
